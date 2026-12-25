# 小红书服装自动出图与发布工作台（一期 MVP）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a single-account, local-only Xiaohongshu apparel workbench that uploads 1 outfit, analyzes it via the local Antigravity `ConversationService`, runs a configurable `muse.ai` artifact and low-frequency Xiaohongshu reference scraping in parallel, presents a single-screen image/copy review workbench, fills/publishes to Xiaohongshu Creator Center with 4 explicit publish modes, and optionally runs a read-only post-publish vertical browse task with full local archival.

**Architecture:** TypeScript monorepo (`shared/`, `server/`, `client/`). The Express + WebSocket backend binds strictly to `127.0.0.1`, persists batches/settings/cache/corpus atomically on disk under `data/`, delegates multimodal vision & copywriting to local Antigravity `ConversationService` (with optional Gemini API / manual keyword fallback), and drives `muse.ai` and Xiaohongshu via a singleton persistent Playwright Chromium profile (`data/browser-profile/`) with centralized `selectors.json` and human-in-the-loop pause/resume checkpoints.

**Tech Stack:** Node.js 22 (`.nvmrc` = `22`), TypeScript 5.8, Express 4, `ws`, `multer`, `sharp`, `playwright-core`, React 19, Vite 6, Tailwind CSS v4, `lucide-react`, Node built-in test runner (`node --import tsx --test`).

**Spec:** `docs/superpowers/specs/2026-12-25-xhs-muse-workbench-design.md`

---

## Global Constraints

- **Single account only (Phase 1)**: No multi-account switcher or concurrent multi-profile management.
- **Local-only binding**: Backend listens strictly on `127.0.0.1` (default port `3180`) and rejects non-loopback HTTP/WS clients.
- **Node version**: Node 20+ / 22+ (`.nvmrc` pinned to `22`).
- **External URLs**:
  - Muse Artifact default URL: `https://muse.ai/library/artifacts/<your-artifact-slug>` (editable in Settings).
  - Xiaohongshu Search: `https://www.xiaohongshu.com/search_result`.
  - Xiaohongshu Creator Center: `https://creator.xiaohongshu.com/publish/publish`.
- **AI Engine**: Primary = local Antigravity `ConversationService` (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, optional `ANTIGRAVITY_PROJECT_ID`), configurable model tier (`flash` default / `pro` / custom) and temp conversation cleanup policy (`archive` default / `delete` / `keep`); fallback = optional `GEMINI_API_KEY` or manual 2–3 keywords + local template generation.
- **Anti-Goals (hard red lines)**:
  - Zero scripted likes, saves/collects, comments, or follows during post-publish browse.
  - Never bypass CAPTCHAs, sliders, or login gates — always transition to `WAITING_HUMAN` with screenshot and resume trigger.
  - Default publish mode is `pause_on_publish` (never silent auto-publish by default).
- **Rate / Risk Limits**:
  - Xiaohongshu search cache TTL = 24 hours (cache hit = 0 browser requests); cache miss = top 10–12 result cards + top 3–4 detail pages with random 2–5s pause per detail page.
  - Publish frequency guard warns when `< 2 hours` since last real publish/schedule or `>= 3` real publishes/schedules on the same local calendar day.
  - Native scheduled publish enforces `>= 2 hours` lead time and adds random minute jitter within golden-hour windows (`07:30-08:30`, `12:00-13:00`, `18:30-21:30`).
- **Human Checkpoints**: Strict 2-touchpoint main flow when AI is connected (1. Upload outfit; 2. Single-screen review) — no intermediate profile-confirmation pause.

## Review Focus

1. **Multi-round Muse supplement preservation**: Re-running Muse ("再跑一次 Muse 补图") must append new assets with incremented `round` and unique filenames without overwriting prior round images or wiping user selections/order. (Pinned in Task 4 & Task 6 tests.)
2. **Antigravity JSON extraction resilience**: If the temporary Antigravity conversation prints markdown-fenced JSON in `transcript.jsonl` instead of writing the target JSON file, or produces malformed JSON, `AntigravityBrain` must parse fences from `transcript.jsonl` and fall back cleanly instead of hanging or crashing. (Pinned in Task 3 tests.)
3. **`pause_on_publish` tab closed prematurely & `auto_scheduled` lead-time violation**: Closing the Creator Center page before clicking Publish must return the batch cleanly to `READY_FOR_REVIEW` (never hang or mark `PUBLISHED`); scheduling `< 2h` ahead must be rejected with an actionable error. (Pinned in Task 5 & Task 6 tests.)
4. **Strict read-only enforcement & gating of `POST_BROWSE`**: `xhsPostBrowse` must refuse any non-readonly action selector, and `pipelineOrchestrator` must never trigger `POST_BROWSE` after `save_draft` or `auto_scheduled` submission. (Pinned in Task 5 & Task 6 tests.)
5. **Crash/restart recovery & atomic JSON persistence**: On server startup, any batch left in an in-flight state (`ANALYZING`, `GENERATING`, `PUBLISHING`, `POST_BROWSE`) must be reconciled to `FAILED` (resumable) rather than stuck forever; `batchStore` writes must use temp-file + atomic rename. (Pinned in Task 1 & Task 6 tests.)

---

## File Structure Map

```text
xhs-muse-workbench/
├── .nvmrc                              # "22"
├── .env.example                        # PORT, HOST, ANTIGRAVITY_*, optional GEMINI_API_KEY
├── .gitignore                          # node_modules, dist, .env, data/
├── package.json                        # Root scripts: install:all, dev, build, start, test, typecheck
├── README.md                           # Setup & daily usage guide
├── docs/superpowers/                   # Copied spec + plan
├── shared/
│   └── types.ts                        # Shared domain types, status enums, API & WS contracts
├── server/
│   ├── package.json
│   ├── tsconfig.json
│   ├── config/
│   │   ├── selectors.default.json      # Centralized DOM selectors for muse.ai & Xiaohongshu
│   │   └── banned-words.default.json   # Default XHS banned/extreme/redirect words + replacements
│   ├── src/
│   │   ├── config.ts                   # Env loader, path constants, loopback check
│   │   ├── storage/batchStore.ts       # Atomic JSON store (settings, batches, 24h search cache, tag corpus, frequency guard)
│   │   ├── services/bannedWordChecker.ts # Banned word scanner + SEO tag balance validator
│   │   ├── services/imageProcessor.ts  # sharp: 3:4 aspect check/crop, optional cover caption, lossless hash tweak
│   │   ├── services/antigravityBrain.ts # ConversationService RPC + JSON/transcript parser + cleanup + fallback
│   │   ├── services/browserManager.ts  # Persistent Playwright profile manager + selector config loader
│   │   ├── adapters/imageGenerator.ts  # ImageGeneratorAdapter interface + MuseArtifactAdapter
│   │   ├── adapters/xhsScraper.ts      # 24h cached low-freq XHS search + 3-4 detail page scraper
│   │   ├── adapters/xhsPublisher.ts    # Creator Center filler + 4 publish modes + #tag dropdown binding
│   │   ├── adapters/xhsPostBrowse.ts   # Read-only 2-3 post vertical browse + comment keyword collector
│   │   ├── services/pipelineOrchestrator.ts # Batch state machine, parallel Muse+copy, human checkpoints, recovery
│   │   ├── wsHub.ts                    # Loopback-guarded WebSocket broadcaster
│   │   └── index.ts                    # Express REST API, multer upload, static assets
│   └── tests/
│       ├── batchStore.test.ts
│       ├── bannedWordAndImage.test.ts
│       ├── antigravityBrain.test.ts
│       ├── museAdapter.test.ts
│       ├── xhsAdapters.test.ts
│       └── orchestratorAndApi.test.ts
└── client/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── index.html
    └── src/
        ├── main.tsx
        ├── index.css
        ├── App.tsx                     # Top status bar + nav (新建与审核 / 历史归档 / 设置)
        ├── services/api.ts             # Typed REST client
        ├── hooks/useWorkbenchWs.ts     # Auto-reconnecting WS hook
        └── components/
            ├── UploadPanel.tsx         # 1-4 image drag-drop upload, note, offline keyword input
            ├── ProgressBanner.tsx      # Pipeline stepper, live logs, WAITING_HUMAN modal + screenshot
            ├── ReviewWorkbench.tsx     # Split review screen (Left: images/sort/3:4/caption; Right: 3-tab copy/tags/publish)
            ├── HistoryArchive.tsx      # Past batches, receipt & archived video viewer, copy reuse
            └── SettingsModal.tsx       # Muse URL, Antigravity model/cleanup, defaults, banned words editor
```

---

### Task 1: Project Scaffolding, Shared Types, Config & Atomic Batch Store

**Files:**
- Create: `package.json`, `.nvmrc`, `.env.example`, `.gitignore`, `README.md`
- Create: `shared/types.ts`
- Create: `server/package.json`, `server/tsconfig.json`, `server/config/banned-words.default.json`, `server/config/selectors.default.json`
- Create: `server/src/config.ts`, `server/src/storage/batchStore.ts`
- Test: `server/tests/batchStore.test.ts`

**Interfaces:**
- Consumes: none (foundational task)
- Produces:
  - `shared/types.ts`: `BatchStatus`, `PublishMode`, `PostBrowseMode`, `CleanupPolicy`, `ImageCategory`, `OutfitProfile`, `ImageAsset`, `CopyVariant`, `HumanCheckpoint`, `BatchLog`, `Batch`, `AppSettings`, `BannedWordRule`, `SearchCacheEntry`, `TagCorpus`, `FrequencyCheckResult`, `WsEvent`
  - `server/src/config.ts`: `config`, `isLoopbackAddress(ip: string | undefined): boolean`
  - `server/src/storage/batchStore.ts`: `class BatchStore` with `constructor(dataDir: string)`, `getSettings(): AppSettings`, `updateSettings(patch: Partial<AppSettings>): AppSettings`, `getBannedWords(): BannedWordRule[]`, `saveBannedWords(rules: BannedWordRule[]): BannedWordRule[]`, `createBatch(input: { sourceImages: string[]; userNote?: string; manualKeywords?: string[] }): Batch`, `getBatch(id: string): Batch | null`, `listBatches(): Batch[]`, `updateBatch(id: string, updater: (b: Batch) => Batch): Batch`, `recoverInterruptedBatches(): string[]`, `getSearchCache(keyword: string, nowMs?: number): SearchCacheEntry | null`, `setSearchCache(entry: SearchCacheEntry): void`, `appendTagCorpus(questions: string[], tags: string[]): TagCorpus`, `getTagCorpus(): TagCorpus`, `checkPublishFrequency(now?: Date): FrequencyCheckResult`

- [ ] **Step 1: Initialize repo & install server dependencies under Node 22**

Create `xhs-muse-workbench` (`git init`), copy design spec & plan into `docs/superpowers/`, create `.nvmrc` (`22`), `.gitignore`, `.env.example`, root `package.json`, `server/package.json` (`express`, `cors`, `dotenv`, `multer`, `sharp`, `ws`, `playwright-core`, devDeps `tsx`, `typescript`, `@types/*`), `server/tsconfig.json`, and default config JSON files (`server/config/banned-words.default.json`, `server/config/selectors.default.json`). Run `npm --prefix server install` with Node 22.

- [ ] **Step 2: Define shared domain contracts in `shared/types.ts` and env loader in `server/src/config.ts`**

Exact status enum: `'DRAFT' | 'ANALYZING' | 'GENERATING' | 'WAITING_HUMAN' | 'READY_FOR_REVIEW' | 'PUBLISHING' | 'WAITING_MANUAL_PUBLISH' | 'POST_BROWSE' | 'PUBLISHED' | 'DRAFT_SAVED' | 'SCHEDULED' | 'FAILED'`.
Exact publish modes: `'pause_on_publish' | 'save_draft' | 'auto_immediate' | 'auto_scheduled'`.
Exact defaults in `AppSettings`: `museArtifactUrl: 'https://muse.ai/library/artifacts/<your-artifact-slug>'`, `antigravityModel: 'flash'`, `cleanupPolicy: 'archive'`, `defaultPublishMode: 'pause_on_publish'`, `defaultPostBrowseMode: 'manual_reminder'`, `coverCaptionEnabledByDefault: false`.

- [ ] **Step 3: Write failing tests in `server/tests/batchStore.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BatchStore } from '../src/storage/batchStore.js';

test('BatchStore persists batches atomically and recovers interrupted batches on startup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-store-'));
  const store = new BatchStore(dir);
  const b1 = store.createBatch({ sourceImages: ['a.jpg'], userNote: '早秋开衫' });
  store.updateBatch(b1.id, (b) => ({ ...b, status: 'GENERATING' }));

  const reloaded = new BatchStore(dir);
  const recovered = reloaded.recoverInterruptedBatches();
  assert.deepEqual(recovered, [b1.id]);
  const after = reloaded.getBatch(b1.id);
  assert.equal(after?.status, 'FAILED');
  assert.match(after?.errorMessage ?? '', /重启|中断/);
});

test('BatchStore enforces 24h search cache TTL and 2h / 3-per-day frequency guard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-store-'));
  const store = new BatchStore(dir);
  const t0 = Date.parse('2026-12-25T10:00:00+08:00');
  store.setSearchCache({ keyword: '早秋针织开衫', fetchedAt: new Date(t0).toISOString(), cards: [], details: [] });
  assert.ok(store.getSearchCache('早秋针织开衫', t0 + 23 * 3600_000));
  assert.equal(store.getSearchCache('早秋针织开衫', t0 + 25 * 3600_000), null);

  const b1 = store.createBatch({ sourceImages: ['a.jpg'] });
  store.updateBatch(b1.id, (b) => ({ ...b, status: 'PUBLISHED', publishedAt: new Date(t0).toISOString() }));
  const warn2h = store.checkPublishFrequency(new Date(t0 + 60 * 60_000));
  assert.equal(warn2h.shouldWarn, true);
  assert.equal(warn2h.withinTwoHours, true);

  // DRAFT_SAVED must NOT count toward frequency guard
  const bDraft = store.createBatch({ sourceImages: ['b.jpg'] });
  store.updateBatch(bDraft.id, (b) => ({ ...b, status: 'DRAFT_SAVED', updatedAt: new Date(t0 + 30 * 60_000).toISOString() }));
  const okAfter3h = store.checkPublishFrequency(new Date(t0 + 3 * 3600_000));
  assert.equal(okAfter3h.shouldWarn, false);
  assert.equal(okAfter3h.todayCount, 1);
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/batchStore.test.ts`
Expected: FAIL with module not found `batchStore.js`.

- [ ] **Step 5: Implement `BatchStore` in `server/src/storage/batchStore.ts`**

Use atomic write helper (`writeFileSync` to `${filePath}.${pid}.${Date.now()}.tmp` then `renameSync`). Implement `recoverInterruptedBatches()` converting any batch in `ANALYZING | GENERATING | PUBLISHING | POST_BROWSE` to `FAILED` with `lastFailedStage` preserved for resume. Count only `PUBLISHED` and `SCHEDULED` batches (using `publishedAt || scheduledFor`) in `checkPublishFrequency`.

- [ ] **Step 6: Run tests and verify pass, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/batchStore.test.ts`
Expected: PASS (2/2 tests). Commit `feat: scaffold xhs-muse-workbench and add atomic BatchStore`.

---

### Task 2: Banned-Word / SEO Checker & `sharp` Image Processor

**Files:**
- Create: `server/src/services/bannedWordChecker.ts`
- Create: `server/src/services/imageProcessor.ts`
- Test: `server/tests/bannedWordAndImage.test.ts`

**Interfaces:**
- Consumes: `BannedWordRule`, `BannedWordMatch` from `shared/types.ts`
- Produces:
  - `server/src/services/bannedWordChecker.ts`: `scanBannedWords(text: string, rules: BannedWordRule[]): BannedWordMatch[]`, `replaceBannedWords(text: string, rules: BannedWordRule[]): string`, `checkTitleLength(title: string): { length: number; ok: boolean }` (max 20 chars)
  - `server/src/services/imageProcessor.ts`: `inspectImageAspect(filePath: string): Promise<{ width: number; height: number; ratio: number; isThreeToFour: boolean }>`, `preparePublishImage(input: { sourcePath: string; outputPath: string; cropToThreeFour: boolean; coverCaption?: string; hashTweak: boolean }): Promise<{ outputPath: string; width: number; height: number; sha256: string }>`

- [ ] **Step 1: Write failing tests in `server/tests/bannedWordAndImage.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { scanBannedWords, replaceBannedWords, checkTitleLength } from '../src/services/bannedWordChecker.js';
import { inspectImageAspect, preparePublishImage } from '../src/services/imageProcessor.js';

test('scanBannedWords detects extreme and redirect words and replaces them cleanly', () => {
  const rules = [
    { word: '最显瘦', category: 'extreme' as const, suggestion: '超显瘦' },
    { word: '加微信', category: 'redirect' as const, suggestion: '评论区交流' },
  ];
  const matches = scanBannedWords('全网最显瘦的开衫，喜欢加微信', rules);
  assert.equal(matches.length, 2);
  assert.equal(replaceBannedWords('全网最显瘦的开衫，喜欢加微信', rules), '全网超显瘦的开衫，喜欢评论区交流');
  assert.equal(checkTitleLength('早秋灰色针织开衫显瘦穿搭').ok, true);
  assert.equal(checkTitleLength('一二三四五六七八九十一二三四五六七八九十一').ok, false);
});

test('imageProcessor checks aspect, crops to 3:4 (1200x1600), overlays caption, and alters hash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-img-'));
  const src = path.join(dir, 'wide.jpg');
  const out = path.join(dir, 'out.jpg');
  await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 220, g: 200, b: 190 } } })
    .jpeg({ quality: 92 })
    .toFile(src);

  const info = await inspectImageAspect(src);
  assert.equal(info.isThreeToFour, false);

  const res = await preparePublishImage({
    sourcePath: src,
    outputPath: out,
    cropToThreeFour: true,
    coverCaption: '早秋韩系｜梨形显瘦',
    hashTweak: true,
  });
  assert.equal(res.width, 1200);
  assert.equal(res.height, 1600);
  const srcHash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
  assert.notEqual(res.sha256, srcHash);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/bannedWordAndImage.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `bannedWordChecker.ts` and `imageProcessor.ts`**

In `imageProcessor.ts`: treat aspect ratio within `0.73–0.77` (`3/4 = 0.75 ± 0.02`) as `isThreeToFour: true`. When `cropToThreeFour` is true, resize with `fit: 'cover'`, `position: 'attention'` to `1200x1600`. When `coverCaption` is non-empty, composite a crisp semi-transparent pill SVG banner in the bottom-left/top-left corner (XML-escaping caption text). When `hashTweak` is true, apply a subtle imperceptible modulation (`brightness: 1.002`) + randomized JPEG quality (`93` or `94`) and strip EXIF metadata.

- [ ] **Step 4: Run tests and verify pass, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/bannedWordAndImage.test.ts`
Expected: PASS. Commit `feat: add banned-word checker and sharp 3:4 image processor`.

---

### Task 3: Antigravity Brain Service (`ConversationService` + JSON/Transcript Parsing + Fallback)

**Files:**
- Create: `server/src/services/antigravityBrain.ts`
- Test: `server/tests/antigravityBrain.test.ts`

**Interfaces:**
- Consumes: `OutfitProfile`, `CopyVariant`, `ImageCategory`, `CleanupPolicy`, `SearchCacheEntry` from `shared/types.ts`; `config` from `server/src/config.ts`
- Produces:
  - `server/src/services/antigravityBrain.ts`: `class AntigravityBrain` with:
    - `checkConnection(): Promise<{ connected: boolean; mode: 'antigravity' | 'gemini_api' | 'fallback'; detail: string }>`
    - `analyzeOutfit(input: { batchId: string; imagePaths: string[]; userNote?: string; manualKeywords?: string[]; outputPath: string; model: string; cleanupPolicy: CleanupPolicy }): Promise<OutfitProfile>`
    - `classifyGeneratedImages(input: { batchId: string; imagePaths: string[]; outputPath: string; model: string; cleanupPolicy: CleanupPolicy }): Promise<Record<string, ImageCategory>>`
    - `generateCopyVariants(input: { batchId: string; profile: OutfitProfile; reference: SearchCacheEntry | null; corpusQuestions: string[]; outputPath: string; model: string; cleanupPolicy: CleanupPolicy }): Promise<CopyVariant[]>`
    - `extractJsonFromText<T>(raw: string): T | null` (exported helper for testing markdown-fenced JSON parsing)

- [ ] **Step 1: Write failing tests in `server/tests/antigravityBrain.test.ts`**

Cover:
1. Live RPC mock via injectable `fetchFn`: `analyzeOutfit` calls `CreateConversation`, polls `GetConversation` until `RUN_STATE_IDLE`, reads `outputPath` JSON if written, and calls `UpdateConversation({ archived: true })` when `cleanupPolicy === 'archive'` (or `DeleteConversation` when `'delete'`).
2. **Review Focus #2**: When the conversation does NOT write `outputPath`, `AntigravityBrain` falls back to reading `transcript.jsonl`, strips ```` ```json ... ``` ```` fences, and parses valid JSON; when JSON is malformed, it gracefully falls back to keyword-based profile / template 3-variant copy instead of throwing or hanging.
3. Offline fallback: When `ANTIGRAVITY_LS_ADDRESS` is unset, `generateCopyVariants` produces 3 distinct variants (`pain_point`, `ootd_vibe`, `scene_outfit`) using `manualKeywords` + reference tags + `commentHook` without network calls.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/antigravityBrain.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `AntigravityBrain` in `server/src/services/antigravityBrain.ts`**

Follow the exact Connect HTTP+JSON headers from `conversations` skill (`Connect-Protocol-Version: 1`, `x-antigravity-csrf-token`). Prompt explicitly instructs the temp Antigravity agent to inspect local images via `read_file` and write pure JSON to `outputPath`, plus output JSON in its final reply as secondary backup. Poll `GetConversation` every 2s (configurable in constructor for fast tests) up to timeout, then run `cleanupConversation(id, cleanupPolicy)`. Support optional `GEMINI_API_KEY` REST fallback if configured when Antigravity is disconnected, and deterministic Chinese Xiaohongshu template fallback when neither is available.

- [ ] **Step 4: Run tests and verify pass, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/antigravityBrain.test.ts`
Expected: PASS. Commit `feat: add AntigravityBrain with ConversationService RPC and resilient JSON fallback`.

---

### Task 4: Browser Manager & `MuseArtifactAdapter` (Pluggable `ImageGeneratorAdapter`)

**Files:**
- Create: `server/src/services/browserManager.ts`
- Create: `server/src/adapters/imageGenerator.ts`
- Test: `server/tests/museAdapter.test.ts`

**Interfaces:**
- Consumes: `ImageAsset`, `SelectorConfig` from `shared/types.ts`; `config` from `server/src/config.ts`
- Produces:
  - `server/src/services/browserManager.ts`: `class BrowserManager` with `ensureContext(headless?: boolean): Promise<BrowserContext>`, `openLoginPage(url: string): Promise<void>`, `getSelectors(): SelectorConfig`, `captureScreenshot(page: Page, outPath: string): Promise<string>`, `getStatus(): { running: boolean; profileDir: string }`, `close(): Promise<void>`
  - `server/src/adapters/imageGenerator.ts`:
    - `interface ImageGeneratorAdapter { readonly name: string; generate(req: ImageGenRequest): Promise<ImageGenResult>; rescanCurrentPage?(req: ImageGenRequest): Promise<ImageGenResult>; }`
    - `class MuseArtifactAdapter implements ImageGeneratorAdapter`

- [ ] **Step 1: Write failing tests in `server/tests/museAdapter.test.ts`**

Use a lightweight fake Playwright `Page` object implementing `goto`, `locator`, `waitForSelector`, `evaluate`, `screenshot`, `setInputFiles`:
1. Happy path: navigates to `https://muse.ai/library/artifacts/<your-artifact-slug>`, uploads outfit images once via file input, clicks submit, downloads generated static images (`flatlay` + `mirror_selfie` candidates) into `generatedDir` AND downloads any generated video URL into `videoDir`.
2. **Review Focus #1 (multi-round supplement)**: Running `generate()` with `round: 2` and `existingUrls` saves new files with `r2-01.jpg` naming and skips already-downloaded URLs without deleting or overwriting `r1-*` files.
3. Login / DOM change detection: When login selector matches or file input times out, adapter captures a diagnostic screenshot and returns `{ status: 'WAITING_HUMAN', reason, screenshotPath }` instead of throwing an opaque error; calling `rescanCurrentPage()` recovers assets from the currently open page.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/museAdapter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `BrowserManager` and `MuseArtifactAdapter`**

`BrowserManager` uses `chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1360, height: 900 }, args: ['--disable-blink-features=AutomationControlled'] })` so the user can always see/interact with login or CAPTCHA prompts and reuse real browser state. Load selectors from `data/selectors.json` (falling back to `server/config/selectors.default.json`). `MuseArtifactAdapter` downloads images via `page.request.get(url)` (inheriting browser cookies) and saves video files separately to `videoDir`.

- [ ] **Step 4: Run tests and verify pass, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/museAdapter.test.ts`
Expected: PASS. Commit `feat: add persistent BrowserManager and pluggable MuseArtifactAdapter`.

---

### Task 5: Xiaohongshu Adapters (`xhsScraper`, `xhsPublisher`, `xhsPostBrowse`)

**Files:**
- Create: `server/src/adapters/xhsScraper.ts`
- Create: `server/src/adapters/xhsPublisher.ts`
- Create: `server/src/adapters/xhsPostBrowse.ts`
- Test: `server/tests/xhsAdapters.test.ts`

**Interfaces:**
- Consumes: `BrowserManager`, `BatchStore`, `SearchCacheEntry`, `PublishMode`, `PostBrowseMode`, `CopyVariant`
- Produces:
  - `server/src/adapters/xhsScraper.ts`: `class XhsScraper` with `fetchReference(keyword: string, onLog: (msg: string) => void): Promise<{ status: 'OK'; data: SearchCacheEntry; fromCache: boolean } | { status: 'WAITING_HUMAN'; reason: string; screenshotPath: string }>`
  - `server/src/adapters/xhsPublisher.ts`: `validateScheduleTime(scheduledIso: string, now?: Date): { ok: boolean; error?: string }`, `computeGoldenHourSlot(window: 'morning' | 'noon' | 'evening', now?: Date): string`, `class XhsPublisher` with `publish(req: XhsPublishRequest): Promise<XhsPublishResult>`
  - `server/src/adapters/xhsPostBrowse.ts`: `class XhsPostBrowse` with `runReadOnlyBrowse(input: { keyword: string; maxPosts?: number; onLog: (msg: string) => void }): Promise<{ visitedCount: number; collectedQuestions: string[]; collectedTags: string[] }>`

- [ ] **Step 1: Write failing tests in `server/tests/xhsAdapters.test.ts`**

Cover:
1. `XhsScraper`: returns cached entry with 0 browser calls when 24h cache hits; on miss, reads up to 12 search cards and opens **at most 4** detail pages with injectable pause function; on CAPTCHA selector match, returns `WAITING_HUMAN` with screenshot.
2. **Review Focus #3 (`XhsPublisher`)**:
   - `validateScheduleTime` rejects `< 2 hours` ahead and accepts `>= 2 hours` ahead.
   - `computeGoldenHourSlot` produces a timestamp inside the requested golden window with non-zero random minute offset and `>= 2h` in the future.
   - `pause_on_publish`: fills images, title, body, types each `#tag` and clicks dropdown option, does NOT click Publish, waits for publish confirmation OR page close — when the fake page emits `'close'` before publish succeeds, returns `{ status: 'CANCELLED_BY_USER' }` (never `'PUBLISHED'`).
   - `save_draft`: clicks Save Draft button and returns `{ status: 'DRAFT_SAVED' }` without waiting for publish receipt.
3. **Review Focus #4 (`XhsPostBrowse`)**:
   - Visits between 2 and 3 posts (`maxPosts` clamped to `<= 3`), scrolls and reads comment text into `collectedQuestions`, and asserts **zero** calls to like/collect/comment/follow click actions.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/xhsAdapters.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `xhsScraper.ts`, `xhsPublisher.ts`, and `xhsPostBrowse.ts`**

In `xhsPublisher.ts`: implement real `#tag` dropdown entry by typing `#${cleanTag}`, waiting briefly for the topic suggestion list, and clicking the first suggestion (falling back to space/Enter if suggestion doesn't appear, logging the fallback). In `xhsPostBrowse.ts`: wrap page navigation with an explicit read-only guard (`READONLY_ALLOWED_ACTIONS`) that only permits `goto`, `mouse.wheel` / scroll, and read-only text extraction on post cards and comment lists.

- [ ] **Step 4: Run tests and verify pass, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/xhsAdapters.test.ts`
Expected: PASS. Commit `feat: add Xiaohongshu scraper, 4-mode publisher, and read-only post-browse adapters`.

---

### Task 6: Pipeline Orchestrator, WebSocket Hub & Express REST API

**Files:**
- Create: `server/src/wsHub.ts`
- Create: `server/src/services/pipelineOrchestrator.ts`
- Create: `server/src/index.ts`
- Test: `server/tests/orchestratorAndApi.test.ts`

**Interfaces:**
- Consumes: `BatchStore`, `AntigravityBrain`, `ImageGeneratorAdapter`, `XhsScraper`, `XhsPublisher`, `XhsPostBrowse`, `imageProcessor`, `bannedWordChecker`
- Produces:
  - `server/src/wsHub.ts`: `class WsHub` with `attach(server: http.Server): void`, `broadcast(event: WsEvent): void`
  - `server/src/services/pipelineOrchestrator.ts`: `class PipelineOrchestrator` with:
    - `startBatch(batchId: string): Promise<void>` (VLM analyze → parallel Muse generate + XHS scrape/copy → `READY_FOR_REVIEW`)
    - `supplementMuseImages(batchId: string): Promise<void>` (re-run Muse round N+1 and append assets)
    - `resumeHumanCheckpoint(batchId: string, action: 'continue' | 'rescan' | 'skip_scrape'): Promise<void>`
    - `retryBatch(batchId: string): Promise<void>`
    - `submitReviewAndPublish(batchId: string, review: ReviewSubmitInput): Promise<{ warning?: FrequencyCheckResult; started: boolean }>`
    - `defaultSortImages(assets: ImageAsset[]): ImageAsset[]` (default 4-image narrative: best mirror selfies first, flatlay 4th)
  - `server/src/index.ts`: `createApp(deps)` (exported for testing) + REST endpoints:
    - `GET /api/status` (Antigravity connection, browser status, frequency status)
    - `GET /api/settings`, `PUT /api/settings`
    - `GET /api/banned-words`, `PUT /api/banned-words`
    - `POST /api/browser/open-login` (`{ target: 'muse' | 'xhs' }`)
    - `GET /api/batches`, `GET /api/batches/:id`, `POST /api/batches` (multipart 1-4 images + `userNote` + `manualKeywords`)
    - `POST /api/batches/:id/supplement-muse`
    - `POST /api/batches/:id/checkpoint` (`{ action: 'continue' | 'rescan' | 'skip_scrape' }`)
    - `POST /api/batches/:id/retry`
    - `PUT /api/batches/:id/review` (save draft edits in review UI)
    - `POST /api/batches/:id/publish` (triggers publish; honors `ignoreFrequencyWarning`)
    - `GET /api/files/*` (serves batch images, exports, videos, receipts safely within `DATA_DIR`)

- [ ] **Step 1: Write failing tests in `server/tests/orchestratorAndApi.test.ts`**

Using mocked adapters + real `BatchStore` + ephemeral HTTP server on `127.0.0.1:0`:
1. End-to-end happy path: `POST /api/batches` (multipart upload) runs `ANALYZING` → parallel `GENERATING` (Muse + XHS scrape + 3 copy variants) → `READY_FOR_REVIEW`, auto-selecting 4 images with `mirror_selfie` as index 0 and `flatlay` as index 3 (no pause after `ANALYZING`).
2. **Review Focus #1**: `POST /api/batches/:id/supplement-muse` appends round-2 images while preserving round-1 selections.
3. **Review Focus #3 & #4**:
   - Submitting `publishMode: 'save_draft'` ends in `DRAFT_SAVED` and calls `postBrowse` **0 times**.
   - Submitting `publishMode: 'auto_scheduled'` with valid golden-hour time ends in `SCHEDULED` and calls `postBrowse` **0 times**.
   - Submitting `publishMode: 'pause_on_publish'` when publisher returns `CANCELLED_BY_USER` restores `READY_FOR_REVIEW` cleanly; when publisher returns `PUBLISHED` with `postBrowseMode: 'assisted_readonly'`, runs `postBrowse` once and ends in `PUBLISHED`.
4. **Review Focus #5**: Startup runs `recoverInterruptedBatches()`; `POST /api/batches/:id/retry` resumes from failed stage cleanly.
5. Security check: `isLoopbackAddress('192.168.1.50')` returns `false`, `isLoopbackAddress('127.0.0.1')` returns `true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/orchestratorAndApi.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `wsHub.ts`, `pipelineOrchestrator.ts`, and `index.ts`**

Ensure `createApp` enforces loopback-only middleware on both HTTP and WebSocket `verifyClient`, validates file path traversal on `/api/files/*`, and triggers an in-memory reminder timer for `SCHEDULED` batches if the server stays running until `scheduledFor` (emitting `reminder:post_browse` over WS).

- [ ] **Step 4: Run all server tests + typecheck, then commit**

Run: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm --prefix server run typecheck && PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import tsx --test server/tests/*.test.ts`
Expected: 0 TS errors, all server test suites PASS. Commit `feat: add PipelineOrchestrator, WebSocket hub, and Express REST API`.

---

### Task 7: React Workbench UI & End-to-End Smoke Verification

**Files:**
- Create: `client/package.json`, `client/tsconfig.json`, `client/vite.config.ts`, `client/index.html`
- Create: `client/src/main.tsx`, `client/src/index.css`, `client/src/services/api.ts`, `client/src/hooks/useWorkbenchWs.ts`
- Create: `client/src/components/UploadPanel.tsx`, `client/src/components/ProgressBanner.tsx`, `client/src/components/ReviewWorkbench.tsx`, `client/src/components/HistoryArchive.tsx`, `client/src/components/SettingsModal.tsx`, `client/src/App.tsx`

**Interfaces:**
- Consumes: REST API + WS events from Task 6; `shared/types.ts`
- Produces: Built static client at `client/dist/` served by `server/src/index.ts` at `http://127.0.0.1:3180`, plus `npm run dev` (Vite proxy on `127.0.0.1:5173`) and `npm run build` / `npm start`

- [ ] **Step 1: Scaffold Vite + React 19 + Tailwind CSS v4 client and install dependencies under Node 22**

Configure `vite.config.ts` with proxy `/api` and `/ws` to `http://127.0.0.1:3180`. Run `npm --prefix client install`.

- [ ] **Step 2: Implement typed API client (`api.ts`), WebSocket hook (`useWorkbenchWs.ts`), and `UploadPanel.tsx` + `ProgressBanner.tsx`**

`UploadPanel`: drag-and-drop 1–4 outfit images with thumbnail previews, optional 1-line note, conditional keyword input when Antigravity is disconnected, and quick buttons to open Muse / Xiaohongshu login in the persistent browser.
`ProgressBanner`: live stepper (`建档` → `Muse出图 & 找文案` → `待审核` → `发布` → `发后逛一逛`), live scrolling log feed, and `WAITING_HUMAN` alert panel displaying the failure/login screenshot + buttons (`已登录/已验证，继续` / `重新扫描页面` / `跳过采集直接生成文案`).

- [ ] **Step 3: Implement `ReviewWorkbench.tsx` (single-screen split review)**

- **Left panel**: candidate image grid showing round badge & category toggle (`对镜自拍` / `平铺图`), select 3–5 images, drag-and-drop (plus left/right buttons for keyboard accessibility) to reorder with clear `首图` badge on #1, lightbox zoom preview, `3:4` aspect status badge + one-click `裁切为 3:4` toggle, optional minimalist `首图贴字` input & toggle, `无损防重微调` toggle (default on), and `再跑一次 Muse 补图` button.
- **Right panel**: 3-tab copy selector (`方案A 显瘦干货` / `方案B OOTD氛围` / `方案C 场景穿搭`), editable title with `xx/20` counter, editable body with live banned-word highlight + `一键替换违禁词`, clickable `#话题标签` chip editor (highlighting tags from live reference posts), editable `评论钩子/作者自评` box with one-click copy, 4 publish mode radio cards (`pause_on_publish` default, `save_draft`, `auto_immediate`, `auto_scheduled` with golden-hour presets), post-browse mode selector (`manual_reminder` default / `assisted_readonly`), and frequency-warning confirmation dialog when triggered.

- [ ] **Step 4: Implement `HistoryArchive.tsx`, `SettingsModal.tsx`, and `App.tsx`**

`HistoryArchive`: reverse-chronological cards showing status badge, selected cover + images, archived video link (if Muse generated one), final copy/tags (with one-click copy), receipt screenshot preview, and retry button for failed batches.
`SettingsModal`: editable Muse Artifact URL, Antigravity model tier (`flash` / `pro` / custom), temp conversation cleanup policy, default publish & post-browse modes, editable banned words list, and browser login buttons.
`App`: clean top bar showing Antigravity model status pill, Browser profile status, and today's publish count (`今日已发 x/3`), switching smoothly between `工作台`、`历史归档`、`设置`, plus toast notification for `reminder:post_browse`.

- [ ] **Step 5: Build full project, run all tests, and run headless Playwright UI smoke check**

Run:
```bash
PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm run typecheck && \
PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && \
PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm run build
```
Then start the built server on `127.0.0.1:3180` against a temp data dir, verify `/api/status` returns 200, open `http://127.0.0.1:3180` via Playwright to assert zero console errors and that Upload, History, and Settings views render cleanly, then stop the temp server.

- [ ] **Step 6: Final commit**

Commit `feat: build React workbench UI and verify Phase 1 end-to-end build`.

---

## Self-Review Checklist (Verified)

- **Spec coverage**: Every section of the approved design doc (5.1–5.7, state machine 6.1, entities 6.2, Antigravity ConversationService primary + fallback, single-submit Muse Artifact + video archive + multi-round supplement, 24h cached 3–4 detail page XHS scraper, 4 publish modes, read-only post-browse, loopback-only) maps directly to Tasks 1–7.
- **Type consistency**: Status names (`WAITING_MANUAL_PUBLISH`, `DRAFT_SAVED`, `SCHEDULED`, `POST_BROWSE`, `WAITING_HUMAN`), publish modes (`pause_on_publish`, `save_draft`, `auto_immediate`, `auto_scheduled`), and adapter/service signatures match across all 7 tasks.
- **Review Focus coverage**: All 5 failure modes have explicit pinned tests in their owning tasks.
