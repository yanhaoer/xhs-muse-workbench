export type BatchStatus =
  | 'DRAFT'
  | 'ANALYZING'
  | 'GENERATING'
  | 'WAITING_HUMAN'
  | 'READY_FOR_REVIEW'
  | 'PUBLISHING'
  | 'WAITING_MANUAL_PUBLISH'
  | 'POST_BROWSE'
  | 'PUBLISHED'
  | 'DRAFT_SAVED'
  | 'SCHEDULED'
  | 'FAILED';

export type PublishMode =
  | 'pause_on_publish'
  | 'save_draft'
  | 'auto_immediate'
  | 'auto_scheduled';

export type PostBrowseMode = 'manual_reminder' | 'assisted_readonly';

export type CleanupPolicy = 'archive' | 'delete' | 'keep';

export type ImageCategory = 'mirror_selfie' | 'flatlay' | 'other';

export type CopyAngle = 'pain_point' | 'ootd_vibe' | 'scene_outfit';

export type GoldenHourWindow = 'morning' | 'noon' | 'evening';

export interface OutfitProfile {
  category: string;
  colors: string[];
  fabric: string;
  fit: string;
  styleTags: string[];
  painPoints: string[];
  searchKeywords: string[];
}

export interface ImageAsset {
  id: string;
  round: number;
  filename: string;
  relativePath: string;
  sourceUrl?: string;
  category: ImageCategory;
  selected: boolean;
  order: number;
  width?: number;
  height?: number;
  isThreeToFour?: boolean;
  exportedRelativePath?: string;
}

export interface VideoAsset {
  id: string;
  round: number;
  filename: string;
  relativePath: string;
  sourceUrl?: string;
}

export interface CopyVariant {
  id: string;
  angle: CopyAngle;
  angleLabel: string;
  title: string;
  body: string;
  tags: string[];
  referenceTags: string[];
  commentHook: string;
}

export interface BannedWordRule {
  word: string;
  category: 'extreme' | 'redirect' | 'medical' | 'custom';
  suggestion: string;
}

export interface BannedWordMatch {
  word: string;
  category: BannedWordRule['category'];
  suggestion: string;
  index: number;
}

export interface SearchCardItem {
  title: string;
  likes: number;
  url: string;
}

export interface SearchDetailItem {
  title: string;
  likes: number;
  url: string;
  bodySnippet: string;
  tags: string[];
  comments: string[];
}

export interface SearchCacheEntry {
  keyword: string;
  fetchedAt: string;
  cards: SearchCardItem[];
  details: SearchDetailItem[];
}

export interface TagCorpus {
  questions: string[];
  tags: string[];
  updatedAt: string;
}

export type HumanCheckpointStage =
  | 'MUSE_GENERATION'
  | 'MUSE_SUPPLEMENT'
  | 'XHS_SCRAPE'
  | 'XHS_PUBLISH_LOGIN'
  | 'XHS_PUBLISH_CONFIRM';

export type CheckpointAction =
  | 'continue'
  | 'rescan'
  | 'skip_scrape'
  | 'confirm_published'
  | 'return_to_review';

export interface HumanCheckpoint {
  stage: HumanCheckpointStage;
  reason: string;
  screenshotRelativePath?: string;
  allowRescan?: boolean;
  allowSkipScrape?: boolean;
  createdAt: string;
}

export interface BatchLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface ImageProcessingOptions {
  cropToThreeFour: boolean;
  coverCaptionEnabled: boolean;
  coverCaptionText: string;
  hashTweak: boolean;
}

export interface ReviewDraft {
  selectedVariantId: string;
  title: string;
  body: string;
  tags: string[];
  commentHook: string;
  publishMode: PublishMode;
  postBrowseMode: PostBrowseMode;
  scheduledFor?: string;
  imageOptions: ImageProcessingOptions;
}

export interface Batch {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: BatchStatus;
  sourceImages: string[];
  userNote: string;
  manualKeywords: string[];
  profile: OutfitProfile | null;
  museRounds: number;
  images: ImageAsset[];
  videos: VideoAsset[];
  referenceFromCache?: boolean;
  referenceKeyword?: string;
  copyVariants: CopyVariant[];
  review: ReviewDraft;
  checkpoint: HumanCheckpoint | null;
  receiptRelativePath?: string;
  publishedAt?: string;
  scheduledFor?: string;
  postBrowseSummary?: {
    mode: PostBrowseMode;
    visitedCount: number;
    collectedQuestions: string[];
    completedAt: string;
  };
  lastFailedStage?: BatchStatus;
  errorMessage?: string;
  logs: BatchLog[];
}

export interface AppSettings {
  museArtifactUrl: string;
  antigravityModel: string;
  cleanupPolicy: CleanupPolicy;
  defaultPublishMode: PublishMode;
  defaultPostBrowseMode: PostBrowseMode;
  coverCaptionEnabledByDefault: boolean;
}

export interface FrequencyCheckResult {
  shouldWarn: boolean;
  withinTwoHours: boolean;
  minutesSinceLastPublish: number | null;
  todayCount: number;
  dailyLimitReached: boolean;
  message?: string;
}

export interface SelectorConfig {
  muse: {
    loginIndicators: string[];
    fileInput: string;
    submitButton: string;
    runningIndicators: string[];
    generatedImages: string;
    generatedVideos: string;
  };
  xhsSearch: {
    loginIndicators: string[];
    captchaIndicators: string[];
    noteCards: string;
    cardTitle: string;
    cardLikes: string;
    cardLink: string;
    detailBody: string;
    detailTags: string;
    detailComments: string;
  };
  xhsCreator: {
    loginIndicators: string[];
    imageTab: string;
    fileInput: string;
    titleInput: string;
    bodyEditor: string;
    topicSuggestion: string;
    saveDraftButton: string;
    publishButton: string;
    scheduleToggle: string;
    scheduleInput: string;
    publishSuccessIndicators: string[];
  };
}

export interface SystemStatus {
  antigravity: {
    connected: boolean;
    mode: 'antigravity' | 'gemini_api' | 'fallback';
    detail: string;
  };
  browser: {
    running: boolean;
    profileDir: string;
  };
  frequency: FrequencyCheckResult;
}

export type WsEvent =
  | { type: 'batch:updated'; batch: Batch }
  | { type: 'batch:log'; batchId: string; log: BatchLog }
  | { type: 'human:checkpoint'; batchId: string; checkpoint: HumanCheckpoint }
  | { type: 'reminder:post_browse'; batchId: string; message: string };
