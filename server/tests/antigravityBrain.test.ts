import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AntigravityBrain, extractJsonFromText } from '../src/services/antigravityBrain.js';

test('extractJsonFromText handles markdown fences and rejects malformed JSON cleanly', () => {
  const parsed = extractJsonFromText<{ category: string }>(
    '分析完成，结果如下：\n```json\n{"category": "针织开衫套装"}\n```\n请查收。',
  );
  assert.deepEqual(parsed, { category: '针织开衫套装' });
  assert.equal(extractJsonFromText('not json at all'), null);
});

test('AntigravityBrain dispatches CreateConversation, reads output file, and archives temp conversation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-brain-'));
  const outputPath = path.join(dir, 'outfit-profile.json');
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  let pollCount = 0;

  const fakeFetch: typeof fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = url.split('/').pop() || '';
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    calls.push({ method, body });

    if (method === 'CreateConversation') {
      return new Response(
        JSON.stringify({ conversation: { id: 'conv-test-1234', state: { runState: 'RUN_STATE_RUNNING' } } }),
        { status: 200 },
      );
    }
    if (method === 'GetConversation') {
      pollCount += 1;
      if (pollCount >= 2) {
        fs.writeFileSync(
          outputPath,
          JSON.stringify({
            category: '灰色针织开衫套装',
            colors: ['高级灰'],
            fabric: '软糯针织',
            fit: '微宽松遮胯',
            styleTags: ['韩系慵懒', '早秋通勤'],
            painPoints: ['梨形身材显瘦'],
            searchKeywords: ['灰色针织开衫穿搭'],
          }),
          'utf-8',
        );
        return new Response(
          JSON.stringify({ id: 'conv-test-1234', state: { runState: 'RUN_STATE_IDLE' } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ id: 'conv-test-1234', state: { runState: 'RUN_STATE_RUNNING' } }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const brain = new AntigravityBrain({
    lsAddress: '127.0.0.1:41999',
    csrfToken: 'test-token',
    brainDir: dir,
    pollIntervalMs: 10,
    fetchFn: fakeFetch,
  });

  const profile = await brain.analyzeOutfit({
    batchId: 'b1',
    imagePaths: ['/tmp/outfit.jpg'],
    userNote: '早秋微胖显瘦',
    outputPath,
    model: 'flash',
    cleanupPolicy: 'archive',
  });

  assert.equal(profile.category, '灰色针织开衫套装');
  assert.ok(calls.some((c) => c.method === 'CreateConversation'));
  assert.ok(
    calls.some(
      (c) =>
        c.method === 'UpdateConversation' &&
        (c.body.annotations as { archived?: boolean } | undefined)?.archived === true,
    ),
  );
});

test('AntigravityBrain falls back to transcript.jsonl markdown JSON and degrades gracefully when malformed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-brain-tr-'));
  const convId = 'conv-transcript-9999';
  const logDir = path.join(dir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, 'transcript.jsonl'),
    `${JSON.stringify({
      type: 'PLANNER_RESPONSE',
      content: '```json\n{"category":"法式碎花连衣裙","colors":["奶白"],"fabric":"雪纺","fit":"收腰显瘦","styleTags":["温柔法式"],"painPoints":["小个子显高"],"searchKeywords":["法式碎花裙穿搭"]}\n```',
    })}\n`,
    'utf-8',
  );

  const fakeFetch: typeof fetch = (async (input: string | URL) => {
    const method = String(input).split('/').pop() || '';
    if (method === 'CreateConversation') {
      return new Response(
        JSON.stringify({ conversation: { id: convId, state: { runState: 'RUN_STATE_IDLE' } } }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ id: convId, state: { runState: 'RUN_STATE_IDLE' } }),
      { status: 200 },
    );
  }) as typeof fetch;

  const brain = new AntigravityBrain({
    lsAddress: '127.0.0.1:41999',
    csrfToken: 'test-token',
    brainDir: dir,
    pollIntervalMs: 10,
    fetchFn: fakeFetch,
  });

  const profile = await brain.analyzeOutfit({
    batchId: 'b2',
    imagePaths: ['/tmp/dress.jpg'],
    outputPath: path.join(dir, 'missing-output.json'),
    model: 'flash',
    cleanupPolicy: 'delete',
  });
  assert.equal(profile.category, '法式碎花连衣裙');

  // Offline fallback generates 3 distinct copy variants with commentHook
  const offlineBrain = new AntigravityBrain({ lsAddress: '', csrfToken: '' });
  const variants = await offlineBrain.generateCopyVariants({
    batchId: 'b3',
    profile,
    reference: {
      keyword: '法式碎花裙穿搭',
      fetchedAt: new Date().toISOString(),
      cards: [{ title: '158梨形法式连衣裙太绝了', likes: 3200, url: 'https://xhs/1' }],
      details: [
        {
          title: '158梨形法式连衣裙太绝了',
          likes: 3200,
          url: 'https://xhs/1',
          bodySnippet: '收腰设计真的巨显瘦',
          tags: ['法式穿搭', '小个子穿搭'],
          comments: ['请问155穿长不长？'],
        },
      ],
    },
    corpusQuestions: ['显不显肚子？'],
    outputPath: path.join(dir, 'copy.json'),
    model: 'flash',
    cleanupPolicy: 'archive',
  });
  assert.equal(variants.length, 3);
  assert.deepEqual(
    variants.map((v) => v.angle),
    ['pain_point', 'ootd_vibe', 'scene_outfit'],
  );
  assert.ok(variants.every((v) => v.title.length <= 20 && v.commentHook.length > 0));
});
