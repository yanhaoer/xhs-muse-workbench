import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { MuseArtifactAdapter } from '../src/adapters/imageGenerator.js';
import type { BrowserManager, MinimalPage } from '../src/services/browserManager.js';
import type { SelectorConfig } from '../../shared/types.js';

const DEFAULT_SELECTORS: SelectorConfig = JSON.parse(
  fs.readFileSync(
    path.resolve(process.cwd(), 'config/selectors.default.json'),
    'utf-8',
  ),
) as SelectorConfig;

async function makeSampleJpeg(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 600, height: 800, channels: 3, background: color } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

function createFakePage(opts: {
  loggedOut?: boolean;
  fileInputMissing?: boolean;
  imageUrls: string[];
  videoUrls?: string[];
  payloads: Record<string, Buffer>;
}): MinimalPage {
  let uploaded: string[] = [];
  let submitted = false;

  return {
    goto: async () => {},
    bringToFront: async () => {},
    waitForTimeout: async () => {},
    url: () => 'https://muse.ai/library/artifacts/example-outfit-artifact',
    hasAnySelector: async (selectors: string[]) => {
      if (opts.loggedOut && selectors.some((s) => s.includes('Sign in') || s.includes('登录'))) {
        return true;
      }
      return false;
    },
    uploadFiles: async (_selector: string, files: string[]) => {
      if (opts.fileInputMissing) return false;
      uploaded = files;
      return true;
    },
    clickFirst: async () => {
      if (uploaded.length > 0) submitted = true;
      return uploaded.length > 0;
    },
    collectMediaUrls: async () => ({
      images: submitted || opts.fileInputMissing ? opts.imageUrls : [],
      videos: submitted || opts.fileInputMissing ? opts.videoUrls || [] : [],
    }),
    downloadBuffer: async (url: string) => opts.payloads[url] ?? null,
    screenshot: async (outPath: string) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from('fake-png'));
    },
  };
}

test('MuseArtifactAdapter downloads static images + archived video and appends round 2 without overwriting round 1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-muse-'));
  const genDir = path.join(dir, 'generated');
  const videoDir = path.join(dir, 'video');
  const shotDir = path.join(dir, 'shots');
  const img1 = await makeSampleJpeg({ r: 210, g: 190, b: 180 });
  const img2 = await makeSampleJpeg({ r: 180, g: 200, b: 220 });
  const img3 = await makeSampleJpeg({ r: 190, g: 215, b: 195 });
  const vid1 = Buffer.from('fake-mp4-video');

  let activePage = createFakePage({
    imageUrls: ['https://cdn.muse.ai/out1.jpg', 'https://cdn.muse.ai/out2.jpg'],
    videoUrls: ['https://cdn.muse.ai/clip1.mp4'],
    payloads: {
      'https://cdn.muse.ai/out1.jpg': img1,
      'https://cdn.muse.ai/out2.jpg': img2,
      'https://cdn.muse.ai/clip1.mp4': vid1,
    },
  });

  const fakeBrowser = {
    getSelectors: () => DEFAULT_SELECTORS,
    getOrCreatePage: async () => activePage,
    captureScreenshot: async (_p: unknown, out: string) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from('shot'));
      return out;
    },
  } as unknown as BrowserManager;

  const adapter = new MuseArtifactAdapter(fakeBrowser, {
    pollIntervalMs: 5,
    maxWaitMs: 100,
    settleRounds: 1,
  });

  const r1 = await adapter.generate({
    batchId: 'b1',
    artifactUrl: 'https://muse.ai/library/artifacts/example-outfit-artifact',
    sourceImagePaths: ['/tmp/outfit.jpg'],
    round: 1,
    existingUrls: [],
    generatedDir: genDir,
    videoDir,
    screenshotDir: shotDir,
    onLog: () => {},
  });

  assert.equal(r1.status, 'OK');
  if (r1.status !== 'OK') throw new Error('expected OK');
  assert.equal(r1.images.length, 2);
  assert.equal(r1.videos.length, 1);
  assert.match(r1.images[0]!.filename, /^r1-/);
  assert.ok(fs.existsSync(path.join(genDir, r1.images[0]!.filename)));
  assert.ok(fs.existsSync(path.join(videoDir, r1.videos[0]!.filename)));

  // Round 2 supplement includes one duplicate URL and one brand-new URL
  activePage = createFakePage({
    imageUrls: ['https://cdn.muse.ai/out1.jpg', 'https://cdn.muse.ai/out3.jpg'],
    videoUrls: [],
    payloads: {
      'https://cdn.muse.ai/out1.jpg': img1,
      'https://cdn.muse.ai/out3.jpg': img3,
    },
  });

  const r2 = await adapter.generate({
    batchId: 'b1',
    artifactUrl: 'https://muse.ai/library/artifacts/example-outfit-artifact',
    sourceImagePaths: ['/tmp/outfit.jpg'],
    round: 2,
    existingUrls: ['https://cdn.muse.ai/out1.jpg', 'https://cdn.muse.ai/out2.jpg'],
    generatedDir: genDir,
    videoDir,
    screenshotDir: shotDir,
    onLog: () => {},
  });

  assert.equal(r2.status, 'OK');
  if (r2.status !== 'OK') throw new Error('expected OK');
  assert.equal(r2.images.length, 1);
  assert.match(r2.images[0]!.filename, /^r2-/);
  // Round 1 file is untouched
  assert.ok(fs.existsSync(path.join(genDir, r1.images[0]!.filename)));
});

test('MuseArtifactAdapter pauses into WAITING_HUMAN with screenshot on login gate and supports rescanCurrentPage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-muse-wait-'));
  const img1 = await makeSampleJpeg({ r: 200, g: 180, b: 170 });

  let loggedOut = true;
  const fakePage = createFakePage({
    loggedOut: false,
    fileInputMissing: true,
    imageUrls: ['https://cdn.muse.ai/rescanned.jpg'],
    payloads: { 'https://cdn.muse.ai/rescanned.jpg': img1 },
  });
  fakePage.hasAnySelector = async (selectors: string[]) =>
    loggedOut && selectors.some((s) => s.includes('Sign in') || s.includes('登录'));

  const fakeBrowser = {
    getSelectors: () => DEFAULT_SELECTORS,
    getOrCreatePage: async () => fakePage,
    captureScreenshot: async (_p: unknown, out: string) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from('shot'));
      return out;
    },
  } as unknown as BrowserManager;

  const adapter = new MuseArtifactAdapter(fakeBrowser, {
    pollIntervalMs: 5,
    maxWaitMs: 60,
    settleRounds: 1,
  });

  const paused = await adapter.generate({
    batchId: 'b2',
    artifactUrl: 'https://muse.ai/library/artifacts/example-outfit-artifact',
    sourceImagePaths: ['/tmp/outfit.jpg'],
    round: 1,
    existingUrls: [],
    generatedDir: path.join(dir, 'generated'),
    videoDir: path.join(dir, 'video'),
    screenshotDir: path.join(dir, 'shots'),
    onLog: () => {},
  });

  assert.equal(paused.status, 'WAITING_HUMAN');
  if (paused.status !== 'WAITING_HUMAN') throw new Error('expected WAITING_HUMAN');
  assert.ok(fs.existsSync(paused.screenshotPath));

  // User completes step manually and clicks rescan
  loggedOut = false;
  const rescanned = await adapter.rescanCurrentPage({
    batchId: 'b2',
    artifactUrl: 'https://muse.ai/library/artifacts/example-outfit-artifact',
    sourceImagePaths: ['/tmp/outfit.jpg'],
    round: 1,
    existingUrls: [],
    generatedDir: path.join(dir, 'generated'),
    videoDir: path.join(dir, 'video'),
    screenshotDir: path.join(dir, 'shots'),
    onLog: () => {},
  });

  assert.equal(rescanned.status, 'OK');
  if (rescanned.status !== 'OK') throw new Error('expected OK');
  assert.equal(rescanned.images.length, 1);
});
