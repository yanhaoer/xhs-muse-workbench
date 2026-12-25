import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const TARGET_WIDTH = 1200;
const TARGET_HEIGHT = 1600;
const THREE_FOUR_RATIO = 0.75;
const RATIO_TOLERANCE = 0.025;

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildCaptionSvg(caption: string, width: number, height: number): Buffer {
  const text = caption.trim().slice(0, 24);
  const fontSize = Math.max(28, Math.round(width * 0.036));
  const padX = Math.round(fontSize * 0.9);
  const padY = Math.round(fontSize * 0.55);
  const estTextWidth = Math.round(Array.from(text).length * fontSize * 0.95);
  const boxWidth = Math.min(width - 80, estTextWidth + padX * 2);
  const boxHeight = fontSize + padY * 2;
  const x = 44;
  const y = Math.max(44, height - boxHeight - 64);

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}" rx="18" fill="rgba(20,20,24,0.68)" />
    <text x="${x + padX}" y="${y + padY + fontSize * 0.82}" font-size="${fontSize}" font-weight="600" fill="#FFFFFF" font-family="Noto Sans CJK SC, PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(text)}</text>
  </svg>`;
  return Buffer.from(svg, 'utf-8');
}

export async function inspectImageAspect(filePath: string): Promise<{
  width: number;
  height: number;
  ratio: number;
  isThreeToFour: boolean;
}> {
  const meta = await sharp(filePath).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  const ratio = height > 0 ? width / height : 0;
  const isThreeToFour = Math.abs(ratio - THREE_FOUR_RATIO) <= RATIO_TOLERANCE;
  return { width, height, ratio, isThreeToFour };
}

export async function preparePublishImage(input: {
  sourcePath: string;
  outputPath: string;
  cropToThreeFour: boolean;
  coverCaption?: string;
  hashTweak: boolean;
}): Promise<{ outputPath: string; width: number; height: number; sha256: string }> {
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
  let pipeline = sharp(input.sourcePath).rotate();
  const meta = await pipeline.metadata();
  let width = meta.width || TARGET_WIDTH;
  let height = meta.height || TARGET_HEIGHT;

  if (input.cropToThreeFour) {
    pipeline = pipeline.resize(TARGET_WIDTH, TARGET_HEIGHT, {
      fit: 'cover',
      position: 'attention',
    });
    width = TARGET_WIDTH;
    height = TARGET_HEIGHT;
  }

  if (input.hashTweak) {
    // Imperceptible modulation + EXIF strip alters file digest cleanly without visual artifacts
    pipeline = pipeline.modulate({ brightness: 1.002, saturation: 1.001 });
  }

  const caption = (input.coverCaption || '').trim();
  if (caption.length > 0) {
    pipeline = pipeline.composite([
      {
        input: buildCaptionSvg(caption, width, height),
        top: 0,
        left: 0,
      },
    ]);
  }

  const quality = input.hashTweak ? (Math.random() < 0.5 ? 93 : 94) : 95;
  const buffer = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();
  fs.writeFileSync(input.outputPath, buffer);
  const outMeta = await sharp(buffer).metadata();
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    outputPath: input.outputPath,
    width: outMeta.width || width,
    height: outMeta.height || height,
    sha256,
  };
}
