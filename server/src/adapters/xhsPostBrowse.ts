import type { BrowserManager, MinimalPage } from '../services/browserManager.js';

const MAX_READONLY_POSTS = 3;

export const READONLY_ALLOWED_ACTIONS = new Set(['goto', 'scroll', 'extract_text'] as const);
export type ReadOnlyAction = 'goto' | 'scroll' | 'extract_text';

export function assertReadOnlyAction(action: string): asserts action is ReadOnlyAction {
  if (!READONLY_ALLOWED_ACTIONS.has(action as ReadOnlyAction)) {
    throw new Error(`Read-only post-browse guard blocked forbidden action: "${action}"`);
  }
}

export interface XhsReadOnlyDriver {
  openSearch(keyword: string): Promise<void>;
  getPostUrls(limit: number): Promise<string[]>;
  readPostOnly(url: string, dwellMs: number): Promise<{ comments: string[]; tags: string[] }>;
}

/**
 * Strictly read-only Playwright driver for post-publish vertical browsing.
 * Structurally exposes ZERO interactive click methods (no like/collect/comment/follow).
 */
export class PlaywrightXhsReadOnlyDriver implements XhsReadOnlyDriver {
  private page: MinimalPage | null = null;

  constructor(private readonly browser: BrowserManager) {}

  private async ensurePage(): Promise<MinimalPage> {
    this.page = await this.browser.getOrCreatePage('xhs_browse');
    return this.page;
  }

  async openSearch(keyword: string): Promise<void> {
    assertReadOnlyAction('goto');
    const page = await this.ensurePage();
    const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&source=web_search_result_notes`;
    await page.goto(url);
    await page.waitForTimeout(2000);
  }

  async getPostUrls(limit: number): Promise<string[]> {
    assertReadOnlyAction('extract_text');
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return [];
    const sel = this.browser.getSelectors().xhsSearch;
    const urls = await rawPage
      .locator(sel.cardLink)
      .evaluateAll((els, max) =>
        els
          .slice(0, max)
          .map((el) => (el as HTMLAnchorElement).href || '')
          .filter(Boolean),
      limit)
      .catch(() => [] as string[]);
    return Array.from(new Set(urls)).slice(0, limit);
  }

  async readPostOnly(
    url: string,
    dwellMs: number,
  ): Promise<{ comments: string[]; tags: string[] }> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return { comments: [], tags: [] };
    const sel = this.browser.getSelectors().xhsSearch;

    assertReadOnlyAction('goto');
    await page.goto(url);
    // Simulate natural human reading with 3 slow scrolls, zero clicks on interactive buttons
    const stepMs = Math.max(1500, Math.floor(dwellMs / 3));
    for (let i = 0; i < 3; i += 1) {
      assertReadOnlyAction('scroll');
      await rawPage.mouse.wheel(0, 260 + Math.floor(Math.random() * 180));
      await page.waitForTimeout(stepMs);
    }
    assertReadOnlyAction('extract_text');

    const comments = await rawPage
      .locator(sel.detailComments)
      .evaluateAll((els) =>
        els
          .slice(0, 10)
          .map((el) => (el.textContent || '').trim())
          .filter((t) => t.length >= 4 && t.length <= 80),
      )
      .catch(() => [] as string[]);

    const tags = await rawPage
      .locator(sel.detailTags)
      .evaluateAll((els) =>
        els
          .map((el) => (el.textContent || '').replace(/^#+/, '').trim())
          .filter(Boolean),
      )
      .catch(() => [] as string[]);

    return { comments, tags: Array.from(new Set(tags)) };
  }
}

export class XhsPostBrowse {
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(
    private readonly driver: XhsReadOnlyDriver,
    options: { sleepFn?: (ms: number) => Promise<void> } = {},
  ) {
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async runReadOnlyBrowse(input: {
    keyword: string;
    maxPosts?: number;
    onLog: (msg: string) => void;
  }): Promise<{
    visitedCount: number;
    collectedQuestions: string[];
    collectedTags: string[];
  }> {
    const targetCount = Math.min(MAX_READONLY_POSTS, Math.max(2, input.maxPosts ?? 3));
    input.onLog(`启动发后安全只读浏览（严格禁止点赞/收藏/评论/关注），目标 ${targetCount} 篇垂直穿搭帖…`);

    await this.driver.openSearch(input.keyword);
    const urls = (await this.driver.getPostUrls(targetCount + 2)).slice(0, targetCount);

    const collectedQuestions: string[] = [];
    const collectedTags: string[] = [];
    let visitedCount = 0;

    for (const url of urls) {
      const dwellMs = 15_000 + Math.floor(Math.random() * 25_000);
      input.onLog(`正在只读浏览第 ${visitedCount + 1}/${urls.length} 篇穿搭热帖（自然停留约 ${Math.round(dwellMs / 1000)} 秒）…`);
      const { comments, tags } = await this.driver.readPostOnly(url, dwellMs);
      visitedCount += 1;

      for (const c of comments) {
        if (/[？?怎么求多长显胖尺码身高体重链接推荐]/.test(c)) {
          collectedQuestions.push(c);
        }
      }
      collectedTags.push(...tags);
      await this.sleepFn(1500);
    }

    const uniqQuestions = Array.from(new Set(collectedQuestions)).slice(0, 20);
    const uniqTags = Array.from(new Set(collectedTags)).slice(0, 20);
    input.onLog(
      `发后安全浏览完成：共浏览 ${visitedCount} 篇，回采 ${uniqQuestions.length} 条评论高频问题沉淀至素材词库。`,
    );

    return {
      visitedCount,
      collectedQuestions: uniqQuestions,
      collectedTags: uniqTags,
    };
  }
}
