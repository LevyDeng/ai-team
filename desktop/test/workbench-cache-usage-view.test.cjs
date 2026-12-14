const { test } = require('node:test');
const assert = require('node:assert/strict');
const view = require('../workbench/cache-usage-view.js');

test('The cache ring keeps its total label and changes tier at each fifth of the window', () => {
  const start = Date.UTC(2027, 0, 1);
  const entry = { estimatedTtlMinutes: 5, estimatedExpiresAt: start + 300000 };
  for (let elapsed = 0; elapsed < 5; elapsed++) {
    const progress = view.expiryProgress(entry, start + elapsed * 60000);
    assert.equal(progress.tier, 5 - elapsed);
    assert.equal(progress.fraction, (5 - elapsed) / 5);
    assert.equal(progress.label, '5分');
  }
  assert.equal(view.expiryProgress(entry, start - 1), undefined);
  assert.equal(view.expiryProgress(entry, entry.estimatedExpiresAt), undefined);
  assert.equal(view.expiryProgress({ estimatedExpiresAt: entry.estimatedExpiresAt }, start), undefined);
  assert.equal(view.expiryProgress({ ...entry, estimatedExpiresAt: Infinity }, start), undefined);
  const long = { ...entry, estimatedTtlMinutes: 720, expiryBound: 'minimum', expiryScope: 'write' };
  const progress = view.expiryProgress(long, entry.estimatedExpiresAt - 1000);
  assert.equal(progress.label, '12时');
  assert.match(progress.description, /约剩 1秒.*新写入部分预计过期（不早于）/);
});

test('Shared cache labels distinguish absent data from a measured zero with no expiry', () => {
  assert.equal(view.message({}), undefined);
  assert.equal(view.message({ cacheUsage: { inputTokens: 50 } }).rows[0],
    '缓存命中 未提供 · 命中 未提供 / 输入 50 · 输出 未提供');
  assert.deepEqual(view.message({ cacheRequests: [{ inputTokens: 50, cachedInputTokens: 0, outputTokens: 0 }] }),
    { summary: '缓存命中 0%', rows: ['缓存命中 0% · 命中 0 / 输入 50 · 输出 0'] });
});

test('Shared cache labels use aggregate hits, detailed requests, and only a reported expiry', () => {
  const cacheUsage = { inputTokens: 300, cachedInputTokens: 180, steps: 1 };
  const display = view.message({ cacheUsage, cacheRequests: [
    { inputTokens: 200, cachedInputTokens: 180, outputTokens: 12, expiryBound: 'minimum',
      expiryScope: 'write', estimatedExpiresAt: Date.UTC(2027, 0, 1) },
    { inputTokens: 100, cachedInputTokens: 0, estimatedExpiresAt: Infinity },
  ] });
  assert.equal(display.summary, '2 次请求 · 缓存命中 60%');
  assert.match(display.rows[0], /新写入部分预计过期（不早于）/);
  assert.doesNotMatch(display.rows[1], /过期/);
  assert.equal(view.workflow(cacheUsage), '本次运行 · 1 步有缓存统计 · 输入 300 · 缓存命中 60%');
});
