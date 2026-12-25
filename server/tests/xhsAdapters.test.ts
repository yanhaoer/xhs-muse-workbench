import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BatchStore } from '../src/storage/batchStore.js';
import { XhsScraper, type XhsSearchDriver } from '../src/adapters/xhsScraper.js';
import {
  XhsPublisher,
  validateScheduleTime,
  computeGoldenHourSlot,
  type XhsCreatorDriver,
} from '../src/adapters/xhsPublisher.js';
import { XhsPostBrowse, type XhsReadOnlyDriver } from '../src/adapters/xhsPostBrowse.js';

test('XhsScraper uses 24h cache with 0 browser calls and limits detail opens to 4 on miss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-scrape-'));
  const store = new BatchStore(dir);
  let gotoCalls = 0;
  let detailOpens = 0;

  const fakeDriver: XhsSearchDriver = {
    openSearch: async () => {
      gotoCalls += 1;
    },
    hasLoginOrCaptcha: async () => null,
    extractCards: async () =>
      Array.from({ length: 15 }, (_, i) => ({
        title: `高赞穿搭帖 ${i + 1}`,
        likes: 5000 - i * 100,
        url: `https://www.xiaohongshu.com/explore/note-${i + 1}`,
      })),
    openAndExtractDetail: async (url: string) => {
      detailOpens += 1;
      return {
        bodySnippet: `实拍穿搭心得 ${url}`,
        tags: ['早秋穿搭', '梨形身材'],
        comments: ['请问158穿什么码？'],
      };
    },
    captureScreenshot: async (outPath: string) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from('shot'));
      return outPath;
    },
  };

  const scraper = new XhsScraper(store, fakeDriver, { sleepFn: async () => {} });
  const first = await scraper.fetchReference('早秋针织开衫', dir, () => {});
  assert.equal(first.status, 'OK');
  if (first.status !== 'OK') throw new Error('expected OK');
  assert.equal(first.fromCache, false);
  assert.equal(first.data.cards.length, 12);
  assert.equal(detailOpens, 4);
  assert.equal(gotoCalls, 1);

  // Second call hits 24h cache with 0 browser calls
  const second = await scraper.fetchReference('早秋针织开衫', dir, () => {});
  assert.equal(second.status, 'OK');
  if (second.status !== 'OK') throw new Error('expected OK');
  assert.equal(second.fromCache, true);
  assert.equal(gotoCalls, 1);
});

test('XhsScraper pauses with WAITING_HUMAN screenshot on captcha detection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-captcha-'));
  const store = new BatchStore(dir);
  const fakeDriver: XhsSearchDriver = {
    openSearch: async () => {},
    hasLoginOrCaptcha: async () => 'captcha',
    extractCards: async () => [],
    openAndExtractDetail: async () => ({ bodySnippet: '', tags: [], comments: [] }),
    captureScreenshot: async (outPath: string) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from('captcha-shot'));
      return outPath;
    },
  };
  const scraper = new XhsScraper(store, fakeDriver, { sleepFn: async () => {} });
  const res = await scraper.fetchReference('针织开衫', dir, () => {});
  assert.equal(res.status, 'WAITING_HUMAN');
  if (res.status !== 'WAITING_HUMAN') throw new Error('expected WAITING_HUMAN');
  assert.ok(fs.existsSync(res.screenshotPath));
});

test('XhsPublisher validates >=2h schedule lead time, binds #tags, handles pause_on_publish tab close and save_draft', async () => {
  const now = new Date('2026-12-25T10:00:00+08:00');
  assert.equal(validateScheduleTime('2026-12-25T11:30:00+08:00', now).ok, false);
  assert.equal(validateScheduleTime('2026-12-25T12:30:00+08:00', now).ok, true);

  const eveningSlot = computeGoldenHourSlot('evening', now);
  assert.equal(validateScheduleTime(eveningSlot, now).ok, true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-pub-'));
  const actions: string[] = [];

  const createDriver = (manualOutcome: 'published' | 'closed'): XhsCreatorDriver => ({
    openCreatorPublish: async () => {
      actions.push('open');
    },
    isLoginRequired: async () => false,
    uploadImages: async (paths: string[]) => {
      actions.push(`upload:${paths.length}`);
    },
    fillTitleAndBody: async (title: string) => {
      actions.push(`fill:${title}`);
    },
    attachTopicTag: async (tag: string) => {
      actions.push(`tag:${tag}`);
      return true;
    },
    clickSaveDraft: async () => {
      actions.push('save_draft');
    },
    clickPublish: async () => {
      actions.push('click_publish');
    },
    setNativeSchedule: async (iso: string) => {
      actions.push(`schedule:${iso}`);
    },
    waitForManualPublishOrClose: async () => manualOutcome,
    waitForPublishSuccess: async () => true,
    bringToFront: async () => {},
    captureScreenshot: async (outPath: string) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from('receipt'));
      return outPath;
    },
  });

  // 1) pause_on_publish closed prematurely by user -> CANCELLED_BY_USER (never PUBLISHED)
  const pubClosed = new XhsPublisher(createDriver('closed'));
  const resClosed = await pubClosed.publish({
    imagePaths: ['/tmp/1.jpg', '/tmp/2.jpg'],
    title: '早秋显瘦开衫',
    body: '正文内容',
    tags: ['每日穿搭', '对镜拍'],
    publishMode: 'pause_on_publish',
    receiptPath: path.join(dir, 'receipt-1.png'),
    screenshotDir: dir,
    onLog: () => {},
  });
  assert.equal(resClosed.status, 'CANCELLED_BY_USER');
  assert.ok(actions.includes('tag:每日穿搭'));
  assert.ok(!actions.includes('click_publish'));

  // 2) save_draft -> DRAFT_SAVED without clicking publish
  actions.length = 0;
  const pubDraft = new XhsPublisher(createDriver('published'));
  const resDraft = await pubDraft.publish({
    imagePaths: ['/tmp/1.jpg'],
    title: '早秋开衫草稿',
    body: '正文',
    tags: ['早秋穿搭'],
    publishMode: 'save_draft',
    receiptPath: path.join(dir, 'receipt-2.png'),
    screenshotDir: dir,
    onLog: () => {},
  });
  assert.equal(resDraft.status, 'DRAFT_SAVED');
  assert.ok(actions.includes('save_draft'));
  assert.ok(!actions.includes('click_publish'));
});

test('XhsPostBrowse visits at most 3 vertical posts read-only and collects comment questions without interactions', async () => {
  const visited: string[] = [];
  const fakeDriver: XhsReadOnlyDriver = {
    openSearch: async () => {},
    getPostUrls: async () => [
      'https://xhs/p1',
      'https://xhs/p2',
      'https://xhs/p3',
      'https://xhs/p4',
      'https://xhs/p5',
    ],
    readPostOnly: async (url: string) => {
      visited.push(url);
      return {
        comments: [`请问 ${url} 显瘦吗？`, '求身高体重参考'],
        tags: ['早秋穿搭'],
      };
    },
  };

  const browse = new XhsPostBrowse(fakeDriver, { sleepFn: async () => {} });
  const result = await browse.runReadOnlyBrowse({
    keyword: '早秋穿搭',
    maxPosts: 10, // must clamp to 3 max
    onLog: () => {},
  });

  assert.equal(result.visitedCount, 3);
  assert.equal(visited.length, 3);
  assert.ok(result.collectedQuestions.length >= 2);
  assert.deepEqual(result.collectedTags, ['早秋穿搭']);
});
