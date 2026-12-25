import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  BannedWordRule,
  Batch,
  BatchStatus,
  FrequencyCheckResult,
  SearchCacheEntry,
  TagCorpus,
} from '../../../shared/types.js';
import { DEFAULT_MUSE_ARTIFACT_URL, SERVER_CONFIG_DIR } from '../config.js';

const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const DAILY_SAFE_LIMIT = 3;

const INTERRUPTIBLE_STATES: ReadonlySet<BatchStatus> = new Set([
  'ANALYZING',
  'GENERATING',
  'PUBLISHING',
  'POST_BROWSE',
]);

export const DEFAULT_SETTINGS: AppSettings = {
  museArtifactUrl: DEFAULT_MUSE_ARTIFACT_URL,
  antigravityModel: 'flash',
  cleanupPolicy: 'archive',
  defaultPublishMode: 'pause_on_publish',
  defaultPostBrowseMode: 'manual_reminder',
  coverCaptionEnabledByDefault: false,
};

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function safeReadJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hashKeyword(keyword: string): string {
  return crypto.createHash('sha256').update(keyword.trim().toLowerCase()).digest('hex').slice(0, 16);
}

export class BatchStore {
  readonly dataDir: string;
  readonly batchesDir: string;
  readonly searchCacheDir: string;
  private readonly settingsPath: string;
  private readonly bannedWordsPath: string;
  private readonly tagCorpusPath: string;
  private readonly batchesIndexPath: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.batchesDir = path.join(dataDir, 'batches');
    this.searchCacheDir = path.join(dataDir, 'search-cache');
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.bannedWordsPath = path.join(dataDir, 'banned-words.json');
    this.tagCorpusPath = path.join(dataDir, 'tag-corpus.json');
    this.batchesIndexPath = path.join(dataDir, 'batches-index.json');
    fs.mkdirSync(this.batchesDir, { recursive: true });
    fs.mkdirSync(this.searchCacheDir, { recursive: true });
  }

  getBatchDir(batchId: string): string {
    const dir = path.join(this.batchesDir, batchId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getSettings(): AppSettings {
    const saved = safeReadJson<Partial<AppSettings>>(this.settingsPath, {});
    return { ...DEFAULT_SETTINGS, ...saved };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.getSettings(), ...patch };
    atomicWriteJson(this.settingsPath, next);
    return next;
  }

  getBannedWords(): BannedWordRule[] {
    if (fs.existsSync(this.bannedWordsPath)) {
      return safeReadJson<BannedWordRule[]>(this.bannedWordsPath, []);
    }
    const defaultPath = path.join(SERVER_CONFIG_DIR, 'banned-words.default.json');
    return safeReadJson<BannedWordRule[]>(defaultPath, []);
  }

  saveBannedWords(rules: BannedWordRule[]): BannedWordRule[] {
    const sanitized = rules
      .map((r) => ({
        word: r.word.trim(),
        category: r.category || 'custom',
        suggestion: r.suggestion.trim(),
      }))
      .filter((r) => r.word.length > 0);
    atomicWriteJson(this.bannedWordsPath, sanitized);
    return sanitized;
  }

  private readAllBatchesMap(): Record<string, Batch> {
    return safeReadJson<Record<string, Batch>>(this.batchesIndexPath, {});
  }

  private saveAllBatchesMap(map: Record<string, Batch>): void {
    atomicWriteJson(this.batchesIndexPath, map);
  }

  createBatch(input: {
    id?: string;
    sourceImages: string[];
    userNote?: string;
    manualKeywords?: string[];
  }): Batch {
    const settings = this.getSettings();
    const now = new Date().toISOString();
    const id = input.id || `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const batch: Batch = {
      id,
      createdAt: now,
      updatedAt: now,
      status: 'DRAFT',
      sourceImages: [...input.sourceImages],
      userNote: (input.userNote || '').trim(),
      manualKeywords: (input.manualKeywords || []).map((k) => k.trim()).filter(Boolean),
      profile: null,
      museRounds: 0,
      images: [],
      videos: [],
      copyVariants: [],
      review: {
        selectedVariantId: '',
        title: '',
        body: '',
        tags: [],
        commentHook: '',
        publishMode: settings.defaultPublishMode,
        postBrowseMode: settings.defaultPostBrowseMode,
        imageOptions: {
          cropToThreeFour: true,
          coverCaptionEnabled: settings.coverCaptionEnabledByDefault,
          coverCaptionText: '',
          hashTweak: true,
        },
      },
      checkpoint: null,
      logs: [],
    };
    const map = this.readAllBatchesMap();
    map[id] = batch;
    this.saveAllBatchesMap(map);
    this.getBatchDir(id);
    return batch;
  }

  getBatch(id: string): Batch | null {
    const map = this.readAllBatchesMap();
    return map[id] ?? null;
  }

  listBatches(): Batch[] {
    const map = this.readAllBatchesMap();
    return Object.values(map).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  updateBatch(id: string, updater: (b: Batch) => Batch): Batch {
    const map = this.readAllBatchesMap();
    const existing = map[id];
    if (!existing) {
      throw new Error(`Batch not found: ${id}`);
    }
    const updated: Batch = {
      ...updater(existing),
      id: existing.id,
      updatedAt: new Date().toISOString(),
    };
    map[id] = updated;
    this.saveAllBatchesMap(map);
    return updated;
  }

  recoverInterruptedBatches(): string[] {
    const map = this.readAllBatchesMap();
    const recovered: string[] = [];
    const now = new Date().toISOString();

    for (const [id, batch] of Object.entries(map)) {
      if (batch.status === 'WAITING_MANUAL_PUBLISH') {
        map[id] = {
          ...batch,
          status: 'READY_FOR_REVIEW',
          errorMessage: '服务重启导致手动发布监听中断，已退回待审核状态（如你已在小红书点发布，请勿重复发布）。',
          updatedAt: now,
          logs: [
            ...batch.logs,
            {
              timestamp: now,
              level: 'warn',
              message: '服务重启时任务停留在等待手动发布，已安全恢复至 READY_FOR_REVIEW。',
            },
          ],
        };
        recovered.push(id);
      } else if (INTERRUPTIBLE_STATES.has(batch.status)) {
        const failedStage = batch.status;
        map[id] = {
          ...batch,
          status: 'FAILED',
          lastFailedStage: failedStage,
          errorMessage: `服务重启导致阶段 ${failedStage} 中断，可点击“从失败处重试”继续。`,
          updatedAt: now,
          logs: [
            ...batch.logs,
            {
              timestamp: now,
              level: 'warn',
              message: `检测到服务重启时任务停留在 ${failedStage}，已自动标记为可重试的 FAILED 状态。`,
            },
          ],
        };
        recovered.push(id);
      }
    }

    if (recovered.length > 0) {
      this.saveAllBatchesMap(map);
    }
    return recovered;
  }

  getSearchCache(keyword: string, nowMs = Date.now()): SearchCacheEntry | null {
    const cacheFile = path.join(this.searchCacheDir, `${hashKeyword(keyword)}.json`);
    const entry = safeReadJson<SearchCacheEntry | null>(cacheFile, null);
    if (!entry) return null;
    const fetchedMs = Date.parse(entry.fetchedAt);
    if (Number.isNaN(fetchedMs) || nowMs - fetchedMs > SEARCH_CACHE_TTL_MS) {
      return null;
    }
    return entry;
  }

  setSearchCache(entry: SearchCacheEntry): void {
    const cacheFile = path.join(this.searchCacheDir, `${hashKeyword(entry.keyword)}.json`);
    atomicWriteJson(cacheFile, entry);
  }

  getTagCorpus(): TagCorpus {
    return safeReadJson<TagCorpus>(this.tagCorpusPath, {
      questions: [],
      tags: [],
      updatedAt: new Date(0).toISOString(),
    });
  }

  appendTagCorpus(questions: string[], tags: string[]): TagCorpus {
    const current = this.getTagCorpus();
    const nextQuestions = Array.from(
      new Set([...questions.map((q) => q.trim()).filter(Boolean), ...current.questions]),
    ).slice(0, 200);
    const nextTags = Array.from(
      new Set([...tags.map((t) => t.replace(/^#/, '').trim()).filter(Boolean), ...current.tags]),
    ).slice(0, 200);
    const next: TagCorpus = {
      questions: nextQuestions,
      tags: nextTags,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(this.tagCorpusPath, next);
    return next;
  }

  checkPublishFrequency(now = new Date()): FrequencyCheckResult {
    const todayKey = localDateKey(now);
    const nowMs = now.getTime();
    const counted = this.listBatches().filter(
      (b) => b.status === 'PUBLISHED' || b.status === 'SCHEDULED',
    );

    let todayCount = 0;
    let latestPastMs: number | null = null;

    for (const batch of counted) {
      const ts = batch.publishedAt || batch.scheduledFor || batch.updatedAt;
      const d = new Date(ts);
      const ms = d.getTime();
      if (Number.isNaN(ms)) continue;
      if (localDateKey(d) === todayKey) {
        todayCount += 1;
      }
      if (ms <= nowMs && (latestPastMs === null || ms > latestPastMs)) {
        latestPastMs = ms;
      }
    }

    const minutesSinceLastPublish =
      latestPastMs !== null ? Math.floor((nowMs - latestPastMs) / 60_000) : null;
    const withinTwoHours = latestPastMs !== null && nowMs - latestPastMs < TWO_HOURS_MS;
    const dailyLimitReached = todayCount >= DAILY_SAFE_LIMIT;
    const shouldWarn = withinTwoHours || dailyLimitReached;

    const reasons: string[] = [];
    if (withinTwoHours && minutesSinceLastPublish !== null) {
      reasons.push(`距离上一篇发布仅 ${minutesSinceLastPublish} 分钟（建议间隔 ≥ 2 小时）`);
    }
    if (dailyLimitReached) {
      reasons.push(`今日已发布/排期 ${todayCount} 篇（单号建议每日 ≤ ${DAILY_SAFE_LIMIT} 篇）`);
    }

    return {
      shouldWarn,
      withinTwoHours,
      minutesSinceLastPublish,
      todayCount,
      dailyLimitReached,
      message: reasons.length > 0 ? reasons.join('；') : undefined,
    };
  }
}
