import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  scanBannedWords,
  replaceBannedWords,
  checkTitleLength,
} from '../src/services/bannedWordChecker.js';
import {
  inspectImageAspect,
  preparePublishImage,
} from '../src/services/imageProcessor.js';

test('scanBannedWords detects extreme and redirect words and replaces them cleanly', () => {
  const rules = [
    { word: '最显瘦', category: 'extreme' as const, suggestion: '超显瘦' },
    { word: '加微信', category: 'redirect' as const, suggestion: '评论区交流' },
  ];
  const matches = scanBannedWords('全网最显瘦的开衫，喜欢加微信', rules);
  assert.equal(matches.length, 2);
  assert.equal(matches[0]?.word, '最显瘦');
  assert.equal(matches[1]?.word, '加微信');
  assert.equal(
    replaceBannedWords('全网最显瘦的开衫，喜欢加微信', rules),
    '全网超显瘦的开衫，喜欢评论区交流',
  );
  assert.equal(checkTitleLength('早秋灰色针织开衫显瘦穿搭').ok, true);
  assert.equal(checkTitleLength('一二三四五六七八九十一二三四五六七八九十一').ok, false);
});

test('imageProcessor checks aspect, crops to 3:4 (1200x1600), overlays caption, and alters hash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-img-'));
  const src = path.join(dir, 'wide.jpg');
  const out = path.join(dir, 'out.jpg');
  await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: { r: 220, g: 200, b: 190 } },
  })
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
