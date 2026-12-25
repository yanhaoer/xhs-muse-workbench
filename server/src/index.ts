import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import multer from 'multer';
import type {
  AppSettings,
  BannedWordRule,
  CheckpointAction,
  GoldenHourWindow,
  ImageAsset,
  ReviewDraft,
} from '../../shared/types.js';
import { CLIENT_DIST_DIR, config, isLoopbackAddress } from './config.js';
import { BatchStore } from './storage/batchStore.js';
import { AntigravityBrain } from './services/antigravityBrain.js';
import { BrowserManager } from './services/browserManager.js';
import { MuseArtifactAdapter } from './adapters/imageGenerator.js';
import { PlaywrightXhsSearchDriver, XhsScraper } from './adapters/xhsScraper.js';
import {
  PlaywrightXhsCreatorDriver,
  XhsPublisher,
  computeGoldenHourSlot,
  validateScheduleTime,
} from './adapters/xhsPublisher.js';
import { PlaywrightXhsReadOnlyDriver, XhsPostBrowse } from './adapters/xhsPostBrowse.js';
import { PipelineOrchestrator } from './services/pipelineOrchestrator.js';
import { WsHub } from './wsHub.js';
import { checkTitleLength, scanBannedWords } from './services/bannedWordChecker.js';

export interface AppDeps {
  store: BatchStore;
  brain: AntigravityBrain;
  browser: BrowserManager;
  orchestrator: PipelineOrchestrator;
}

export function createApp(deps: AppDeps): Express {
  const { store, brain, browser, orchestrator } = deps;
  const app = express();

  // Strictly enforce loopback-only access
  app.use((req, res, next) => {
    const ip = req.socket.remoteAddress;
    if (!isLoopbackAddress(ip)) {
      res.status(403).json({ error: 'Loopback access only (127.0.0.1 / ::1)' });
      return;
    }
    next();
  });

  app.use(cors({ origin: /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/ }));
  app.use(express.json({ limit: '5mb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 4, fileSize: 20 * 1024 * 1024 },
  });

  app.get('/api/status', async (_req, res) => {
    const antigravity = await brain.checkConnection();
    res.json({
      antigravity,
      browser: browser.getStatus(),
      frequency: store.checkPublishFrequency(),
    });
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ settings: store.getSettings() });
  });

  app.put('/api/settings', (req, res) => {
    const patch = (req.body || {}) as Partial<AppSettings>;
    const updated = store.updateSettings(patch);
    res.json({ settings: updated });
  });

  app.get('/api/banned-words', (_req, res) => {
    res.json({ rules: store.getBannedWords() });
  });

  app.put('/api/banned-words', (req, res) => {
    const rules = Array.isArray(req.body?.rules) ? (req.body.rules as BannedWordRule[]) : [];
    res.json({ rules: store.saveBannedWords(rules) });
  });

  app.post('/api/banned-words/check', (req, res) => {
    const text = String(req.body?.text || '');
    res.json({ matches: scanBannedWords(text, store.getBannedWords()) });
  });

  app.post('/api/schedule/golden-hour', (req, res) => {
    const win = (req.body?.window || 'evening') as GoldenHourWindow;
    const valid: GoldenHourWindow =
      win === 'morning' || win === 'noon' || win === 'evening' ? win : 'evening';
    res.json({ scheduledFor: computeGoldenHourSlot(valid) });
  });

  app.post('/api/browser/open-login', async (req, res) => {
    try {
      const target = String(req.body?.target || 'muse');
      const settings = store.getSettings();
      const url =
        target === 'xhs'
          ? 'https://creator.xiaohongshu.com/publish/publish'
          : settings.museArtifactUrl;
      await browser.openLoginPage(url);
      res.json({ ok: true, url });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/batches', (_req, res) => {
    res.json({ batches: store.listBatches() });
  });

  app.get('/api/batches/:id', (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    res.json({ batch });
  });

  app.post('/api/batches', upload.array('images', 4), (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) || [];
    if (files.length === 0) {
      res.status(400).json({ error: '请至少上传 1 张服装原图' });
      return;
    }

    const batchId = `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const sourceDir = path.join(store.getBatchDir(batchId), 'source');
    fs.mkdirSync(sourceDir, { recursive: true });

    const sourceRelPaths: string[] = [];
    files.forEach((f, idx) => {
      const ext = path.extname(f.originalname || '.jpg').toLowerCase() || '.jpg';
      const safeExt = /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : '.jpg';
      const filename = `source-${idx + 1}${safeExt}`;
      const absPath = path.join(sourceDir, filename);
      fs.writeFileSync(absPath, f.buffer);
      sourceRelPaths.push(path.relative(store.dataDir, absPath).split(path.sep).join('/'));
    });

    const userNote = String(req.body?.userNote || '').trim();
    const rawKeywords = String(req.body?.manualKeywords || '').trim();
    const manualKeywords = rawKeywords
      ? rawKeywords
          .split(/[,，、\s]+/)
          .map((k) => k.trim())
          .filter(Boolean)
      : [];

    const batch = store.createBatch({
      id: batchId,
      sourceImages: sourceRelPaths,
      userNote,
      manualKeywords,
    });

    orchestrator.startBatch(batch.id).catch((err) => {
      console.error(`[batch ${batch.id}] startBatch failed:`, err);
    });
    res.status(201).json({ batch });
  });

  app.post('/api/batches/:id/supplement-muse', (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    if (orchestrator.isBatchBusy(batch.id)) {
      res.status(409).json({ error: '该批次正在执行任务中，请稍候' });
      return;
    }
    orchestrator.supplementMuseImages(batch.id).catch((err) => {
      console.error(`[batch ${batch.id}] supplementMuseImages failed:`, err);
    });
    res.json({ ok: true });
  });

  app.post('/api/batches/:id/checkpoint', (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    if (orchestrator.isBatchBusy(batch.id)) {
      res.status(409).json({ error: '该批次正在执行任务中，请稍候' });
      return;
    }
    const action = req.body?.action as CheckpointAction;
    const allowed: CheckpointAction[] = [
      'continue',
      'rescan',
      'skip_scrape',
      'confirm_published',
      'return_to_review',
    ];
    if (!allowed.includes(action)) {
      res.status(400).json({ error: 'Invalid checkpoint action' });
      return;
    }
    orchestrator.resumeHumanCheckpoint(batch.id, action).catch((err) => {
      console.error(`[batch ${batch.id}] resumeHumanCheckpoint failed:`, err);
    });
    res.json({ ok: true });
  });

  app.post('/api/batches/:id/retry', (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    if (orchestrator.isBatchBusy(batch.id)) {
      res.status(409).json({ error: '该批次正在执行任务中，请稍候' });
      return;
    }
    orchestrator.retryBatch(batch.id).catch((err) => {
      console.error(`[batch ${batch.id}] retryBatch failed:`, err);
    });
    res.json({ ok: true });
  });

  app.put('/api/batches/:id/review', (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    const review = req.body?.review as ReviewDraft | undefined;
    const images = req.body?.images as ImageAsset[] | undefined;
    const updated = store.updateBatch(batch.id, (b) => ({
      ...b,
      review: review ?? b.review,
      images: images ?? b.images,
    }));
    res.json({ batch: updated });
  });

  app.post('/api/batches/:id/publish', async (req, res) => {
    const batch = store.getBatch(req.params.id);
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    if (orchestrator.isBatchBusy(batch.id)) {
      res.status(409).json({ error: '该批次正在执行发布或出图任务，请勿重复提交' });
      return;
    }
    try {
      const review = (req.body?.review as ReviewDraft | undefined) ?? batch.review;
      const images = (req.body?.images as ImageAsset[] | undefined) ?? batch.images;
      const ignoreFrequencyWarning = Boolean(req.body?.ignoreFrequencyWarning);

      const selectedImages = images.filter((img) => img.selected);
      if (selectedImages.length === 0) {
        res.status(400).json({ error: '请至少勾选 1 张成图再发布' });
        return;
      }
      if (!review.title?.trim() || !checkTitleLength(review.title).ok) {
        res.status(400).json({ error: '标题不能为空且不能超过 20 个字' });
        return;
      }
      if (review.publishMode === 'auto_scheduled') {
        const schedCheck = validateScheduleTime(review.scheduledFor);
        if (!schedCheck.ok) {
          res.status(400).json({ error: schedCheck.error });
          return;
        }
      }

      // Check frequency synchronously before kicking off background publish
      if (review.publishMode !== 'save_draft' && !ignoreFrequencyWarning) {
        const freq = store.checkPublishFrequency();
        if (freq.shouldWarn) {
          res.json({ started: false, warning: freq });
          return;
        }
      }

      orchestrator
        .submitReviewAndPublish(batch.id, {
          review,
          images,
          ignoreFrequencyWarning: true,
        })
        .catch((err) => {
          console.error(`[batch ${batch.id}] submitReviewAndPublish failed:`, err);
        });
      res.json({ started: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Safe local file serving strictly restricted to DATA_DIR/batches with realpath containment
  app.get('/api/files/*', (req, res) => {
    let rel: string;
    try {
      rel = decodeURIComponent(req.path.replace(/^\/api\/files\//, ''));
    } catch {
      res.status(400).json({ error: 'Invalid file path encoding' });
      return;
    }
    const batchesRoot = path.resolve(store.dataDir, 'batches');
    const resolved = path.resolve(store.dataDir, rel);
    if (!resolved.startsWith(`${batchesRoot}${path.sep}`)) {
      res.status(403).json({ error: 'Forbidden path' });
      return;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    const realBatchesRoot = fs.realpathSync(batchesRoot);
    const realTarget = fs.realpathSync(resolved);
    if (!realTarget.startsWith(`${realBatchesRoot}${path.sep}`)) {
      res.status(403).json({ error: 'Forbidden symlink target' });
      return;
    }
    res.sendFile(realTarget);
  });

  // Static production frontend if built
  if (fs.existsSync(CLIENT_DIST_DIR)) {
    app.use(express.static(CLIENT_DIST_DIR));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
    });
  }

  return app;
}

export function startServer(port = config.port, dataDir = config.dataDir) {
  const store = new BatchStore(dataDir);
  const recovered = store.recoverInterruptedBatches();
  if (recovered.length > 0) {
    console.log(`[startup] Recovered ${recovered.length} interrupted batch(es): ${recovered.join(', ')}`);
  }

  const brain = new AntigravityBrain();
  const browser = new BrowserManager(dataDir);
  const wsHub = new WsHub();
  const orchestrator = new PipelineOrchestrator({
    store,
    brain,
    imageGenerator: new MuseArtifactAdapter(browser),
    scraper: new XhsScraper(store, new PlaywrightXhsSearchDriver(browser)),
    publisher: new XhsPublisher(new PlaywrightXhsCreatorDriver(browser)),
    postBrowse: new XhsPostBrowse(new PlaywrightXhsReadOnlyDriver(browser)),
    wsHub,
  });

  const app = createApp({ store, brain, browser, orchestrator });
  const server = http.createServer(app);
  wsHub.attach(server);

  server.listen(port, config.host, () => {
    console.log(`[xhs-muse-workbench] Running at http://${config.host}:${port}`);
  });

  const shutdown = async () => {
    orchestrator.dispose();
    wsHub.close();
    await browser.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  return { server, store, orchestrator, browser };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  startServer();
}
