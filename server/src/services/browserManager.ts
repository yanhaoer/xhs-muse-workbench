import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { SelectorConfig } from '../../../shared/types.js';
import { config, SERVER_CONFIG_DIR } from '../config.js';

export interface MinimalPage {
  goto(url: string, timeoutMs?: number): Promise<void>;
  bringToFront(): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  url(): string;
  hasAnySelector(selectors: string[]): Promise<boolean>;
  uploadFiles(selector: string, files: string[]): Promise<boolean>;
  clickFirst(selector: string): Promise<boolean>;
  collectMediaUrls(
    imageSelector: string,
    videoSelector: string,
  ): Promise<{ images: string[]; videos: string[] }>;
  downloadBuffer(url: string): Promise<Buffer | null>;
  screenshot(outPath: string): Promise<void>;
  rawPage?: Page;
}

function findCachedChromiumExecutable(): string | undefined {
  if (config.browserExecutablePath && fs.existsSync(config.browserExecutablePath)) {
    return config.browserExecutablePath;
  }
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) return undefined;
  try {
    const dirs = fs
      .readdirSync(cacheDir)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates = [
        path.join(cacheDir, dir, 'chrome-linux64', 'chrome'),
        path.join(cacheDir, dir, 'chrome-linux', 'chrome'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

export function wrapPlaywrightPage(page: Page): MinimalPage {
  return {
    rawPage: page,
    async goto(url: string, timeoutMs = 45_000) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    },
    async bringToFront() {
      await page.bringToFront();
    },
    async waitForTimeout(ms: number) {
      await page.waitForTimeout(ms);
    },
    url() {
      return page.url();
    },
    async hasAnySelector(selectors: string[]) {
      for (const sel of selectors) {
        try {
          const count = await page.locator(sel).count();
          if (count > 0) {
            const visible = await page.locator(sel).first().isVisible().catch(() => false);
            if (visible) return true;
          }
        } catch {
          // ignore bad selector
        }
      }
      return false;
    },
    async uploadFiles(selector: string, files: string[]) {
      try {
        const input = page.locator(selector).first();
        await input.waitFor({ state: 'attached', timeout: 10_000 });
        await input.setInputFiles(files);
        return true;
      } catch {
        return false;
      }
    },
    async clickFirst(selector: string) {
      try {
        const btn = page.locator(selector).first();
        await btn.waitFor({ state: 'visible', timeout: 10_000 });
        await btn.click();
        return true;
      } catch {
        return false;
      }
    },
    async collectMediaUrls(imageSelector: string, videoSelector: string) {
      const images = await page
        .locator(imageSelector)
        .evaluateAll((els) =>
          els
            .map((el) => {
              const img = el as HTMLImageElement;
              const rect = img.getBoundingClientRect();
              return {
                src: img.currentSrc || img.src || '',
                w: Math.max(img.naturalWidth || 0, rect.width || 0),
                h: Math.max(img.naturalHeight || 0, rect.height || 0),
              };
            })
            .filter((item) => item.src && item.w >= 180 && item.h >= 180)
            .map((item) => item.src),
        )
        .catch(() => [] as string[]);

      const videos = await page
        .locator(videoSelector)
        .evaluateAll((els) =>
          els
            .map((el) => (el as HTMLSourceElement | HTMLVideoElement).src || '')
            .filter((src) => Boolean(src)),
        )
        .catch(() => [] as string[]);

      return {
        images: Array.from(new Set(images)),
        videos: Array.from(new Set(videos)),
      };
    },
    async downloadBuffer(url: string) {
      try {
        if (url.startsWith('blob:') || url.startsWith('data:')) {
          const base64 = await page.evaluate(async (u) => {
            const res = await fetch(u);
            const blob = await res.blob();
            return new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => {
                const str = String(reader.result || '');
                const idx = str.indexOf(',');
                resolve(idx >= 0 ? str.slice(idx + 1) : str);
              };
              reader.onerror = () => reject(new Error('FileReader failed'));
              reader.readAsDataURL(blob);
            });
          }, url);
          return Buffer.from(base64, 'base64');
        }
        const res = await page.request.get(url, { timeout: 30_000 });
        if (!res.ok()) return null;
        return await res.body();
      } catch {
        return null;
      }
    },
    async screenshot(outPath: string) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      await page.screenshot({ path: outPath, fullPage: false });
    },
  };
}

export class BrowserManager {
  private context: BrowserContext | null = null;
  private pages = new Map<string, Page>();
  private readonly profileDir: string;
  private readonly customSelectorsPath: string;

  constructor(dataDir = config.dataDir) {
    this.profileDir = path.join(dataDir, 'browser-profile');
    this.customSelectorsPath = path.join(dataDir, 'selectors.json');
  }

  getSelectors(): SelectorConfig {
    const defaultPath = path.join(SERVER_CONFIG_DIR, 'selectors.default.json');
    const defaults = JSON.parse(fs.readFileSync(defaultPath, 'utf-8')) as SelectorConfig;
    if (fs.existsSync(this.customSelectorsPath)) {
      try {
        const custom = JSON.parse(
          fs.readFileSync(this.customSelectorsPath, 'utf-8'),
        ) as Partial<SelectorConfig>;
        return {
          muse: { ...defaults.muse, ...custom.muse },
          xhsSearch: { ...defaults.xhsSearch, ...custom.xhsSearch },
          xhsCreator: { ...defaults.xhsCreator, ...custom.xhsCreator },
        };
      } catch {
        return defaults;
      }
    }
    return defaults;
  }

  getStatus(): { running: boolean; profileDir: string } {
    return {
      running: this.context !== null,
      profileDir: this.profileDir,
    };
  }

  async ensureContext(headless = false): Promise<BrowserContext> {
    if (this.context) {
      try {
        // Verify context is still alive
        this.context.pages();
        return this.context;
      } catch {
        this.context = null;
        this.pages.clear();
      }
    }

    fs.mkdirSync(this.profileDir, { recursive: true });
    const executablePath = findCachedChromiumExecutable();
    this.context = await chromium.launchPersistentContext(this.profileDir, {
      headless,
      executablePath,
      viewport: { width: 1360, height: 900 },
      args: ['--disable-blink-features=AutomationControlled'],
    });
    this.context.on('close', () => {
      this.context = null;
      this.pages.clear();
    });
    return this.context;
  }

  async getOrCreatePage(slot: 'muse' | 'xhs_search' | 'xhs_publish' | 'xhs_browse'): Promise<MinimalPage> {
    const ctx = await this.ensureContext(false);
    const existing = this.pages.get(slot);
    if (existing && !existing.isClosed()) {
      return wrapPlaywrightPage(existing);
    }
    const page = await ctx.newPage();
    this.pages.set(slot, page);
    page.on('close', () => {
      if (this.pages.get(slot) === page) {
        this.pages.delete(slot);
      }
    });
    return wrapPlaywrightPage(page);
  }

  async openLoginPage(url: string): Promise<void> {
    const slot = url.includes('muse.ai') ? 'muse' : 'xhs_publish';
    const page = await this.getOrCreatePage(slot);
    await page.goto(url);
    await page.bringToFront();
  }

  async captureScreenshot(page: MinimalPage, outPath: string): Promise<string> {
    await page.screenshot(outPath);
    return outPath;
  }

  async close(): Promise<void> {
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
      this.pages.clear();
    }
  }
}
