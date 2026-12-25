import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BatchStore } from '../src/storage/batchStore.js';

test('BatchStore persists batches atomically and recovers interrupted batches on startup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-store-'));
  const store = new BatchStore(dir);
  const b1 = store.createBatch({ sourceImages: ['batches/b1/source/a.jpg'], userNote: '早秋开衫' });
  store.updateBatch(b1.id, (b) => ({ ...b, status: 'GENERATING' }));

  const reloaded = new BatchStore(dir);
  const recovered = reloaded.recoverInterruptedBatches();
  assert.deepEqual(recovered, [b1.id]);
  const after = reloaded.getBatch(b1.id);
  assert.equal(after?.status, 'FAILED');
  assert.equal(after?.lastFailedStage, 'GENERATING');
  assert.match(after?.errorMessage ?? '', /重启|中断/);
});

test('BatchStore enforces 24h search cache TTL and 2h / 3-per-day frequency guard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-store-'));
  const store = new BatchStore(dir);
  const t0 = Date.parse('2026-12-25T10:00:00+08:00');

  store.setSearchCache({
    keyword: '早秋针织开衫',
    fetchedAt: new Date(t0).toISOString(),
    cards: [],
    details: [],
  });
  assert.ok(store.getSearchCache('早秋针织开衫', t0 + 23 * 3600_000));
  assert.equal(store.getSearchCache('早秋针织开衫', t0 + 25 * 3600_000), null);

  const b1 = store.createBatch({ sourceImages: ['a.jpg'] });
  store.updateBatch(b1.id, (b) => ({
    ...b,
    status: 'PUBLISHED',
    publishedAt: new Date(t0).toISOString(),
  }));

  const warn2h = store.checkPublishFrequency(new Date(t0 + 60 * 60_000));
  assert.equal(warn2h.shouldWarn, true);
  assert.equal(warn2h.withinTwoHours, true);

  // DRAFT_SAVED must NOT count toward frequency guard
  const bDraft = store.createBatch({ sourceImages: ['b.jpg'] });
  store.updateBatch(bDraft.id, (b) => ({
    ...b,
    status: 'DRAFT_SAVED',
    updatedAt: new Date(t0 + 30 * 60_000).toISOString(),
  }));

  const okAfter3h = store.checkPublishFrequency(new Date(t0 + 3 * 3600_000));
  assert.equal(okAfter3h.shouldWarn, false);
  assert.equal(okAfter3h.todayCount, 1);

  // Reaching 3 real publishes/schedules today must warn
  const b2 = store.createBatch({ sourceImages: ['c.jpg'] });
  store.updateBatch(b2.id, (b) => ({
    ...b,
    status: 'PUBLISHED',
    publishedAt: new Date(t0 + 3 * 3600_000).toISOString(),
  }));
  const b3 = store.createBatch({ sourceImages: ['d.jpg'] });
  store.updateBatch(b3.id, (b) => ({
    ...b,
    status: 'SCHEDULED',
    scheduledFor: new Date(t0 + 6 * 3600_000).toISOString(),
  }));

  const warnDaily = store.checkPublishFrequency(new Date(t0 + 9 * 3600_000));
  assert.equal(warnDaily.shouldWarn, true);
  assert.equal(warnDaily.dailyLimitReached, true);
  assert.equal(warnDaily.todayCount, 3);
});
