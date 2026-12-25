import fs from 'node:fs';
import path from 'node:path';
import type {
  Batch,
  BatchLog,
  BatchStatus,
  CheckpointAction,
  FrequencyCheckResult,
  ImageAsset,
  ReviewDraft,
  SearchCacheEntry,
} from '../../../shared/types.js';
import type { BatchStore } from '../storage/batchStore.js';
import type { AntigravityBrain } from './antigravityBrain.js';
import type { ImageGeneratorAdapter, GeneratedImageFile, GeneratedVideoFile } from '../adapters/imageGenerator.js';
import type { XhsScraper } from '../adapters/xhsScraper.js';
import type { XhsPublisher } from '../adapters/xhsPublisher.js';
import type { XhsPostBrowse } from '../adapters/xhsPostBrowse.js';
import type { WsHub } from '../wsHub.js';
import { preparePublishImage } from './imageProcessor.js';

export interface ReviewSubmitInput {
  review: ReviewDraft;
  images: ImageAsset[];
  ignoreFrequencyWarning?: boolean;
}

interface OrchestratorDeps {
  store: BatchStore;
  brain: AntigravityBrain;
  imageGenerator: ImageGeneratorAdapter;
  scraper: XhsScraper;
  publisher: XhsPublisher;
  postBrowse: XhsPostBrowse;
  wsHub: WsHub;
}

export class PipelineOrchestrator {
  private readonly store: BatchStore;
  private readonly brain: AntigravityBrain;
  private readonly imageGenerator: ImageGeneratorAdapter;
  private readonly scraper: XhsScraper;
  private readonly publisher: XhsPublisher;
  private readonly postBrowse: XhsPostBrowse;
  private readonly wsHub: WsHub;
  private readonly reminderTimers = new Map<string, NodeJS.Timeout>();
  private readonly activeBatches = new Set<string>();

  constructor(deps: OrchestratorDeps) {
    this.store = deps.store;
    this.brain = deps.brain;
    this.imageGenerator = deps.imageGenerator;
    this.scraper = deps.scraper;
    this.publisher = deps.publisher;
    this.postBrowse = deps.postBrowse;
    this.wsHub = deps.wsHub;
  }

  isBatchBusy(batchId: string): boolean {
    return this.activeBatches.has(batchId);
  }

  private async withBatchLock<T>(batchId: string, fn: () => Promise<T>): Promise<T> {
    if (this.activeBatches.has(batchId)) {
      throw new Error(`批次 ${batchId} 正在执行中，请等待当前操作完成`);
    }
    this.activeBatches.add(batchId);
    try {
      return await fn();
    } finally {
      this.activeBatches.delete(batchId);
    }
  }

  private toRelativeDataPath(absPath: string): string {
    return path.relative(this.store.dataDir, absPath).split(path.sep).join('/');
  }

  private toAbsoluteDataPath(relPath: string): string {
    if (!relPath || path.isAbsolute(relPath)) {
      throw new Error(`非法路径越界：不允许绝对路径 (${relPath})`);
    }
    const batchesRoot = path.resolve(this.store.dataDir, 'batches');
    const resolved = path.resolve(this.store.dataDir, relPath);
    if (!resolved.startsWith(`${batchesRoot}${path.sep}`)) {
      throw new Error(`非法路径越界：文件必须位于批次目录内 (${relPath})`);
    }
    return resolved;
  }

  private appendLog(batchId: string, message: string, level: BatchLog['level'] = 'info'): Batch {
    const log: BatchLog = { timestamp: new Date().toISOString(), level, message };
    const updated = this.store.updateBatch(batchId, (b) => ({
      ...b,
      logs: [...b.logs.slice(-150), log],
    }));
    this.wsHub.broadcast({ type: 'batch:log', batchId, log });
    return updated;
  }

  private updateAndBroadcast(batchId: string, updater: (b: Batch) => Batch): Batch {
    const updated = this.store.updateBatch(batchId, updater);
    this.wsHub.broadcast({ type: 'batch:updated', batch: updated });
    return updated;
  }

  defaultSortImages(assets: ImageAsset[]): ImageAsset[] {
    const selfies = assets.filter((a) => a.category === 'mirror_selfie');
    const flatlays = assets.filter((a) => a.category === 'flatlay');
    const others = assets.filter((a) => a.category === 'other');

    // Recommended XHS 4-image narrative: 3 mirror selfies (cover first) + 1 flatlay at #4
    const chosen: ImageAsset[] = [
      ...selfies.slice(0, 3),
      ...flatlays.slice(0, 1),
    ];
    if (chosen.length < 4) {
      const remainingPool = [
        ...selfies.slice(3),
        ...flatlays.slice(1),
        ...others,
      ];
      for (const item of remainingPool) {
        if (chosen.length >= 4) break;
        chosen.push(item);
      }
    }
    const chosenIds = new Set(chosen.map((c) => c.id));
    const ordered: ImageAsset[] = [
      ...chosen.map((item, idx) => ({ ...item, selected: true, order: idx })),
      ...assets
        .filter((a) => !chosenIds.has(a.id))
        .map((item, idx) => ({ ...item, selected: false, order: chosen.length + idx })),
    ];
    return ordered;
  }

  private async mergeGeneratedMedia(
    batchId: string,
    round: number,
    genImages: GeneratedImageFile[],
    genVideos: GeneratedVideoFile[],
    preserveExistingSelection: boolean,
  ): Promise<Batch> {
    const settings = this.store.getSettings();
    const batchDir = this.store.getBatchDir(batchId);
    const categories = await this.brain.classifyGeneratedImages({
      batchId,
      imagePaths: genImages.map((g) => g.absolutePath),
      outputPath: path.join(batchDir, `image-categories-r${round}.json`),
      model: settings.antigravityModel,
      cleanupPolicy: settings.cleanupPolicy,
    });

    return this.updateAndBroadcast(batchId, (b) => {
      const baseOrder = b.images.length;
      const newAssets: ImageAsset[] = genImages.map((g, idx) => ({
        id: g.id,
        round: g.round,
        filename: g.filename,
        relativePath: this.toRelativeDataPath(g.absolutePath),
        sourceUrl: g.sourceUrl,
        category: categories[g.filename] || 'mirror_selfie',
        selected: false,
        order: baseOrder + idx,
        width: g.width,
        height: g.height,
        isThreeToFour: g.isThreeToFour,
      }));

      const newVideos = genVideos.map((v) => ({
        id: v.id,
        round: v.round,
        filename: v.filename,
        relativePath: this.toRelativeDataPath(v.absolutePath),
        sourceUrl: v.sourceUrl,
      }));

      const combinedImages = [...b.images, ...newAssets];
      const finalImages = preserveExistingSelection
        ? combinedImages
        : this.defaultSortImages(combinedImages);

      return {
        ...b,
        museRounds: Math.max(b.museRounds, round),
        images: finalImages,
        videos: [...b.videos, ...newVideos],
      };
    });
  }

  async startBatch(batchId: string, opts?: { skipScrape?: boolean; rescanMuse?: boolean }): Promise<void> {
    return this.withBatchLock(batchId, async () => {
      await this.startBatchUnlocked(batchId, opts);
    });
  }

  private async startBatchUnlocked(
    batchId: string,
    opts?: { skipScrape?: boolean; rescanMuse?: boolean },
  ): Promise<void> {
    const batch = this.store.getBatch(batchId);
    if (!batch) throw new Error(`Batch not found: ${batchId}`);
    const settings = this.store.getSettings();
    const batchDir = this.store.getBatchDir(batchId);
    const generatedDir = path.join(batchDir, 'generated');
    const videoDir = path.join(batchDir, 'video');
    const screenshotDir = path.join(batchDir, 'screenshots');

    try {
      // Stage 1: Analyze outfit (direct pass-through, zero extra human pause)
      let profile = batch.profile;
      if (!profile) {
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'ANALYZING',
          checkpoint: null,
          errorMessage: undefined,
        }));
        this.appendLog(batchId, '正在调用模型分析服装原图特征（品类、色系、版型、痛点与搜索词）…');

        profile = await this.brain.analyzeOutfit({
          batchId,
          imagePaths: batch.sourceImages.map((rel) => this.toAbsoluteDataPath(rel)),
          userNote: batch.userNote,
          manualKeywords: batch.manualKeywords,
          outputPath: path.join(batchDir, 'outfit-profile.json'),
          model: settings.antigravityModel,
          cleanupPolicy: settings.cleanupPolicy,
        });

        this.updateAndBroadcast(batchId, (b) => ({ ...b, profile }));
        this.appendLog(
          batchId,
          `服装建档完成：${profile.category}（核心搜索词：${profile.searchKeywords.join(' / ')}）`,
        );
      }

      // Stage 2: Parallel Muse image generation + Xiaohongshu reference scraping & copywriting
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'GENERATING',
        checkpoint: null,
      }));

      const currentBatch = this.store.getBatch(batchId)!;
      const needMuse = currentBatch.images.length === 0 || Boolean(opts?.rescanMuse);
      const needCopy = currentBatch.copyVariants.length === 0;

      const musePromise = (async () => {
        if (!needMuse) return { status: 'OK' as const };
        const round = Math.max(1, currentBatch.museRounds || 1);
        const existingUrls = [
          ...currentBatch.images.map((i) => i.sourceUrl).filter((u): u is string => Boolean(u)),
          ...currentBatch.videos.map((v) => v.sourceUrl).filter((u): u is string => Boolean(u)),
        ];
        const req = {
          batchId,
          artifactUrl: settings.museArtifactUrl,
          sourceImagePaths: currentBatch.sourceImages.map((rel) => this.toAbsoluteDataPath(rel)),
          round,
          existingUrls,
          generatedDir,
          videoDir,
          screenshotDir,
          onLog: (msg: string) => this.appendLog(batchId, msg),
        };
        const res =
          opts?.rescanMuse && this.imageGenerator.rescanCurrentPage
            ? await this.imageGenerator.rescanCurrentPage(req)
            : await this.imageGenerator.generate(req);

        if (res.status === 'WAITING_HUMAN') {
          return res;
        }
        await this.mergeGeneratedMedia(batchId, round, res.images, res.videos, false);
        return { status: 'OK' as const };
      })();

      const copyPromise = (async () => {
        if (!needCopy) return { status: 'OK' as const };
        const keyword = profile.searchKeywords[0] || `${profile.category} 穿搭`;
        let reference: SearchCacheEntry | null = null;
        let fromCache = false;

        if (!opts?.skipScrape) {
          const scrapeRes = await this.scraper.fetchReference(keyword, screenshotDir, (msg) =>
            this.appendLog(batchId, msg),
          );
          if (scrapeRes.status === 'WAITING_HUMAN') {
            return scrapeRes;
          }
          reference = scrapeRes.data;
          fromCache = scrapeRes.fromCache;
        } else {
          this.appendLog(batchId, '已跳过小红书网页采集，直接结合本地词库与模型生成 3 套文案…');
        }

        const corpus = this.store.getTagCorpus();
        const variants = await this.brain.generateCopyVariants({
          batchId,
          profile,
          reference,
          corpusQuestions: corpus.questions,
          outputPath: path.join(batchDir, 'copy-variants.json'),
          model: settings.antigravityModel,
          cleanupPolicy: settings.cleanupPolicy,
        });

        const first = variants[0];
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          referenceFromCache: fromCache,
          referenceKeyword: keyword,
          copyVariants: variants,
          review: {
            ...b.review,
            selectedVariantId: first?.id || '',
            title: first?.title || '',
            body: first?.body || '',
            tags: first?.tags || [],
            commentHook: first?.commentHook || '',
            imageOptions: {
              ...b.review.imageOptions,
              coverCaptionText:
                b.review.imageOptions.coverCaptionText ||
                `${profile.styleTags[0] || '今日穿搭'}｜${profile.painPoints[0] || profile.category}`,
            },
          },
        }));
        this.appendLog(batchId, `已生成 ${variants.length} 套小红书风格文案与推荐标签。`);
        return { status: 'OK' as const };
      })();

      const [museRes, copyRes] = await Promise.all([musePromise, copyPromise]);

      if (museRes.status === 'WAITING_HUMAN') {
        const checkpoint = {
          stage: 'MUSE_GENERATION' as const,
          reason: museRes.reason,
          screenshotRelativePath: this.toRelativeDataPath(museRes.screenshotPath),
          allowRescan: museRes.allowRescan,
          allowSkipScrape: false,
          createdAt: new Date().toISOString(),
        };
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'WAITING_HUMAN',
          checkpoint,
        }));
        this.wsHub.broadcast({ type: 'human:checkpoint', batchId, checkpoint });
        return;
      }

      if (copyRes.status === 'WAITING_HUMAN') {
        const checkpoint = {
          stage: 'XHS_SCRAPE' as const,
          reason: copyRes.reason,
          screenshotRelativePath: this.toRelativeDataPath(copyRes.screenshotPath),
          allowRescan: false,
          allowSkipScrape: true,
          createdAt: new Date().toISOString(),
        };
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'WAITING_HUMAN',
          checkpoint,
        }));
        this.wsHub.broadcast({ type: 'human:checkpoint', batchId, checkpoint });
        return;
      }

      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'READY_FOR_REVIEW',
        checkpoint: null,
        errorMessage: undefined,
      }));
      this.appendLog(batchId, '出图与文案均已就绪，请在审核台挑图、微调文案并确认发布。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const current = this.store.getBatch(batchId);
      const failedStage: BatchStatus =
        current && current.status !== 'FAILED' ? current.status : 'GENERATING';
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'FAILED',
        lastFailedStage: failedStage,
        errorMessage: msg,
      }));
      this.appendLog(batchId, `执行异常：${msg}`, 'error');
    }
  }

  async supplementMuseImages(batchId: string): Promise<void> {
    return this.withBatchLock(batchId, async () => {
      await this.supplementMuseImagesUnlocked(batchId);
    });
  }

  private async supplementMuseImagesUnlocked(batchId: string): Promise<void> {
    const batch = this.store.getBatch(batchId);
    if (!batch) throw new Error(`Batch not found: ${batchId}`);
    const settings = this.store.getSettings();
    const batchDir = this.store.getBatchDir(batchId);
    const nextRound = (batch.museRounds || 1) + 1;

    this.updateAndBroadcast(batchId, (b) => ({
      ...b,
      status: 'GENERATING',
      checkpoint: null,
    }));
    this.appendLog(batchId, `正在发起第 ${nextRound} 轮 Muse 补图（保留既有图片与选择）…`);

    try {
      const existingUrls = [
        ...batch.images.map((i) => i.sourceUrl).filter((u): u is string => Boolean(u)),
        ...batch.videos.map((v) => v.sourceUrl).filter((u): u is string => Boolean(u)),
      ];
      const res = await this.imageGenerator.generate({
        batchId,
        artifactUrl: settings.museArtifactUrl,
        sourceImagePaths: batch.sourceImages.map((rel) => this.toAbsoluteDataPath(rel)),
        round: nextRound,
        existingUrls,
        generatedDir: path.join(batchDir, 'generated'),
        videoDir: path.join(batchDir, 'video'),
        screenshotDir: path.join(batchDir, 'screenshots'),
        onLog: (msg) => this.appendLog(batchId, msg),
      });

      if (res.status === 'WAITING_HUMAN') {
        const checkpoint = {
          stage: 'MUSE_SUPPLEMENT' as const,
          reason: res.reason,
          screenshotRelativePath: this.toRelativeDataPath(res.screenshotPath),
          allowRescan: res.allowRescan,
          allowSkipScrape: false,
          createdAt: new Date().toISOString(),
        };
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'WAITING_HUMAN',
          checkpoint,
        }));
        this.wsHub.broadcast({ type: 'human:checkpoint', batchId, checkpoint });
        return;
      }

      await this.mergeGeneratedMedia(batchId, nextRound, res.images, res.videos, true);
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'READY_FOR_REVIEW',
        checkpoint: null,
      }));
      this.appendLog(batchId, `第 ${nextRound} 轮补图完成，新增 ${res.images.length} 张候选图。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'READY_FOR_REVIEW',
        errorMessage: `补图失败：${msg}`,
      }));
      this.appendLog(batchId, `补图失败：${msg}`, 'error');
    }
  }

  async resumeHumanCheckpoint(batchId: string, action: CheckpointAction): Promise<void> {
    return this.withBatchLock(batchId, async () => {
      const batch = this.store.getBatch(batchId);
      if (!batch) throw new Error(`Batch not found: ${batchId}`);
      const stage = batch.checkpoint?.stage;

      try {
        if (stage === 'XHS_PUBLISH_CONFIRM') {
          if (action === 'confirm_published') {
            const isScheduled = batch.review.publishMode === 'auto_scheduled';
            const receiptRel = batch.checkpoint?.screenshotRelativePath;
            this.updateAndBroadcast(batchId, (b) => ({
              ...b,
              status: isScheduled ? 'SCHEDULED' : 'PUBLISHED',
              publishedAt: isScheduled ? b.publishedAt : new Date().toISOString(),
              scheduledFor: isScheduled ? b.review.scheduledFor : b.scheduledFor,
              receiptRelativePath: receiptRel || b.receiptRelativePath,
              checkpoint: null,
              errorMessage: undefined,
            }));
            this.appendLog(
              batchId,
              isScheduled
                ? '用户已确认原生定时排期成功，已安全归档（未重复提交）。'
                : '用户已确认笔记成功发布，已安全归档（未重复点击发布）。',
            );
            return;
          }
          // Default safe action for XHS_PUBLISH_CONFIRM: return to review without re-clicking Publish
          this.updateAndBroadcast(batchId, (b) => ({
            ...b,
            status: 'READY_FOR_REVIEW',
            checkpoint: null,
            errorMessage: '已按你的选择退回审核台，确认小红书未重复发出后再重新提交。',
          }));
          return;
        }

        if (stage === 'XHS_PUBLISH_LOGIN') {
          await this.submitReviewAndPublishUnlocked(batchId, {
            review: batch.review,
            images: batch.images,
            ignoreFrequencyWarning: true,
          });
          return;
        }

        if (stage === 'MUSE_SUPPLEMENT') {
          if (action === 'rescan' && this.imageGenerator.rescanCurrentPage) {
            const settings = this.store.getSettings();
            const batchDir = this.store.getBatchDir(batchId);
            const round = (batch.museRounds || 1) + 1;
            const existingUrls = [
              ...batch.images.map((i) => i.sourceUrl).filter((u): u is string => Boolean(u)),
              ...batch.videos.map((v) => v.sourceUrl).filter((u): u is string => Boolean(u)),
            ];
            const res = await this.imageGenerator.rescanCurrentPage({
              batchId,
              artifactUrl: settings.museArtifactUrl,
              sourceImagePaths: batch.sourceImages.map((rel) => this.toAbsoluteDataPath(rel)),
              round,
              existingUrls,
              generatedDir: path.join(batchDir, 'generated'),
              videoDir: path.join(batchDir, 'video'),
              screenshotDir: path.join(batchDir, 'screenshots'),
              onLog: (msg) => this.appendLog(batchId, msg),
            });
            if (res.status === 'WAITING_HUMAN') {
              const checkpoint = {
                stage: 'MUSE_SUPPLEMENT' as const,
                reason: res.reason,
                screenshotRelativePath: this.toRelativeDataPath(res.screenshotPath),
                allowRescan: res.allowRescan,
                allowSkipScrape: false,
                createdAt: new Date().toISOString(),
              };
              this.updateAndBroadcast(batchId, (b) => ({
                ...b,
                status: 'WAITING_HUMAN',
                checkpoint,
              }));
              this.wsHub.broadcast({ type: 'human:checkpoint', batchId, checkpoint });
              return;
            }
            await this.mergeGeneratedMedia(batchId, round, res.images, res.videos, true);
            this.updateAndBroadcast(batchId, (b) => ({
              ...b,
              status: 'READY_FOR_REVIEW',
              checkpoint: null,
            }));
            return;
          }
          await this.supplementMuseImagesUnlocked(batchId);
          return;
        }

        if (stage === 'MUSE_GENERATION' && action === 'rescan') {
          await this.startBatchUnlocked(batchId, { rescanMuse: true });
          return;
        }

        await this.startBatchUnlocked(batchId, { skipScrape: action === 'skip_scrape' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'FAILED',
          errorMessage: `恢复检查点失败：${msg}`,
        }));
        this.appendLog(batchId, `恢复检查点异常：${msg}`, 'error');
      }
    });
  }

  async retryBatch(batchId: string): Promise<void> {
    return this.withBatchLock(batchId, async () => {
      const batch = this.store.getBatch(batchId);
      if (!batch) throw new Error(`Batch not found: ${batchId}`);

      // Never bounce an already-published batch back to READY_FOR_REVIEW
      if (batch.lastFailedStage === 'POST_BROWSE' || Boolean(batch.publishedAt)) {
        const reminderMsg =
          '该批次笔记已经发布，已恢复为「已发布」归档状态（不会重复发布）；建议自行逛 3~5 分钟同赛道穿搭帖。';
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'PUBLISHED',
          errorMessage: undefined,
        }));
        this.appendLog(batchId, reminderMsg);
        this.wsHub.broadcast({ type: 'reminder:post_browse', batchId, message: reminderMsg });
        return;
      }

      if (batch.lastFailedStage === 'PUBLISHING' && batch.images.length > 0) {
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'READY_FOR_REVIEW',
          errorMessage: undefined,
        }));
        return;
      }

      await this.startBatchUnlocked(batchId);
    });
  }

  private scheduleOnlinePostBrowseReminder(batchId: string, scheduledIso: string): void {
    const existing = this.reminderTimers.get(batchId);
    if (existing) clearTimeout(existing);
    const delayMs = Date.parse(scheduledIso) - Date.now();
    if (delayMs <= 0 || delayMs > 7 * 24 * 3600_000) return;

    const timer = setTimeout(() => {
      this.reminderTimers.delete(batchId);
      const msg = '你的定时小红书穿搭笔记已到发布时间，建议现在用手机或浏览器自然逛 3~5 分钟同赛道穿搭帖。';
      this.appendLog(batchId, msg);
      this.wsHub.broadcast({ type: 'reminder:post_browse', batchId, message: msg });
    }, delayMs);
    timer.unref();
    this.reminderTimers.set(batchId, timer);
  }

  async submitReviewAndPublish(
    batchId: string,
    input: ReviewSubmitInput,
  ): Promise<{ warning?: FrequencyCheckResult; started: boolean }> {
    return this.withBatchLock(batchId, async () => {
      return this.submitReviewAndPublishUnlocked(batchId, input);
    });
  }

  private async submitReviewAndPublishUnlocked(
    batchId: string,
    input: ReviewSubmitInput,
  ): Promise<{ warning?: FrequencyCheckResult; started: boolean }> {
    const batch = this.store.getBatch(batchId);
    if (!batch) throw new Error(`Batch not found: ${batchId}`);

    const selectedImages = input.images
      .filter((img) => img.selected)
      .sort((a, b) => a.order - b.order);
    if (selectedImages.length === 0) {
      throw new Error('请至少勾选 1 张成图再发布');
    }

    // Validate image paths strictly before mutating status
    for (const img of selectedImages) {
      this.toAbsoluteDataPath(img.relativePath);
    }

    // Persist review edits first
    this.updateAndBroadcast(batchId, (b) => ({
      ...b,
      review: input.review,
      images: input.images,
    }));

    // Frequency protection applies to real publishes/schedules, not save_draft
    if (input.review.publishMode !== 'save_draft' && !input.ignoreFrequencyWarning) {
      const freq = this.store.checkPublishFrequency();
      if (freq.shouldWarn) {
        return { warning: freq, started: false };
      }
    }

    this.updateAndBroadcast(batchId, (b) => ({
      ...b,
      status: 'PUBLISHING',
      checkpoint: null,
      errorMessage: undefined,
    }));

    const batchDir = this.store.getBatchDir(batchId);
    const exportDir = path.join(batchDir, 'exports');
    const screenshotDir = path.join(batchDir, 'screenshots');
    const receiptPath = path.join(batchDir, 'receipt.png');

    try {
      // Export processed images in user-specified order
      this.appendLog(batchId, `正在导出 ${selectedImages.length} 张发布成图（3:4/贴字/哈希微调）…`);
      const exportPaths: string[] = [];
      const updatedExportMap = new Map<string, string>();

      for (let i = 0; i < selectedImages.length; i += 1) {
        const img = selectedImages[i]!;
        const sourceAbs = this.toAbsoluteDataPath(img.relativePath);
        const outAbs = path.join(exportDir, `export-${String(i + 1).padStart(2, '0')}.jpg`);
        const isCover = i === 0;
        const caption =
          isCover && input.review.imageOptions.coverCaptionEnabled
            ? input.review.imageOptions.coverCaptionText
            : undefined;

        await preparePublishImage({
          sourcePath: sourceAbs,
          outputPath: outAbs,
          cropToThreeFour: input.review.imageOptions.cropToThreeFour,
          coverCaption: caption,
          hashTweak: input.review.imageOptions.hashTweak,
        });
        exportPaths.push(outAbs);
        updatedExportMap.set(img.id, this.toRelativeDataPath(outAbs));
      }

      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        images: b.images.map((img) => ({
          ...img,
          exportedRelativePath: updatedExportMap.get(img.id) ?? img.exportedRelativePath,
        })),
      }));

      const pubRes = await this.publisher.publish({
        imagePaths: exportPaths,
        title: input.review.title,
        body: input.review.body,
        tags: input.review.tags,
        publishMode: input.review.publishMode,
        scheduledFor: input.review.scheduledFor,
        receiptPath,
        screenshotDir,
        onLog: (msg) => this.appendLog(batchId, msg),
        onWaitingManualPublish: () => {
          this.updateAndBroadcast(batchId, (b) => ({
            ...b,
            status: 'WAITING_MANUAL_PUBLISH',
          }));
        },
      });

      if (pubRes.status === 'WAITING_HUMAN') {
        const checkpoint = {
          stage: pubRes.checkpointStage,
          reason: pubRes.reason,
          screenshotRelativePath: this.toRelativeDataPath(pubRes.screenshotPath),
          allowRescan: false,
          allowSkipScrape: false,
          createdAt: new Date().toISOString(),
        };
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'WAITING_HUMAN',
          checkpoint,
        }));
        this.wsHub.broadcast({ type: 'human:checkpoint', batchId, checkpoint });
        return { started: true };
      }

      if (pubRes.status === 'CANCELLED_BY_USER') {
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'READY_FOR_REVIEW',
          errorMessage: pubRes.reason,
        }));
        this.appendLog(batchId, pubRes.reason, 'warn');
        return { started: true };
      }

      if (pubRes.status === 'DRAFT_SAVED') {
        // Never run post-browse for drafts
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'DRAFT_SAVED',
          errorMessage: undefined,
        }));
        this.appendLog(batchId, '已保存至小红书创作者中心草稿箱（未计入发频、未触发发后逛一逛）。');
        return { started: true };
      }

      if (pubRes.status === 'SCHEDULED') {
        // Never run post-browse immediately for scheduled notes; schedule an online reminder instead
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'SCHEDULED',
          scheduledFor: pubRes.scheduledFor,
          receiptRelativePath: this.toRelativeDataPath(pubRes.receiptPath),
          errorMessage: undefined,
        }));
        this.scheduleOnlinePostBrowseReminder(batchId, pubRes.scheduledFor);
        this.appendLog(batchId, `小红书原生定时发布已设置：${pubRes.scheduledFor}，回执已保存。`);
        return { started: true };
      }

      // Real publish succeeded -> run post-publish safe browse task
      const publishedAt = new Date().toISOString();
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'POST_BROWSE',
        publishedAt,
        receiptRelativePath: this.toRelativeDataPath(pubRes.receiptPath),
        errorMessage: undefined,
      }));
      this.appendLog(batchId, '笔记发布成功！发布回执截图已归档。');

      if (input.review.postBrowseMode === 'assisted_readonly') {
        const latest = this.store.getBatch(batchId)!;
        const browseKeyword =
          latest.profile?.searchKeywords[0] || latest.referenceKeyword || '每日穿搭';
        try {
          const browseRes = await this.postBrowse.runReadOnlyBrowse({
            keyword: browseKeyword,
            maxPosts: 3,
            onLog: (msg) => this.appendLog(batchId, msg),
          });
          this.store.appendTagCorpus(browseRes.collectedQuestions, browseRes.collectedTags);
          this.updateAndBroadcast(batchId, (b) => ({
            ...b,
            status: 'PUBLISHED',
            postBrowseSummary: {
              mode: 'assisted_readonly',
              visitedCount: browseRes.visitedCount,
              collectedQuestions: browseRes.collectedQuestions,
              completedAt: new Date().toISOString(),
            },
          }));
        } catch (browseErr) {
          const msg = browseErr instanceof Error ? browseErr.message : String(browseErr);
          this.appendLog(batchId, `发后辅助浏览跳过（不影响已发布笔记）：${msg}`, 'warn');
          this.updateAndBroadcast(batchId, (b) => ({ ...b, status: 'PUBLISHED' }));
        }
      } else {
        const reminderMsg =
          '笔记已发布！建议现在用手机或浏览器自然逛 3~5 分钟同赛道穿搭笔记，保持账号真实垂直活跃。';
        this.wsHub.broadcast({ type: 'reminder:post_browse', batchId, message: reminderMsg });
        this.updateAndBroadcast(batchId, (b) => ({
          ...b,
          status: 'PUBLISHED',
          postBrowseSummary: {
            mode: 'manual_reminder',
            visitedCount: 0,
            collectedQuestions: [],
            completedAt: new Date().toISOString(),
          },
        }));
      }

      return { started: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateAndBroadcast(batchId, (b) => ({
        ...b,
        status: 'FAILED',
        lastFailedStage: 'PUBLISHING',
        errorMessage: msg,
      }));
      this.appendLog(batchId, `发布阶段异常：${msg}`, 'error');
      return { started: true };
    }
  }

  dispose(): void {
    for (const timer of this.reminderTimers.values()) {
      clearTimeout(timer);
    }
    this.reminderTimers.clear();
  }
}
