import path from 'node:path';
import type { GoldenHourWindow, PublishMode } from '../../../shared/types.js';
import type { BrowserManager, MinimalPage } from '../services/browserManager.js';

const MIN_SCHEDULE_LEAD_MS = 2 * 60 * 60 * 1000;

export function validateScheduleTime(
  scheduledIso: string | undefined,
  now = new Date(),
): { ok: boolean; error?: string } {
  if (!scheduledIso) {
    return { ok: false, error: '请选择定时发布时间。' };
  }
  const targetMs = Date.parse(scheduledIso);
  if (Number.isNaN(targetMs)) {
    return { ok: false, error: '定时发布时间格式无效。' };
  }
  if (targetMs - now.getTime() < MIN_SCHEDULE_LEAD_MS) {
    return {
      ok: false,
      error: '小红书原生定时发布需至少提前 2 小时，请选择更晚的黄金时段。',
    };
  }
  return { ok: true };
}

export function computeGoldenHourSlot(window: GoldenHourWindow, now = new Date()): string {
  const ranges: Record<GoldenHourWindow, { startMin: number; endMin: number }> = {
    morning: { startMin: 7 * 60 + 30, endMin: 8 * 60 + 30 },
    noon: { startMin: 12 * 60, endMin: 13 * 60 },
    evening: { startMin: 18 * 60 + 30, endMin: 21 * 60 + 30 },
  };
  const { startMin, endMin } = ranges[window];
  // Avoid exact :00 or :30 ticks by adding jitter within window
  const span = Math.max(10, endMin - startMin - 4);
  let offset = Math.floor(Math.random() * span) + 2;
  let totalMin = startMin + offset;
  if (totalMin % 30 === 0) totalMin += 3;

  const candidate = new Date(now);
  candidate.setHours(Math.floor(totalMin / 60), totalMin % 60, 0, 0);
  if (candidate.getTime() - now.getTime() < MIN_SCHEDULE_LEAD_MS) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.toISOString();
}

export interface XhsCreatorDriver {
  openCreatorPublish(): Promise<void>;
  isLoginRequired(): Promise<boolean>;
  uploadImages(paths: string[]): Promise<void>;
  fillTitleAndBody(title: string, body: string): Promise<void>;
  attachTopicTag(tag: string): Promise<boolean>;
  clickSaveDraft(): Promise<void>;
  clickPublish(): Promise<void>;
  setNativeSchedule(scheduledIso: string): Promise<void>;
  waitForManualPublishOrClose(timeoutMs?: number): Promise<'published' | 'closed' | 'timeout'>;
  waitForPublishSuccess(timeoutMs?: number): Promise<boolean>;
  bringToFront(): Promise<void>;
  captureScreenshot(outPath: string): Promise<string>;
}

function formatXhsScheduleInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class PlaywrightXhsCreatorDriver implements XhsCreatorDriver {
  private page: MinimalPage | null = null;

  constructor(private readonly browser: BrowserManager) {}

  private async ensurePage(): Promise<MinimalPage> {
    this.page = await this.browser.getOrCreatePage('xhs_publish');
    return this.page;
  }

  async openCreatorPublish(): Promise<void> {
    const page = await this.ensurePage();
    await page.goto('https://creator.xiaohongshu.com/publish/publish');
    await page.waitForTimeout(2000);
    const sel = this.browser.getSelectors().xhsCreator;
    await page.clickFirst(sel.imageTab);
    await page.waitForTimeout(800);
  }

  async isLoginRequired(): Promise<boolean> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsCreator;
    if (page.url().includes('/login')) return true;
    return page.hasAnySelector(sel.loginIndicators);
  }

  async uploadImages(paths: string[]): Promise<void> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsCreator;
    const ok = await page.uploadFiles(sel.fileInput, paths);
    if (!ok) {
      throw new Error('未在小红书创作者中心找到图片上传控件');
    }
    await page.waitForTimeout(3000);
  }

  async fillTitleAndBody(title: string, body: string): Promise<void> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return;
    const sel = this.browser.getSelectors().xhsCreator;

    const titleEl = rawPage.locator(sel.titleInput).first();
    await titleEl.waitFor({ state: 'visible', timeout: 15_000 });
    await titleEl.fill(title);

    const bodyEl = rawPage.locator(sel.bodyEditor).first();
    await bodyEl.waitFor({ state: 'visible', timeout: 15_000 });
    await bodyEl.click();
    await bodyEl.fill(body);
    await rawPage.keyboard.press('End');
    await rawPage.keyboard.press('Enter');
  }

  async attachTopicTag(tag: string): Promise<boolean> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return false;
    const sel = this.browser.getSelectors().xhsCreator;
    const clean = tag.replace(/^#+/, '').trim();
    if (!clean) return false;

    await rawPage.keyboard.type(`#${clean}`, { delay: 45 });
    await rawPage.waitForTimeout(700);
    const suggestion = rawPage.locator(sel.topicSuggestion).first();
    const visible = await suggestion.isVisible().catch(() => false);
    if (visible) {
      await suggestion.click();
      await rawPage.waitForTimeout(300);
      return true;
    }
    await rawPage.keyboard.type(' ');
    return false;
  }

  async clickSaveDraft(): Promise<void> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsCreator;
    const ok = await page.clickFirst(sel.saveDraftButton);
    if (!ok) {
      throw new Error('未找到小红书创作者中心「存草稿 / 暂存离开」按钮');
    }
    await page.waitForTimeout(1500);
  }

  async clickPublish(): Promise<void> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsCreator;
    const ok = await page.clickFirst(sel.publishButton);
    if (!ok) {
      throw new Error('未找到小红书创作者中心「发布」按钮');
    }
  }

  async setNativeSchedule(scheduledIso: string): Promise<void> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return;
    const sel = this.browser.getSelectors().xhsCreator;

    const toggled = await page.clickFirst(sel.scheduleToggle);
    if (!toggled) {
      throw new Error('未找到小红书创作者中心「定时发布」开关，已中止提交以防误立即发布');
    }
    await page.waitForTimeout(500);
    const formatted = formatXhsScheduleInput(scheduledIso);
    const input = rawPage.locator(sel.scheduleInput).first();
    await input.waitFor({ state: 'visible', timeout: 10_000 });
    await input.click();
    await input.fill(formatted);
    await rawPage.keyboard.press('Enter');
    await page.waitForTimeout(500);
    const actualVal = await input.inputValue().catch(() => '');
    if (!actualVal.trim()) {
      throw new Error('定时发布时间未能写入输入框，请检查日期控件或在页面手动选择');
    }
  }

  async waitForPublishSuccess(timeoutMs = 30_000): Promise<boolean> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsCreator;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await page.hasAnySelector(sel.publishSuccessIndicators)) {
        return true;
      }
      if (page.url().includes('/publish/success') || page.url().includes('/note-manager')) {
        return true;
      }
      await page.waitForTimeout(1000);
    }
    return false;
  }

  async waitForManualPublishOrClose(
    timeoutMs = 30 * 60_000,
  ): Promise<'published' | 'closed' | 'timeout'> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    const sel = this.browser.getSelectors().xhsCreator;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (rawPage?.isClosed()) return 'closed';
      try {
        if (await page.hasAnySelector(sel.publishSuccessIndicators)) {
          return 'published';
        }
        if (page.url().includes('/publish/success') || page.url().includes('/note-manager')) {
          return 'published';
        }
      } catch {
        if (rawPage?.isClosed()) return 'closed';
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    return 'timeout';
  }

  async bringToFront(): Promise<void> {
    const page = await this.ensurePage();
    await page.bringToFront();
  }

  async captureScreenshot(outPath: string): Promise<string> {
    const page = await this.ensurePage();
    return this.browser.captureScreenshot(page, outPath);
  }
}

export interface XhsPublishRequest {
  imagePaths: string[];
  title: string;
  body: string;
  tags: string[];
  publishMode: PublishMode;
  scheduledFor?: string;
  receiptPath: string;
  screenshotDir: string;
  onLog: (msg: string) => void;
  onWaitingManualPublish?: () => void;
}

export type XhsPublishResult =
  | { status: 'PUBLISHED'; receiptPath: string }
  | { status: 'DRAFT_SAVED' }
  | { status: 'SCHEDULED'; scheduledFor: string; receiptPath: string }
  | { status: 'CANCELLED_BY_USER'; reason: string }
  | {
      status: 'WAITING_HUMAN';
      checkpointStage: 'XHS_PUBLISH_LOGIN' | 'XHS_PUBLISH_CONFIRM';
      reason: string;
      screenshotPath: string;
    };

export class XhsPublisher {
  constructor(private readonly driver: XhsCreatorDriver) {}

  async publish(req: XhsPublishRequest): Promise<XhsPublishResult> {
    if (req.publishMode === 'auto_scheduled') {
      const check = validateScheduleTime(req.scheduledFor);
      if (!check.ok) {
        throw new Error(check.error);
      }
    }

    req.onLog('正在打开小红书创作者中心图文发布页…');
    await this.driver.openCreatorPublish();

    if (await this.driver.isLoginRequired()) {
      await this.driver.bringToFront();
      const shotPath = path.join(req.screenshotDir, 'xhs-creator-login.png');
      await this.driver.captureScreenshot(shotPath);
      return {
        status: 'WAITING_HUMAN',
        checkpointStage: 'XHS_PUBLISH_LOGIN',
        reason: '小红书创作者中心尚未登录，请在浏览器扫码登录后点击「已登录，继续」。',
        screenshotPath: shotPath,
      };
    }

    req.onLog(`正在按审核顺序上传 ${req.imagePaths.length} 张成图…`);
    await this.driver.uploadImages(req.imagePaths);

    req.onLog('正在填入标题与正文…');
    await this.driver.fillTitleAndBody(req.title, req.body);

    let boundCount = 0;
    for (const tag of req.tags) {
      const bound = await this.driver.attachTopicTag(tag);
      if (bound) boundCount += 1;
    }
    req.onLog(`已填入 ${req.tags.length} 个话题标签（其中 ${boundCount} 个完成下拉话题绑定）。`);

    if (req.publishMode === 'save_draft') {
      req.onLog('正在点击「存草稿」…');
      await this.driver.clickSaveDraft();
      return { status: 'DRAFT_SAVED' };
    }

    if (req.publishMode === 'auto_scheduled' && req.scheduledFor) {
      req.onLog(`正在设置小红书原生定时发布：${req.scheduledFor}`);
      await this.driver.setNativeSchedule(req.scheduledFor);
      await this.driver.clickPublish();
      const ok = await this.driver.waitForPublishSuccess();
      await this.driver.captureScreenshot(req.receiptPath);
      if (!ok) {
        return {
          status: 'WAITING_HUMAN',
          checkpointStage: 'XHS_PUBLISH_CONFIRM',
          reason:
            '已提交原生定时发布但未检测到成功提示，请先在浏览器中确认是否已成功排期，切勿盲目重试导致重复发帖。',
          screenshotPath: req.receiptPath,
        };
      }
      return {
        status: 'SCHEDULED',
        scheduledFor: req.scheduledFor,
        receiptPath: req.receiptPath,
      };
    }

    if (req.publishMode === 'auto_immediate') {
      req.onLog('正在自动点击「发布」…');
      await this.driver.clickPublish();
      const ok = await this.driver.waitForPublishSuccess();
      await this.driver.captureScreenshot(req.receiptPath);
      if (!ok) {
        return {
          status: 'WAITING_HUMAN',
          checkpointStage: 'XHS_PUBLISH_CONFIRM',
          reason:
            '已点击发布但未检测到成功提示，请先查看浏览器中的小红书页面确认笔记是否已上线，再选择「确认已发布」或「未发布，退回审核台」。',
          screenshotPath: req.receiptPath,
        };
      }
      return { status: 'PUBLISHED', receiptPath: req.receiptPath };
    }

    // Default: pause_on_publish
    await this.driver.bringToFront();
    req.onWaitingManualPublish?.();
    req.onLog('已全部填好并停留在创作者中心发布页，请你扫一眼后手动点击「发布」…');
    const outcome = await this.driver.waitForManualPublishOrClose();
    if (outcome === 'published') {
      await this.driver.captureScreenshot(req.receiptPath);
      return { status: 'PUBLISHED', receiptPath: req.receiptPath };
    }
    return {
      status: 'CANCELLED_BY_USER',
      reason:
        outcome === 'closed'
          ? '你在点击发布前关闭了创作者中心页面，任务已安全退回待审核状态。'
          : '等待手动发布超时，任务已退回待审核状态。',
    };
  }
}
