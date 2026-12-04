/**
 * usage.mjs —— 调用日志取数与分桶聚合
 *
 * 数据源：/portal/api/v1/accounts/{id}/request-logs
 *   ?start=&end=&timezone=Asia/Shanghai&page=&page_size=（page_size 上限 200）
 * 每条记录带 started_at / model_service / final_cost / usage（输入·输出·缓存命中）。
 */
import { apiGet } from './account.mjs';

const PAGE_SIZE = 200;
const MAX_PAGES = 60;
const FETCH_CONCURRENCY = 4;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const sumItems = (usage) => (usage?.items ?? []).reduce((acc, it) => acc + num(it.value), 0);
const findDetail = (usage, key) =>
  num((usage?.detail_usage ?? []).find((it) => it.usage_key === key || it.type === key)?.value);

/** 单条日志 → 聚合需要的最小字段。 */
export function parseLog(item) {
  const u = item.usage ?? {};
  const cacheHit = findDetail(u.input_usage, 'prompt_cache_hit_tokens');
  const cacheMiss = findDetail(u.input_usage, 'prompt_cache_miss_tokens');
  const input = sumItems(u.input_usage) || cacheHit + cacheMiss;
  return {
    at: Date.parse(item.started_at),
    slug: item.model_service?.model_slug ?? 'unknown',
    name: item.model_service?.model_name ?? '未知模型',
    cost: num(item.final_cost?.value),
    input,
    output: sumItems(u.output_usage),
    cache: cacheHit,
    status: item.request_status?.value ?? 'unknown',
  };
}

/** 把时间对齐到本地 bucketHours 边界。 */
export function bucketStart(ms, bucketHours) {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  d.setHours(Math.floor(d.getHours() / bucketHours) * bucketHours);
  return d.getTime();
}

const dayLabel = (ms) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/**
 * 逐条日志 → 分桶序列。
 * 费用按 bucketHours（默认 6h）分桶，token 按整天聚合（barDays），两层分别返回。
 * @returns {{bucketHours:number,buckets:number,labels:string[],bucketTimes:number[],barCenters:number[],total:object,overall:object,models:Array}}
 */
export function buildTrend(logs, { bucketHours = 6, buckets = 28, endMs = Date.now() } = {}) {
  const step = bucketHours * 3600 * 1000;
  const dayStep = 24 * 3600 * 1000;
  const last = bucketStart(endMs, bucketHours);
  const first = last - (buckets - 1) * step;

  // 每天一个柱子：先算出 28 个桶里哪些是「天起点」，记录那天的中心桶坐标
  const days = [];
  const dayIndex = new Map();
  const labels = [];
  const bucketTimes = [];
  for (let i = 0; i < buckets; i++) {
    const t = first + i * step;
    const dayStart = bucketStart(t, 24);
    bucketTimes.push(t);
    labels.push(dayStart === t ? dayLabel(t) : '');
    if (!dayIndex.has(dayStart)) {
      dayIndex.set(dayStart, days.length);
      days.push({ start: dayStart, first: i });
    }
  }
  const barCenters = days.map((d, i) => {
    const next = days[i + 1]?.first ?? buckets;
    return (d.first + next - 1) / 2;
  });
  /** 柱子的时间轴信息：每根柱一天，带自己的日期标签、当天 0 点与桶坐标中心。 */
  const barDays = days.map((d, i) => ({ label: dayLabel(d.start), start: d.start, center: barCenters[i] }));

  const blankSeries = () => ({
    cost: new Array(buckets).fill(0),
    requests: new Array(buckets).fill(0),
  });
  const blankDays = () => ({
    input: new Array(days.length).fill(0),
    output: new Array(days.length).fill(0),
    cache: new Array(days.length).fill(0),
    requests: new Array(days.length).fill(0),
  });

  const total = { cost: 0, input: 0, output: 0, cache: 0, requests: 0 };
  const overall = blankSeries();
  const overallDays = blankDays();
  const byModel = new Map();

  for (const row of logs) {
    if (!Number.isFinite(row.at)) continue;
    const idx = Math.round((bucketStart(row.at, bucketHours) - first) / step);
    if (idx < 0 || idx >= buckets) continue;
    const dIdx = dayIndex.get(bucketStart(row.at, 24));
    if (dIdx == null) continue;

    if (!byModel.has(row.slug)) {
      byModel.set(row.slug, {
        slug: row.slug,
        name: row.name,
        ...blankSeries(),
        days: blankDays(),
        sum: { cost: 0, input: 0, output: 0, cache: 0, requests: 0 },
      });
    }
    const m = byModel.get(row.slug);
    m.cost[idx] += row.cost;
    m.requests[idx] += 1;
    overall.cost[idx] += row.cost;
    overall.requests[idx] += 1;
    for (const key of ['input', 'output', 'cache']) {
      m.days[key][dIdx] += row[key];
      overallDays[key][dIdx] += row[key];
      m.sum[key] += row[key];
      total[key] += row[key];
    }
    m.days.requests[dIdx] += 1;
    overallDays.requests[dIdx] += 1;
    m.sum.cost += row.cost;
    m.sum.requests += 1;
    total.cost += row.cost;
    total.requests += 1;
  }

  const models = [...byModel.values()]
    .map((m) => ({ ...m, sub: m.sum }))
    .sort((a, b) => b.sub.cost - a.sub.cost || b.sub.input - a.sub.input);

  return {
    bucketHours,
    buckets,
    start: first,
    end: last + step,
    labels,
    bucketTimes,
    barCenters,
    barDays,
    days: days.length,
    overall,
    overallDays,
    total,
    models,
  };
}

async function getPage(cookie, accountId, params, page) {
  const qs = new URLSearchParams({ ...params, page: String(page), page_size: String(PAGE_SIZE) });
  const r = await apiGet(cookie, `/portal/api/v1/accounts/${encodeURIComponent(accountId)}/request-logs?${qs}`);
  if (r.status === 401) return { expired: true, items: [], total: 0 };
  if (!r.ok) throw new Error(`调用日志接口 ${r.status}`);
  const d = r.body?.data ?? r.body ?? {};
  return { expired: false, items: d.items ?? [], total: num(d.total) };
}

/**
 * 拉取区间内的全部调用日志（分页并发，页数有上限）。
 * @returns {Promise<{expired:boolean, items:object[], total:number, truncated:boolean}>}
 */
export async function fetchLogs(cookie, { accountId, startMs, endMs, maxPages = MAX_PAGES } = {}) {
  const params = {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    timezone: 'Asia/Shanghai',
  };
  const first = await getPage(cookie, accountId, params, 1);
  if (first.expired) return { expired: true, items: [], total: 0, truncated: false };
  if (!first.total) return { expired: false, items: first.items, total: first.items.length, truncated: false };

  const pages = Math.min(maxPages, Math.ceil(first.total / PAGE_SIZE));
  const out = [...first.items];
  const queue = Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2);

  const worker = async () => {
    while (queue.length) {
      const page = queue.shift();
      try {
        const r = await getPage(cookie, accountId, params, page);
        out.push(...r.items);
      } catch {
        /* 单页失败不拖垮整体 */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, queue.length) }, worker));

  return {
    expired: false,
    items: out,
    total: first.total,
    truncated: pages * PAGE_SIZE < first.total,
  };
}
