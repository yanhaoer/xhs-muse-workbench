import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { isLoopbackAddress } from '../src/config.js';
import { BatchStore } from '../src/storage/batchStore.js';
import { AntigravityBrain } from '../src/services/antigravityBrain.js';
import type { ImageGeneratorAdapter } from '../src/adapters/imageGenerator.js';
import type { XhsScraper } from '../src/adapters/xhsScraper.js';
import type { XhsPublisher, XhsPublishRequest } from '../src/adapters/xhsPublisher.js';
import type { XhsPostBrowse } from '../src/adapters/xhsPostBrowse.js';
import type { BrowserManager } from '../src/services/browserManager.js';
import { PipelineOrchestrator } from '../src/services/pipelineOrchestrator.js';
import { WsHub } from '../src/wsHub.js';
import { createApp } from '../src/index.js';
import type { Batch } from '../../shared/types.js';

async function createSampleImageFile(filePath: string, color: { r: number; g: number; b: number }) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await sharp({ create: { width: 900, height: 1200, channels: 3, background: color } })
    .jpeg({ quality: 90 })
    .toFile(filePath);
}

test('isLoopbackAddress enforces local-only access strictly', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.50'), false);
  assert.equal(isLoopbackAddress(undefined), false);
});

test('PipelineOrchestrator runs end-to-end flow, supplement round, 4 publish modes, and post-browse gating', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-orch-'));
  const store = new BatchStore(dir);
  const wsHub = new WsHub();
  const brain = new AntigravityBrain({ lsAddress: '', csrfToken: '' });

  let postBrowseCalls = 0;
  let publishModeOverride: 'cancelled' | 'normal' = 'normal';

  const fakeImageGen: ImageGeneratorAdapter = {
    name: 'FakeMuse',
    async generate(req) {
      const files = [];
      const count = req.round === 1 ? 5 : 2;
      for (let i = 1; i <= count; i += 1) {
        const filename = `r${req.round}-0${i}.jpg`;
        const abs = path.join(req.generatedDir, filename);
        await createSampleImageFile(abs, { r: 200 - i * 10, g: 190, b: 180 + i * 5 });
        files.push({
          id: `img-r${req.round}-${i}`,
          round: req.round,
          filename,
          absolutePath: abs,
          sourceUrl: `https://muse.ai/r${req.round}/${i}.jpg`,
          width: 900,
          height: 1200,
          isThreeToFour: true,
        });
      }
      return { status: 'OK', images: files, videos: [] };
    },
  };

  const fakeScraper = {
    async fetchReference(keyword: string) {
      return {
        status: 'OK' as const,
        fromCache: false,
        data: {
          keyword,
          fetchedAt: new Date().toISOString(),
          cards: [{ title: '早秋灰色开衫显瘦穿搭', likes: 2400, url: 'https://xhs/1' }],
          details: [
            {
              title: '早秋灰色开衫显瘦穿搭',
              likes: 2400,
              url: 'https://xhs/1',
              bodySnippet: '显瘦又百搭',
              tags: ['早秋穿搭', '梨形穿搭'],
              comments: ['请问160穿S还是M？'],
            },
          ],
        },
      };
    },
  } as unknown as XhsScraper;

  const fakePublisher = {
    async publish(req: XhsPublishRequest) {
      if (req.publishMode === 'save_draft') {
        return { status: 'DRAFT_SAVED' as const };
      }
      if (req.publishMode === 'auto_scheduled') {
        fs.writeFileSync(req.receiptPath, Buffer.from('receipt'));
        return {
          status: 'SCHEDULED' as const,
          scheduledFor: req.scheduledFor!,
          receiptPath: req.receiptPath,
        };
      }
      if (publishModeOverride === 'cancelled') {
        return { status: 'CANCELLED_BY_USER' as const, reason: '用户关闭了页面' };
      }
      fs.writeFileSync(req.receiptPath, Buffer.from('receipt'));
      return { status: 'PUBLISHED' as const, receiptPath: req.receiptPath };
    },
  } as unknown as XhsPublisher;

  const fakePostBrowse = {
    async runReadOnlyBrowse() {
      postBrowseCalls += 1;
      return { visitedCount: 2, collectedQuestions: ['显不显胖？'], collectedTags: ['早秋穿搭'] };
    },
  } as unknown as XhsPostBrowse;

  const fakeBrowser = {
    getStatus: () => ({ running: false, profileDir: path.join(dir, 'profile') }),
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

  // Start ephemeral HTTP server
  const app = createApp({ store, brain, browser: fakeBrowser, orchestrator });
  const server = http.createServer(app);
  wsHub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Upload outfit image via multipart POST /api/batches
    const sampleSrc = path.join(dir, 'upload-src.jpg');
    await createSampleImageFile(sampleSrc, { r: 210, g: 200, b: 195 });

    const form = new FormData();
    form.append('images', new Blob([fs.readFileSync(sampleSrc)], { type: 'image/jpeg' }), 'outfit.jpg');
    form.append('userNote', '早秋灰色开衫');
    form.append('manualKeywords', '灰色针织开衫,韩系显瘦');

    const createRes = await fetch(`${baseUrl}/api/batches`, { method: 'POST', body: form });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { batch: Batch };

    // Wait for async pipeline to reach READY_FOR_REVIEW directly (no profile pause)
    let current = store.getBatch(created.batch.id)!;
    for (let i = 0; i < 40 && current.status !== 'READY_FOR_REVIEW'; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      current = store.getBatch(created.batch.id)!;
    }
    assert.equal(current.status, 'READY_FOR_REVIEW');
    assert.equal(current.images.length, 5);
    const selected = current.images.filter((i) => i.selected).sort((a, b) => a.order - b.order);
    assert.equal(selected.length, 4);
    assert.equal(selected[0]?.category, 'mirror_selfie');
    assert.equal(selected[3]?.category, 'flatlay');
    assert.equal(current.copyVariants.length, 3);

    // Review Focus #1: supplement Muse images appends round 2 without losing round 1 selection
    await orchestrator.supplementMuseImages(current.id);
    const afterSupp = store.getBatch(current.id)!;
    assert.equal(afterSupp.images.length, 7);
    assert.equal(afterSupp.images.filter((i) => i.round === 1 && i.selected).length, 4);

    // Review Focus #3: pause_on_publish cancelled by user returns cleanly to READY_FOR_REVIEW
    publishModeOverride = 'cancelled';
    await orchestrator.submitReviewAndPublish(current.id, {
      review: { ...afterSupp.review, publishMode: 'pause_on_publish' },
      images: afterSupp.images,
      ignoreFrequencyWarning: true,
    });
    assert.equal(store.getBatch(current.id)?.status, 'READY_FOR_REVIEW');
    assert.equal(postBrowseCalls, 0);

    // Review Focus #4: save_draft ends in DRAFT_SAVED and NEVER runs postBrowse
    publishModeOverride = 'normal';
    await orchestrator.submitReviewAndPublish(current.id, {
      review: { ...afterSupp.review, publishMode: 'save_draft' },
      images: afterSupp.images,
      ignoreFrequencyWarning: true,
    });
    assert.equal(store.getBatch(current.id)?.status, 'DRAFT_SAVED');
    assert.equal(postBrowseCalls, 0);

    // Real publish with assisted_readonly triggers postBrowse once and archives corpus questions
    await orchestrator.submitReviewAndPublish(current.id, {
      review: {
        ...afterSupp.review,
        publishMode: 'pause_on_publish',
        postBrowseMode: 'assisted_readonly',
      },
      images: afterSupp.images,
      ignoreFrequencyWarning: true,
    });
    assert.equal(store.getBatch(current.id)?.status, 'PUBLISHED');
    assert.equal(postBrowseCalls, 1);
    assert.ok(store.getTagCorpus().questions.includes('显不显胖？'));
  } finally {
    orchestrator.dispose();
    server.close();
  }
});
