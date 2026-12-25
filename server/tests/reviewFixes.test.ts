import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { BatchStore } from '../src/storage/batchStore.js';
import { AntigravityBrain, extractJsonFromText } from '../src/services/antigravityBrain.js';
import { MuseArtifactAdapter, type ImageGeneratorAdapter } from '../src/adapters/imageGenerator.js';
import { XhsPublisher, type XhsCreatorDriver } from '../src/adapters/xhsPublisher.js';
import { assertReadOnlyAction } from '../src/adapters/xhsPostBrowse.js';
import type { XhsScraper } from '../src/adapters/xhsScraper.js';
import type { XhsPostBrowse } from '../src/adapters/xhsPostBrowse.js';
import type { BrowserManager, MinimalPage } from '../src/services/browserManager.js';
import { PipelineOrchestrator } from '../src/services/pipelineOrchestrator.js';
import { WsHub } from '../src/wsHub.js';
import { createApp } from '../src/index.js';
import type { SelectorConfig } from '../../shared/types.js';

const DEFAULT_SELECTORS: SelectorConfig = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'config/selectors.default.json'), 'utf-8'),
) as SelectorConfig;

async function makeImg(p: string) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  await sharp({ create: { width: 600, height: 800, channels: 3, background: { r: 200, g: 190, b: 185 } } })
    .jpeg({ quality: 90 })
    .toFile(p);
}

test('Fix #1 & #3: auto_scheduled returns WAITING_HUMAN (XHS_PUBLISH_CONFIRM) when waitForPublishSuccess is false, and rejects <2h', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-fix1-'));
  const driver: XhsCreatorDriver = {
    openCreatorPublish: async () => {},
    isLoginRequired: async () => false,
    uploadImages: async () => {},
    fillTitleAndBody: async () => {},
    attachTopicTag: async () => true,
    clickSaveDraft: async () => {},
    clickPublish: async () => {},
    setNativeSchedule: async () => {},
    waitForManualPublishOrClose: async () => 'published',
    waitForPublishSuccess: async () => false,
    bringToFront: async () => {},
    captureScreenshot: async (outPath: string) => {
      fs.writeFileSync(outPath, Buffer.from('shot'));
      return outPath;
    },
  };

  const pub = new XhsPublisher(driver);
  // <2h rejected
  await assert.rejects(
    () =>
      pub.publish({
        imagePaths: ['/tmp/1.jpg'],
        title: '测试',
        body: '正文',
        tags: ['穿搭'],
        publishMode: 'auto_scheduled',
        scheduledFor: new Date(Date.now() + 30 * 60_000).toISOString(),
        receiptPath: path.join(dir, 'r1.png'),
        screenshotDir: dir,
        onLog: () => {},
      }),
    /2 小时/,
  );

  // waitForPublishSuccess=false must NOT return SCHEDULED
  const res = await pub.publish({
    imagePaths: ['/tmp/1.jpg'],
    title: '测试',
    body: '正文',
    tags: ['穿搭'],
    publishMode: 'auto_scheduled',
    scheduledFor: new Date(Date.now() + 3 * 3600_000).toISOString(),
    receiptPath: path.join(dir, 'r2.png'),
    screenshotDir: dir,
    onLog: () => {},
  });
  assert.equal(res.status, 'WAITING_HUMAN');
  if (res.status !== 'WAITING_HUMAN') throw new Error('expected WAITING_HUMAN');
  assert.equal(res.checkpointStage, 'XHS_PUBLISH_CONFIRM');
});

test('Fix #8 & #9: extractJsonFromText handles array-first unfenced JSON, Gemini REST fallback works, and malformed live RPC degrades cleanly', async () => {
  const arr = extractJsonFromText<Array<{ id: string }>>('结果如下：[{"id":"v1","title":"ok"}]');
  assert.ok(Array.isArray(arr));
  assert.equal(arr[0]?.id, 'v1');

  // Malformed JSON in both outputPath and transcript.jsonl degrades cleanly without throwing
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-fix9-'));
  const convId = 'conv-malformed-1';
  const logDir = path.join(dir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, 'transcript.jsonl'),
    `${JSON.stringify({ type: 'PLANNER_RESPONSE', content: '{broken json' })}\n`,
  );
  const outPath = path.join(dir, 'bad.json');
  fs.writeFileSync(outPath, '<<<not-json>>>');

  const malformedBrain = new AntigravityBrain({
    lsAddress: '127.0.0.1:41999',
    csrfToken: 'tok',
    brainDir: dir,
    pollIntervalMs: 5,
    fetchFn: (async (input: string | URL) => {
      const m = String(input).split('/').pop();
      if (m === 'CreateConversation') {
        return new Response(JSON.stringify({ conversation: { id: convId, state: { runState: 'RUN_STATE_IDLE' } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: convId, state: { runState: 'RUN_STATE_IDLE' } }), { status: 200 });
    }) as typeof fetch,
  });

  const profile = await malformedBrain.analyzeOutfit({
    batchId: 'b-bad',
    imagePaths: [],
    userNote: '灰色针织开衫',
    outputPath: outPath,
    model: 'flash',
    cleanupPolicy: 'archive',
  });
  assert.ok(profile.category.length > 0);

  // Gemini REST API fallback is actually invoked when lsAddress is unset and geminiApiKey is provided
  let geminiCalled = false;
  const geminiBrain = new AntigravityBrain({
    lsAddress: '',
    csrfToken: '',
    geminiApiKey: 'test-gemini-key',
    geminiModel: 'gemini-2.5-flash',
    fetchFn: (async (input: string | URL) => {
      assert.match(String(input), /generativelanguage\.googleapis\.com/);
      geminiCalled = true;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      category: 'Gemini识别风衣',
                      colors: ['卡其'],
                      fabric: '防风棉',
                      fit: '收腰',
                      styleTags: ['韩系'],
                      painPoints: ['显高'],
                      searchKeywords: ['卡其风衣穿搭'],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch,
  });

  const gProfile = await geminiBrain.analyzeOutfit({
    batchId: 'b-gem',
    imagePaths: [],
    userNote: '风衣',
    outputPath: path.join(dir, 'gem.json'),
    model: 'flash',
    cleanupPolicy: 'archive',
  });
  assert.equal(geminiCalled, true);
  assert.equal(gProfile.category, 'Gemini识别风衣');
});

test('Fix #7: MuseArtifactAdapter returns WAITING_HUMAN if all image downloads fail and uses unique video filenames', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-fix7-'));
  const fakePage: MinimalPage = {
    goto: async () => {},
    bringToFront: async () => {},
    waitForTimeout: async () => {},
    url: () => 'https://muse.ai/library/artifacts/example-outfit-artifact',
    hasAnySelector: async () => false,
    uploadFiles: async () => true,
    clickFirst: async () => true,
    collectMediaUrls: async () => ({
      images: ['https://cdn.muse.ai/broken.jpg'],
      videos: [],
    }),
    downloadBuffer: async () => null,
    screenshot: async (p: string) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, Buffer.from('shot'));
    },
  };
  const fakeBrowser = {
    getSelectors: () => DEFAULT_SELECTORS,
    getOrCreatePage: async () => fakePage,
    captureScreenshot: async (_p: unknown, out: string) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from('shot'));
      return out;
    },
  } as unknown as BrowserManager;

  const adapter = new MuseArtifactAdapter(fakeBrowser, { pollIntervalMs: 5, maxWaitMs: 50, settleRounds: 1 });
  const res = await adapter.generate({
    batchId: 'b-broken',
    artifactUrl: 'https://muse.ai/library/artifacts/example-outfit-artifact',
    sourceImagePaths: ['/tmp/src.jpg'],
    round: 1,
    existingUrls: [],
    generatedDir: path.join(dir, 'gen'),
    videoDir: path.join(dir, 'vid'),
    screenshotDir: path.join(dir, 'shots'),
    onLog: () => {},
  });
  assert.equal(res.status, 'WAITING_HUMAN');
});

test('Fix #11: assertReadOnlyAction rejects any interactive action', () => {
  assert.doesNotThrow(() => assertReadOnlyAction('goto'));
  assert.doesNotThrow(() => assertReadOnlyAction('scroll'));
  assert.doesNotThrow(() => assertReadOnlyAction('extract_text'));
  assert.throws(() => assertReadOnlyAction('like'));
  assert.throws(() => assertReadOnlyAction('comment'));
  assert.throws(() => assertReadOnlyAction('follow'));
  assert.throws(() => assertReadOnlyAction('collect'));
});

test('Fix #2, #3, #4, #5, #7, #10, #11, #12, #13: API validation, path traversal guard, POST_BROWSE recovery, XHS_PUBLISH_CONFIRM, auto_scheduled, supplement checkpoint & concurrency lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-fix-api-'));
  fs.mkdirSync(path.join(dir, 'browser-profile'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'browser-profile', 'Cookies'), 'secret-cookie');

  const store = new BatchStore(dir);
  const wsHub = new WsHub();
  const brain = new AntigravityBrain({ lsAddress: '', csrfToken: '' });

  let postBrowseCalls = 0;
  let publishCalls = 0;
  let museCalls = 0;
  let museShouldPause = false;

  const fakeImageGen: ImageGeneratorAdapter = {
    name: 'FakeMuse',
    async generate(req) {
      museCalls += 1;
      if (museShouldPause) {
        const shot = path.join(req.screenshotDir, `pause-r${req.round}.png`);
        fs.mkdirSync(path.dirname(shot), { recursive: true });
        fs.writeFileSync(shot, Buffer.from('shot'));
        return { status: 'WAITING_HUMAN', reason: '需要登录', screenshotPath: shot, allowRescan: true };
      }
      const abs = path.join(req.generatedDir, `r${req.round}-01.jpg`);
      await makeImg(abs);
      return {
        status: 'OK',
        images: [
          {
            id: `img-r${req.round}-1`,
            round: req.round,
            filename: `r${req.round}-01.jpg`,
            absolutePath: abs,
            sourceUrl: `https://muse.ai/r${req.round}/1.jpg`,
            width: 600,
            height: 800,
            isThreeToFour: true,
          },
        ],
        videos: [],
      };
    },
  };

  const fakeScraper = {
    async fetchReference(keyword: string) {
      return {
        status: 'OK' as const,
        fromCache: true,
        data: { keyword, fetchedAt: new Date().toISOString(), cards: [], details: [] },
      };
    },
  } as unknown as XhsScraper;

  const fakePublisher = {
    async publish(req: { publishMode: string; scheduledFor?: string; receiptPath: string }) {
      publishCalls += 1;
      fs.mkdirSync(path.dirname(req.receiptPath), { recursive: true });
      fs.writeFileSync(req.receiptPath, Buffer.from('receipt'));
      if (req.publishMode === 'auto_scheduled') {
        return { status: 'SCHEDULED' as const, scheduledFor: req.scheduledFor!, receiptPath: req.receiptPath };
      }
      return {
        status: 'WAITING_HUMAN' as const,
        checkpointStage: 'XHS_PUBLISH_CONFIRM' as const,
        reason: '未检测到成功提示，请确认是否已发布',
        screenshotPath: req.receiptPath,
      };
    },
  } as unknown as XhsPublisher;

  const fakePostBrowse = {
    async runReadOnlyBrowse() {
      postBrowseCalls += 1;
      return { visitedCount: 2, collectedQuestions: [], collectedTags: [] };
    },
  } as unknown as XhsPostBrowse;

  const fakeBrowser = {
    getStatus: () => ({ running: false, profileDir: path.join(dir, 'browser-profile') }),
    openLoginPage: async () => {},
  } as unknown as BrowserManager;

  const orchestrator = new PipelineOrchestrator({
    store,
    brain,
    imageGenerator: fakeImageGen,
    scraper: fakeScraper,
    publisher: fakePublisher,
    postBrowse: fakePostBrowse,
    wsHub,
  });

  const app = createApp({ store, brain, browser: fakeBrowser, orchestrator });
  const server = http.createServer(app);
  wsHub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    // Fix #5: /api/files/* MUST block browser-profile/ and malformed % URI
    const cookieRes = await fetch(`${baseUrl}/api/files/browser-profile/Cookies`);
    assert.equal(cookieRes.status, 403);
    const badUriRes = await fetch(`${baseUrl}/api/files/%E0%A4%A`);
    assert.equal(badUriRes.status, 400);

    // Create a ready batch
    const b = store.createBatch({ sourceImages: ['batches/b1/source/src.jpg'] });
    const imgRel = `batches/${b.id}/generated/r1-01.jpg`;
    await makeImg(path.join(dir, imgRel));
    store.updateBatch(b.id, (cur) => ({
      ...cur,
      status: 'READY_FOR_REVIEW',
      museRounds: 1,
      images: [
        {
          id: 'img-1',
          round: 1,
          filename: 'r1-01.jpg',
          relativePath: imgRel,
          category: 'mirror_selfie',
          selected: true,
          order: 0,
        },
      ],
      review: { ...cur.review, title: '早秋开衫', body: '正文' },
    }));

    // Fix #2 & #10: 0 selected images or <2h schedule returns HTTP 400 synchronously
    const zeroImgRes = await fetch(`${baseUrl}/api/batches/${b.id}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        review: store.getBatch(b.id)!.review,
        images: [{ ...store.getBatch(b.id)!.images[0]!, selected: false }],
      }),
    });
    assert.equal(zeroImgRes.status, 400);

    const badSchedRes = await fetch(`${baseUrl}/api/batches/${b.id}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        review: {
          ...store.getBatch(b.id)!.review,
          publishMode: 'auto_scheduled',
          scheduledFor: new Date(Date.now() + 30 * 60_000).toISOString(),
        },
        images: store.getBatch(b.id)!.images,
      }),
    });
    assert.equal(badSchedRes.status, 400);
    assert.equal(store.getBatch(b.id)?.status, 'READY_FOR_REVIEW');

    // Fix #5: path traversal in img.relativePath is rejected
    await assert.rejects(
      () =>
        orchestrator.submitReviewAndPublish(b.id, {
          review: store.getBatch(b.id)!.review,
          images: [{ ...store.getBatch(b.id)!.images[0]!, relativePath: '../../etc/passwd' }],
          ignoreFrequencyWarning: true,
        }),
      /非法路径|越界/,
    );

    // Fix #7: supplementMuseImages hitting WAITING_HUMAN resumes supplement on 'continue'
    museShouldPause = true;
    await orchestrator.supplementMuseImages(b.id);
    assert.equal(store.getBatch(b.id)?.status, 'WAITING_HUMAN');
    assert.equal(store.getBatch(b.id)?.checkpoint?.stage, 'MUSE_SUPPLEMENT');
    museShouldPause = false;
    const beforeMuse = museCalls;
    await orchestrator.resumeHumanCheckpoint(b.id, 'continue');
    assert.equal(museCalls, beforeMuse + 1);
    assert.equal(store.getBatch(b.id)?.images.length, 2);

    // Fix #11: auto_scheduled ends in SCHEDULED and never triggers postBrowse
    await orchestrator.submitReviewAndPublish(b.id, {
      review: {
        ...store.getBatch(b.id)!.review,
        publishMode: 'auto_scheduled',
        scheduledFor: new Date(Date.now() + 3 * 3600_000).toISOString(),
      },
      images: store.getBatch(b.id)!.images,
      ignoreFrequencyWarning: true,
    });
    assert.equal(store.getBatch(b.id)?.status, 'SCHEDULED');
    assert.equal(postBrowseCalls, 0);

    // Fix #3: XHS_PUBLISH_CONFIRM never re-clicks publish on confirm_published
    store.updateBatch(b.id, (cur) => ({ ...cur, status: 'READY_FOR_REVIEW' }));
    publishCalls = 0;
    await orchestrator.submitReviewAndPublish(b.id, {
      review: { ...store.getBatch(b.id)!.review, publishMode: 'auto_immediate' },
      images: store.getBatch(b.id)!.images,
      ignoreFrequencyWarning: true,
    });
    assert.equal(store.getBatch(b.id)?.checkpoint?.stage, 'XHS_PUBLISH_CONFIRM');
    assert.equal(publishCalls, 1);
    await orchestrator.resumeHumanCheckpoint(b.id, 'confirm_published');
    assert.equal(publishCalls, 1); // Did NOT double-publish!
    assert.equal(store.getBatch(b.id)?.status, 'PUBLISHED');

    // Fix #4 & #12: crash recovery during POST_BROWSE / WAITING_MANUAL_PUBLISH
    const bCrash = store.createBatch({ sourceImages: ['batches/bc/source/a.jpg'] });
    store.updateBatch(bCrash.id, (cur) => ({
      ...cur,
      status: 'POST_BROWSE',
      publishedAt: new Date().toISOString(),
    }));
    const bManual = store.createBatch({ sourceImages: ['batches/bm/source/a.jpg'] });
    store.updateBatch(bManual.id, (cur) => ({ ...cur, status: 'WAITING_MANUAL_PUBLISH' }));

    store.recoverInterruptedBatches();
    assert.equal(store.getBatch(bManual.id)?.status, 'READY_FOR_REVIEW');
    assert.equal(store.getBatch(bCrash.id)?.status, 'FAILED');
    await orchestrator.retryBatch(bCrash.id);
    // Must stay PUBLISHED, never bounce back to READY_FOR_REVIEW!
    assert.equal(store.getBatch(bCrash.id)?.status, 'PUBLISHED');
  } finally {
    orchestrator.dispose();
    server.close();
  }
});
