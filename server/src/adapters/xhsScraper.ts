import path from 'node:path';
import type { SearchCacheEntry, SearchCardItem, SearchDetailItem } from '../../../shared/types.js';
import type { BatchStore } from '../storage/batchStore.js';
import type { BrowserManager, MinimalPage } from '../services/browserManager.js';

const MAX_CARDS = 12;
const MAX_DETAILS = 4;

export interface XhsSearchDriver {
  openSearch(keyword: string): Promise<void>;
  hasLoginOrCaptcha(): Promise<'login' | 'captcha' | null>;
  extractCards(maxCards: number): Promise<SearchCardItem[]>;
  openAndExtractDetail(url: string): Promise<{
    bodySnippet: string;
    tags: string[];
    comments: string[];
  }>;
  captureScreenshot(outPath: string): Promise<string>;
}

function parseLikeCount(raw: string): number {
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  if (s.includes('万') || s.endsWith('w')) {
    const n = parseFloat(s.replace(/[万w+]/g, ''));
    return Number.isNaN(n) ? 0 : Math.round(n * 10_000);
  }
  const n = parseInt(s.replace(/[^\d]/g, ''), 10);
  return Number.isNaN(n) ? 0 : n;
}

export class PlaywrightXhsSearchDriver implements XhsSearchDriver {
  private page: MinimalPage | null = null;

  constructor(private readonly browser: BrowserManager) {}

  private async ensurePage(): Promise<MinimalPage> {
    this.page = await this.browser.getOrCreatePage('xhs_search');
    return this.page;
  }

  async openSearch(keyword: string): Promise<void> {
    const page = await this.ensurePage();
    const url = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&source=web_search_result_notes`;
    await page.goto(url);
    await page.waitForTimeout(2000);
  }

  async hasLoginOrCaptcha(): Promise<'login' | 'captcha' | null> {
    const page = await this.ensurePage();
    const sel = this.browser.getSelectors().xhsSearch;
    if (await page.hasAnySelector(sel.captchaIndicators)) return 'captcha';
    if (await page.hasAnySelector(sel.loginIndicators)) return 'login';
    return null;
  }

  async extractCards(maxCards: number): Promise<SearchCardItem[]> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage) return [];
    const sel = this.browser.getSelectors().xhsSearch;

    const rawItems = await rawPage
      .locator(sel.noteCards)
      .evaluateAll(
        (els, cfg) =>
          els.slice(0, cfg.limit).map((el) => {
            const titleEl = el.querySelector(cfg.cardTitle);
            const likeEl = el.querySelector(cfg.cardLikes);
            const linkEl = el.querySelector(cfg.cardLink) as HTMLAnchorElement | null;
            return {
              title: (titleEl?.textContent || '').trim(),
              likesRaw: (likeEl?.textContent || '').trim(),
              href: linkEl?.href || '',
            };
          }),
        {
          limit: maxCards,
          cardTitle: sel.cardTitle,
          cardLikes: sel.cardLikes,
          cardLink: sel.cardLink,
        },
      )
      .catch(() => [] as Array<{ title: string; likesRaw: string; href: string }>);

    return rawItems
      .filter((i) => i.title.length > 0)
      .map((i) => ({
        title: i.title,
        likes: parseLikeCount(i.likesRaw),
        url: i.href,
      }));
  }

  async openAndExtractDetail(url: string): Promise<{
    bodySnippet: string;
    tags: string[];
    comments: string[];
  }> {
    const page = await this.ensurePage();
    const rawPage = page.rawPage;
    if (!rawPage || !url) return { bodySnippet: '', tags: [], comments: [] };
    const sel = this.browser.getSelectors().xhsSearch;

    await page.goto(url);
    await page.waitForTimeout(1500);

    const bodySnippet = await rawPage
      .locator(sel.detailBody)
      .first()
      .innerText()
      .then((t) => t.trim().slice(0, 300))
      .catch(() => '');

    const tags = await rawPage
      .locator(sel.detailTags)
      .evaluateAll((els) =>
        els
          .map((e) => (e.textContent || '').replace(/^#+/, '').trim())
          .filter(Boolean),
      )
      .catch(() => [] as string[]);

    const comments = await rawPage
      .locator(sel.detailComments)
      .evaluateAll((els) =>
        els
          .slice(0, 8)
          .map((e) => (e.textContent || '').trim())
          .filter((t) => t.length >= 3 && t.length <= 80),
      )
      .catch(() => [] as string[]);

    return { bodySnippet, tags: Array.from(new Set(tags)), comments };
  }

  async captureScreenshot(outPath: string): Promise<string> {
    const page = await this.ensurePage();
    await page.bringToFront();
    return this.browser.captureScreenshot(page, outPath);
  }
}

export type XhsScrapeResult =
  | { status: 'OK'; data: SearchCacheEntry; fromCache: boolean }
  | { status: 'WAITING_HUMAN'; reason: string; screenshotPath: string };

export class XhsScraper {
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(
    private readonly store: BatchStore,
    private readonly driver: XhsSearchDriver,
    options: { sleepFn?: (ms: number) => Promise<void> } = {},
  ) {
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async fetchReference(
    keyword: string,
    screenshotDir: string,
    onLog: (msg: string) => void,
  ): Promise<XhsScrapeResult> {
    const cleanKeyword = keyword.trim();
    const cached = this.store.getSearchCache(cleanKeyword);
    if (cached) {
      onLog(`命中小红书 24 小时本地热词缓存（“${cleanKeyword}”），跳过网页采集（0 次风控访问）。`);
      return { status: 'OK', data: cached, fromCache: true };
    }

    onLog(`正在低频采集小红书对标热帖：“${cleanKeyword}”…`);
    await this.driver.openSearch(cleanKeyword);
    const gate = await this.driver.hasLoginOrCaptcha();
    if (gate) {
      const shotPath = path.join(screenshotDir, `xhs-search-${gate}.png`);
      await this.driver.captureScreenshot(shotPath);
      const reason =
        gate === 'captcha'
          ? '小红书搜索触发了安全滑块验证。请在浏览器中手动滑动验证后点「已验证，继续」，或点「跳过采集直接生成文案」。'
          : '小红书尚未登录。请在浏览器中扫码登录后点「已登录，继续」，或点「跳过采集直接生成文案」。';
      return { status: 'WAITING_HUMAN', reason, screenshotPath: shotPath };
    }

    const cards = (await this.driver.extractCards(MAX_CARDS))
      .slice(0, MAX_CARDS)
      .sort((a, b) => b.likes - a.likes);

    const topForDetails = cards.filter((c) => Boolean(c.url)).slice(0, MAX_DETAILS);
    const details: SearchDetailItem[] = [];

    for (const card of topForDetails) {
      const pauseMs = 2000 + Math.floor(Math.random() * 3000);
      await this.sleepFn(pauseMs);

      const detail = await this.driver.openAndExtractDetail(card.url);
      const midGate = await this.driver.hasLoginOrCaptcha();
      if (midGate) {
        const shotPath = path.join(screenshotDir, `xhs-detail-${midGate}.png`);
        await this.driver.captureScreenshot(shotPath);
        return {
          status: 'WAITING_HUMAN',
          reason:
            '打开小红书详情页时触发验证。请完成验证后点击继续，或直接「跳过采集生成文案」。',
          screenshotPath: shotPath,
        };
      }

      details.push({
        title: card.title,
        likes: card.likes,
        url: card.url,
        bodySnippet: detail.bodySnippet,
        tags: detail.tags,
        comments: detail.comments,
      });
    }

    const entry: SearchCacheEntry = {
      keyword: cleanKeyword,
      fetchedAt: new Date().toISOString(),
      cards,
      details,
    };
    this.store.setSearchCache(entry);
    onLog(`小红书对标采集完成：读取 ${cards.length} 张卡片、深入解析 ${details.length} 篇高赞详情。`);
    return { status: 'OK', data: entry, fromCache: false };
  }
}
