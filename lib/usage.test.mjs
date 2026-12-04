/**
 * usage.test.mjs —— 日志解析与分桶聚合单测
 * 跑法：node --test lib/usage.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bucketStart, buildTrend, parseLog } from './usage.mjs';

const log = (over = {}) => ({
  started_at: '2026-12-04T00:10:00+08:00',
  model_service: { model_slug: 'a/one', model_name: '模型一' },
  final_cost: { unit: 'CNY', value: '0.5' },
  request_status: { value: 'success' },
  usage: {
    input_usage: {
      items: [{ usage_key: 'prompt_tokens', value: 100 }],
      detail_usage: [
        { usage_key: 'prompt_cache_hit_tokens', value: 80 },
        { usage_key: 'prompt_cache_miss_tokens', value: 20 },
      ],
    },
    output_usage: { items: [{ usage_key: 'completion_tokens', value: 10 }], detail_usage: [] },
  },
  ...over,
});

test('parseLog 抽出费用、输入、输出、缓存命中', () => {
  const r = parseLog(log());
  assert.equal(r.slug, 'a/one');
  assert.equal(r.cost, 0.5);
  assert.equal(r.input, 100);
  assert.equal(r.output, 10);
  assert.equal(r.cache, 80);
});

test('parseLog 缺字段时归零不抛错', () => {
  const r = parseLog({ started_at: '2026-12-04T00:00:00+08:00' });
  assert.equal(r.cost, 0);
  assert.equal(r.input, 0);
  assert.equal(r.output, 0);
  assert.equal(r.cache, 0);
  assert.equal(r.slug, 'unknown');
});

test('parseLog 没有 inputs 时用缓存命中 + 未命中兜底', () => {
  const r = parseLog(log({ usage: { input_usage: { items: [], detail_usage: [{ usage_key: 'prompt_cache_hit_tokens', value: 7 }] }, output_usage: { items: [] } } }));
  assert.equal(r.input, 7);
});

test('bucketStart 对齐到 12 小时边界', () => {
  const morning = bucketStart(Date.parse('2026-12-04T11:30:00+08:00'), 12);
  assert.equal(new Date(morning).getHours(), 0);
  const night = bucketStart(Date.parse('2026-12-04T13:05:00+08:00'), 12);
  assert.equal(new Date(night).getHours(), 12);
});

test('buildTrend 分成 28 个 6h 桶，费用进最后一桶', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const t = buildTrend([parseLog(log())], { bucketHours: 6, buckets: 28, endMs: end });
  assert.equal(t.labels.length, 28);
  assert.equal(t.overall.cost[27], 0.5);
  assert.equal(t.total.requests, 1);
});

test('token 按天聚合，落进当天那根柱', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const t = buildTrend([parseLog(log())], { bucketHours: 6, buckets: 28, endMs: end });
  const dayTotals = (arr) => arr.reduce((a, b) => a + b, 0);
  assert.equal(dayTotals(t.overallDays.input), 100);
  assert.equal(dayTotals(t.overallDays.cache), 80);
  assert.equal(t.barCenters.length, t.days);
});

test('只有每天第一个桶带日期标签', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const t = buildTrend([], { bucketHours: 6, buckets: 28, endMs: end });
  const withLabel = t.labels.filter(Boolean);
  // 窗口起点落在半天中间，所以首日没有 00:00 桶，标签数比天数少 1
  assert.equal(withLabel.length, t.days - 1);
  assert.match(withLabel[0], /^\d{1,2}\/\d{1,2}$/);
  assert.equal(t.labels.filter(Boolean).length + t.labels.filter((l) => !l).length, 28);
});

test('buildTrend 超窗记录被丢弃', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const old = parseLog(log({ started_at: '2026-11-01T00:00:00+08:00' }));
  const t = buildTrend([old], { bucketHours: 6, buckets: 28, endMs: end });
  assert.equal(t.total.requests, 0);
  assert.equal(t.models.length, 0);
});

test('每个模型的合计互不污染', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const a = parseLog(log());
  const b = parseLog(log({ model_service: { model_slug: 'b/two', model_name: '模型二' }, final_cost: { value: '0.25' } }));
  const t = buildTrend([a, b], { bucketHours: 6, buckets: 28, endMs: end });
  const bySlug = Object.fromEntries(t.models.map((m) => [m.slug, m.sub]));
  assert.equal(bySlug['a/one'].cost, 0.5);
  assert.equal(bySlug['b/two'].cost, 0.25);
  assert.equal(bySlug['b/two'].requests, 1);
  assert.equal(t.total.cost, 0.75);
});

test('模型按费用降序', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const logs = [
    parseLog(log({ model_service: { model_slug: 'cheap', model_name: 'cheap' }, final_cost: { value: '0.1' } })),
    parseLog(log({ model_service: { model_slug: 'pricey', model_name: 'pricey' }, final_cost: { value: '9' } })),
  ];
  const t = buildTrend(logs, { bucketHours: 6, buckets: 28, endMs: end });
  assert.deepEqual(t.models.map((m) => m.slug), ['pricey', 'cheap']);
});

test('bucketTimes 与 labels 同序，步长等于分桶宽度', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const t = buildTrend([], { bucketHours: 6, buckets: 28, endMs: end });
  assert.equal(t.bucketTimes.length, 28);
  for (let i = 1; i < t.bucketTimes.length; i++) {
    assert.equal(t.bucketTimes[i] - t.bucketTimes[i - 1], 6 * 3600 * 1000);
  }
  assert.equal(t.bucketTimes.at(-1), bucketStart(end, 6));
  assert.equal(t.start, t.bucketTimes[0]);
});

test('barDays 带当天 0 点，且与标签一致', () => {
  const end = Date.parse('2026-12-04T00:30:00+08:00');
  const t = buildTrend([], { bucketHours: 6, buckets: 28, endMs: end });
  assert.equal(t.barDays.length, t.days);
  for (const d of t.barDays) {
    const date = new Date(d.start);
    assert.equal(date.getHours(), 0);
    assert.equal(date.getMinutes(), 0);
    assert.equal(d.label, `${date.getMonth() + 1}/${date.getDate()}`);
  }
});

test('barCenters 落在所属天的桶区间内', () => {
  const end = Date.parse('2026-12-05T12:10:00+08:00');
  const t = buildTrend([], { bucketHours: 6, buckets: 28, endMs: end });
  t.barDays.forEach((d, i) => {
    const next = t.barDays[i + 1];
    assert.ok(d.center >= 0 && d.center <= 27);
    if (next) assert.ok(d.center < next.center);
  });
});
