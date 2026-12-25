import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserManager, MinimalPage } from '../services/browserManager.js';
import { inspectImageAspect } from '../services/imageProcessor.js';

export interface GeneratedImageFile {
  id: string;
  round: number;
  filename: string;
  absolutePath: string;
  sourceUrl: string;
  width?: number;
  height?: number;
  isThreeToFour?: boolean;
}

export interface GeneratedVideoFile {
  id: string;
  round: number;
  filename: string;
  absolutePath: string;
  sourceUrl: string;
}

export interface ImageGenRequest {
  batchId: string;
  artifactUrl: string;
  sourceImagePaths: string[];
  round: number;
  existingUrls: string[];
  generatedDir: string;
  videoDir: string;
  screenshotDir: string;
  onLog: (msg: string) => void;
}

export type ImageGenResult =
  | {
      status: 'OK';
      images: GeneratedImageFile[];
      videos: GeneratedVideoFile[];
    }
  | {
      status: 'WAITING_HUMAN';
      reason: string;
      screenshotPath: string;
      allowRescan: boolean;
    };

export interface ImageGeneratorAdapter {
  readonly name: string;
  generate(req: ImageGenRequest): Promise<ImageGenResult>;
  rescanCurrentPage?(req: ImageGenRequest): Promise<ImageGenResult>;
}

interface MuseAdapterOptions {
  pollIntervalMs?: number;
  maxWaitMs?: number;
  settleRounds?: number;
}

function guessExtension(url: string, fallback: string): string {
  const clean = url.split('?')[0]?.toLowerCase() || '';
  if (clean.endsWith('.png')) return '.png';
  if (clean.endsWith('.webp')) return '.webp';
  if (clean.endsWith('.jpeg') || clean.endsWith('.jpg')) return '.jpg';
  if (clean.endsWith('.mp4')) return '.mp4';
  if (clean.endsWith('.webm')) return '.webm';
  return fallback;
}

export class MuseArtifactAdapter implements ImageGeneratorAdapter {
  readonly name = 'Muse Artifact (muse.ai)';
  private readonly pollIntervalMs: number;
  private readonly maxWaitMs: number;
  private readonly settleRounds: number;

  constructor(
    private readonly browser: BrowserManager,
    options: MuseAdapterOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 3000;
    this.maxWaitMs = options.maxWaitMs ?? 240_000;
    this.settleRounds = options.settleRounds ?? 2;
  }

  private async downloadNewMedia(
    page: MinimalPage,
    req: ImageGenRequest,
    imageUrls: string[],
    videoUrls: string[],
  ): Promise<{ images: GeneratedImageFile[]; videos: GeneratedVideoFile[] }> {
    fs.mkdirSync(req.generatedDir, { recursive: true });
    fs.mkdirSync(req.videoDir, { recursive: true });

    const seen = new Set(req.existingUrls);
    const images: GeneratedImageFile[] = [];
    const videos: GeneratedVideoFile[] = [];

    let imgIdx = 0;
    for (const url of imageUrls) {
      if (seen.has(url)) continue;
      seen.add(url);
      const buf = await page.downloadBuffer(url);
      if (!buf || buf.length < 128) continue;

      imgIdx += 1;
      const ext = guessExtension(url, '.jpg');
      const filename = `r${req.round}-${String(imgIdx).padStart(2, '0')}-${crypto.randomBytes(2).toString('hex')}${ext}`;
      const absolutePath = path.join(req.generatedDir, filename);
      fs.writeFileSync(absolutePath, buf);

      let width: number | undefined;
      let height: number | undefined;
      let isThreeToFour: boolean | undefined;
      try {
        const aspect = await inspectImageAspect(absolutePath);
        width = aspect.width;
        height = aspect.height;
        isThreeToFour = aspect.isThreeToFour;
      } catch {
        // non-fatal if image metadata fails
      }

      images.push({
        id: `img-r${req.round}-${crypto.randomBytes(4).toString('hex')}`,
        round: req.round,
        filename,
        absolutePath,
        sourceUrl: url,
        width,
        height,
        isThreeToFour,
      });
    }

    let vidIdx = 0;
    for (const url of videoUrls) {
      if (seen.has(url)) continue;
      seen.add(url);
      const buf = await page.downloadBuffer(url);
      if (!buf || buf.length === 0) continue;

      vidIdx += 1;
      const ext = guessExtension(url, '.mp4');
      const filename = `r${req.round}-video-${String(vidIdx).padStart(2, '0')}-${crypto.randomBytes(2).toString('hex')}${ext}`;
      const absolutePath = path.join(req.videoDir, filename);
      fs.writeFileSync(absolutePath, buf);
      videos.push({
        id: `vid-r${req.round}-${crypto.randomBytes(4).toString('hex')}`,
        round: req.round,
        filename,
        absolutePath,
        sourceUrl: url,
      });
    }

    return { images, videos };
  }

  private async waitAndCapture(
    page: MinimalPage,
    req: ImageGenRequest,
    baselineImages: Set<string>,
    baselineVideos: Set<string>,
  ): Promise<ImageGenResult> {
    const selectors = this.browser.getSelectors().muse;
    const deadline = Date.now() + this.maxWaitMs;
    let lastCount = 0;
    let stableTicks = 0;
    let latestNewImages: string[] = [];
    let latestNewVideos: string[] = [];

    while (Date.now() < deadline) {
      const running = await page.hasAnySelector(selectors.runningIndicators);
      const media = await page.collectMediaUrls(selectors.generatedImages, selectors.generatedVideos);
      latestNewImages = media.images.filter((u) => !baselineImages.has(u));
      latestNewVideos = media.videos.filter((u) => !baselineVideos.has(u));

      if (!running && latestNewImages.length > 0) {
        if (latestNewImages.length === lastCount) {
          stableTicks += 1;
          if (stableTicks >= this.settleRounds) break;
        } else {
          lastCount = latestNewImages.length;
          stableTicks = 0;
        }
      }

      await page.waitForTimeout(this.pollIntervalMs);
    }

    if (latestNewImages.length === 0) {
      const shotPath = path.join(req.screenshotDir, `muse-timeout-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason:
          '未在 Muse 页面自动捕获到新生成的图片（可能仍在排队、需要登录或页面结构微调）。请在浏览器中检查后点击「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }

    req.onLog(`Muse 已产出 ${latestNewImages.length} 张候选图、${latestNewVideos.length} 个视频，正在下载归档…`);
    const downloaded = await this.downloadNewMedia(page, req, latestNewImages, latestNewVideos);
    if (downloaded.images.length === 0) {
      const shotPath = path.join(req.screenshotDir, `muse-download-empty-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason:
          '检测到了 Muse 页面图片节点，但图片下载均失败或内容为空。请在浏览器中确认图片已加载完成，然后点击「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }
    return {
      status: 'OK',
      images: downloaded.images,
      videos: downloaded.videos,
    };
  }

  async generate(req: ImageGenRequest): Promise<ImageGenResult> {
    const selectors = this.browser.getSelectors().muse;
    const page = await this.browser.getOrCreatePage('muse');
    req.onLog(`正在打开 Muse 锁脸穿搭空间：${req.artifactUrl}`);
    await page.goto(req.artifactUrl);
    await page.waitForTimeout(1500);

    if (await page.hasAnySelector(selectors.loginIndicators)) {
      await page.bringToFront();
      const shotPath = path.join(req.screenshotDir, `muse-login-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason: 'Muse 尚未登录，请在弹出的浏览器窗口中登录 muse.ai，完成后点击「已登录，继续」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }

    const beforeMedia = await page.collectMediaUrls(
      selectors.generatedImages,
      selectors.generatedVideos,
    );
    const baselineImages = new Set([...beforeMedia.images, ...req.existingUrls]);
    const baselineVideos = new Set([...beforeMedia.videos, ...req.existingUrls]);

    req.onLog(`正在上传 ${req.sourceImagePaths.length} 张服装原图到 Muse…`);
    const uploaded = await page.uploadFiles(selectors.fileInput, req.sourceImagePaths);
    if (!uploaded) {
      await page.bringToFront();
      const shotPath = path.join(req.screenshotDir, `muse-upload-fail-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason:
          '未找到 Muse 页面上传控件（可能页面已改版或需先登录）。请在浏览器中手动上传并提交，生成后点击「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }

    await page.waitForTimeout(1000);
    const clicked = await page.clickFirst(selectors.submitButton);
    if (!clicked) {
      await page.bringToFront();
      const shotPath = path.join(req.screenshotDir, `muse-submit-fail-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason:
          '已上传服装原图，但未定位到提交按钮。请在浏览器中手动点击提交，完成后点击「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }

    req.onLog(`已向 Muse 提交第 ${req.round} 轮出图任务，等待生成平铺图与对镜自拍图…`);
    return this.waitAndCapture(page, req, baselineImages, baselineVideos);
  }

  async rescanCurrentPage(req: ImageGenRequest): Promise<ImageGenResult> {
    const selectors = this.browser.getSelectors().muse;
    const page = await this.browser.getOrCreatePage('muse');
    req.onLog('正在重新扫描当前 Muse 页面中的生成图片与视频…');
    const media = await page.collectMediaUrls(selectors.generatedImages, selectors.generatedVideos);
    const existing = new Set(req.existingUrls);
    const freshImages = media.images.filter((u) => !existing.has(u));
    const freshVideos = media.videos.filter((u) => !existing.has(u));

    if (freshImages.length === 0) {
      const shotPath = path.join(req.screenshotDir, `muse-rescan-empty-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason: '当前 Muse 页面尚未检测到新的可下载图片，请确认生成已完成再点「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }

    const downloaded = await this.downloadNewMedia(page, req, freshImages, freshVideos);
    if (downloaded.images.length === 0) {
      const shotPath = path.join(req.screenshotDir, `muse-rescan-download-fail-r${req.round}.png`);
      await this.browser.captureScreenshot(page, shotPath);
      return {
        status: 'WAITING_HUMAN',
        reason: '扫描到了新图片地址但下载失败，请确认页面登录态与图片加载完成后再点「重新扫描页面结果」。',
        screenshotPath: shotPath,
        allowRescan: true,
      };
    }
    return {
      status: 'OK',
      images: downloaded.images,
      videos: downloaded.videos,
    };
  }
}
