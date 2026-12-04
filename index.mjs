/**
 * dsh-tokenplus-connect —— TokenPlus 免费模型自动接入 + 最便宜上游自动选择（Host 半）
 *
 * Copyright (C) 2026 dsh-tokenplus-connect contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 * 本文件是自由软件，按 GNU 通用公共许可证第 3 版（或更高版本）发布，不含任何担保；
 * 完整条款见仓库根目录 LICENSE。
 *
 * 数据源：https://www.tokenplus.cn/api/v1/models（免鉴权，页面同源接口）
 * 写入点：settings 服务写 llm-pi-ai 命名空间下 providers.tokenplus.models
 *         每个模型的 compat.openRouterRouting.only 钉到最便宜上游
 *
 * 触发：apply 后 15s 首次，之后按配置的 refreshHours（默认 2h）自排程；
 *       改间隔后立即按新间隔重排，无需重启。
 *
 * 分层：lib/pricing.mjs 只放纯函数（可单测）；本文件负责 IO、调度、HTTP。
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

import {
  DEFAULT_CONTEXT,
  DEFAULT_MAX_TOKENS,
  DEFAULT_LEVELS,
  baseId,
  catalogEntry,
  decideLevels,
  deriveModel,
  effortsFor,
  isChatModel,
  isFree,
  levelsOf,
  looksFree,
  makeCatalogIndex,
  maskKey,
  pickBestOffer,
  priceOf,
} from './lib/pricing.mjs';
import { fetchAccount, login as loginAccount } from './lib/account.mjs';
import { buildTrend, fetchLogs, parseLog } from './lib/usage.mjs';

export const name = 'dsh-tokenplus-connect';
export const inject = ['settings'];

/**
 * TokenPlus 站点的固定契约，站点改版时调整。
 */
const PROVIDER = 'tokenplus';
const NS = 'llm-pi-ai';
const API = 'https://www.tokenplus.cn/api/v1/models';
const CHAT_API = 'https://api.tokenplus.cn/v1/chat/completions';
const CREDENTIALS_NAME = '.credentials.yaml';

const PATHS = {
  status: '/tokenplus-price/status',
  refresh: '/tokenplus-price/refresh',
  settings: '/tokenplus-price/settings',
  model: '/tokenplus-price/model',
  search: '/tokenplus-price/search',
  login: '/tokenplus-price/login',
  logout: '/tokenplus-price/logout',
  account: '/tokenplus-price/account',
  trend: '/tokenplus-price/trend',
};

/** 环境常量。 */
const FETCH_TIMEOUT_MS = 20000;
const PROBE_TIMEOUT_MS = 60000;
const PROBE_MAX_TOKENS = 64;
const PROBE_CONCURRENCY = 3;
const CATALOG_PAGE_SIZE = 200;
const CATALOG_TTL_MS = 24 * 3600 * 1000;
const SEARCH_LIMIT = 30;
const FIRST_RUN_DELAY_MS = 15000;
const FREE_LIMIT_DEFAULT = 20;
const LOG_NAME = 'tokenplus-price.log';
const SNAPSHOT_NAME = 'tokenplus-price.json';
const CONFIG_NAME = 'tokenplus-price.config.json';

const DEFAULTS = {
  autoAddFree: true,
  refreshHours: 2,
  freeLimit: FREE_LIMIT_DEFAULT,
  probeTtlDays: 7,
};

const state = {
  running: false,
  lastRunAt: null,
  lastDurationMs: null,
  error: null,
  table: [],
  catalog: [],
  catalogAt: 0,
  catalogSize: 0,
};

/** 设置变更后重排定时器，由 apply 注册。 */
let rearm = null;

function log(msg) {
  try {
    const p = join(homedir(), '.dsh', LOG_NAME);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {
    /* 日志失败不影响主流程 */
  }
}

const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');
const snapshotPath = () => join(dshHome(), SNAPSHOT_NAME);
const configPath = () => join(dshHome(), CONFIG_NAME);

function readJsonFile(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

const readSnapshot = () => readJsonFile(snapshotPath(), null);
/** 一轮 run 只读一次配置。 */
const readUserConfig = () => readJsonFile(configPath(), {});

function writeSnapshot(s) {
  try {
    writeFileSync(snapshotPath(), JSON.stringify(s, null, 2));
  } catch (err) {
    log(`snapshot write failed: ${err?.message}`);
  }
}

function writeUserConfig(next) {
  writeFileSync(configPath(), JSON.stringify(next, null, 2));
}

/** 取 TokenPlus key：插件配置 → 环境变量 → DSH 凭据文件；同时报出来源。 */
function resolveApiKey(cfg) {
  const own = (cfg ?? readUserConfig()).apiKey;
  if (own) return { key: String(own), source: 'config' };
  if (process.env.TOKENPLUS_API_KEY) return { key: process.env.TOKENPLUS_API_KEY, source: 'env' };
  try {
    const raw = readFileSync(join(homedir(), '.dsh', CREDENTIALS_NAME), 'utf8');
    const m = raw.match(/^\s*TOKENPLUS_API_KEY\s*:\s*(\S+)/m);
    if (m) return { key: m[1].replace(/^["']|["']$/g, ''), source: 'credentials' };
  } catch {
  }
  return { key: null, source: null };
}

async function fetchJson(url, init) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/json', 'user-agent': 'dsh-tokenplus-connect/0.2' },
    ...init,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function fetchCatalog() {
  const data = await fetchJson(`${API}?page_size=${CATALOG_PAGE_SIZE}`);
  const items = data?.data?.items;
  if (!Array.isArray(items)) throw new Error('目录结构异常：data.items 缺失');
  return items;
}

/** 目录缓存：空或过期就重拉，避免搜到已下线的模型。 */
async function chatCatalog(force = false) {
  if (!force && state.catalog.length > 0 && Date.now() - state.catalogAt < CATALOG_TTL_MS) {
    return state.catalog;
  }
  const items = await fetchCatalog();
  state.catalogSize = items.length;
  state.catalog = items.filter(isChatModel).map(catalogEntry);
  state.catalogAt = Date.now();
  return state.catalog;
}

async function fetchProviderView(slug) {
  const data = await fetchJson(`${API}?page_size=${CATALOG_PAGE_SIZE}&provider_slug=${encodeURIComponent(slug)}`);
  const items = data?.data?.items;
  if (!Array.isArray(items)) return new Map();
  return new Map(items.map((it) => [String(it.model_slug), it]));
}

function rowModels(row) {
  return row?.value?.providers?.[PROVIDER]?.models ?? [];
}

function findRow(settings) {
  const row = settings.describe().find((r) => String(r.ns) === NS);
  if (!row) throw new Error(`找不到 ${NS} 命名空间`);
  return row;
}

/** 按渠道拉该模型的分服务商真实报价。 */
async function fetchChannelOffers(item) {
  const sid = String(item?.model_service_id ?? '');
  if (!sid) return [];
  const data = await fetchJson(`${API}/${sid}/pricing`);
  const channels = data?.data?.channels;
  if (!Array.isArray(channels)) return [];
  // 渠道名是中文显示名，路由要 provider_slug，两边用 providers 表对照
  const nameToSlug = new Map(
    (item.providers ?? []).map((p) => [String(p.provider_name ?? ''), String(p.provider_slug)]),
  );
  const offers = [];
  for (const c of channels) {
    const { input, output } = priceOf(c);
    if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
    const slug = nameToSlug.get(String(c.channel_name ?? '')) ?? String(c.channel_slug ?? '');
    if (!slug) continue;
    offers.push({ slug, name: String(c.channel_name ?? slug), input, output });
  }
  return offers;
}

/** 渠道接口不可用时的兜底：逐个上游视图取平台价。 */
async function fallbackOffers(item, id, providersSeen) {
  const slugs = Array.isArray(item?.providers) && item.providers.length > 0
    ? [...new Set(item.providers.map((p) => String(p.provider_slug)).filter(Boolean))]
    : providersSeen.slice(0, 6);
  const offers = [];
  for (const slug of slugs) {
    try {
      const m = await fetchProviderView(slug);
      const hit =
        m.get(id) ?? m.get(`${id}:free`) ?? m.get(baseId(id)) ?? m.get(`${baseId(id)}:free`);
      if (!hit) continue;
      const price = priceOf(hit);
      if (!Number.isFinite(price.input) || !Number.isFinite(price.output)) continue;
      offers.push({ slug, name: slug, ...price });
    } catch (err) {
      log(`provider ${slug} failed: ${err?.message}`);
    }
  }
  return offers;
}

/** 对给定模型列表比价，返回每个模型的当前/最优上游。 */
async function compare(models, index, providersSeen) {
  const table = [];
  for (const model of models) {
    const id = String(model.id);
    const item = index.find(id);

    let offers = [];
    try {
      offers = await fetchChannelOffers(item);
    } catch (err) {
      log(`channel pricing failed for ${id}: ${err?.message}`);
    }
    if (offers.length === 0) offers = await fallbackOffers(item, id, providersSeen);

    const provNames = new Map(
      (item?.providers ?? []).map((p) => [String(p.provider_slug), String(p.provider_name ?? p.provider_slug)]),
    );
    const meta = {
      name: model.name ?? id,
      levels: levelsOf(model.reasoningEfforts),
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null,
      input: model.input ?? ['text'],
      supports: item ? deriveModel(item).supports : { reasoning: false, effort: false, tools: false, vision: false },
    };
    const current = model.compat?.openRouterRouting?.only?.[0] ?? null;

    if (offers.length === 0) {
      table.push({
        id,
        current,
        currentName: current ? (provNames.get(current) ?? current) : null,
        best: null,
        note: '无报价',
        providers: [],
        ...meta,
      });
      continue;
    }

    const { sorted, best, currentOffer } = pickBestOffer(offers, current);
    table.push({
      id,
      current,
      currentName: currentOffer?.name ?? (current ? (provNames.get(current) ?? current) : null),
      best: best.slug,
      bestName: best.name,
      bestInput: best.input,
      bestOutput: best.output,
      currentInput: currentOffer?.input ?? null,
      currentOutput: currentOffer?.output ?? null,
      candidates: sorted.length,
      providers: sorted.map((o) => ({ slug: o.slug, input: o.input, output: o.output })),
      ...meta,
    });
  }
  return table;
}

/**
 * 实际请求一次，判断是否产出思考。
 * 同一模型可能因上游不同而表现不一致，
 * 未观察到时重试一次；失败返回 null。
 */
async function probeModel(id, key) {
  const once = async () => {
    const res = await fetch(CHAT_API, {
      method: 'POST',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: id,
        messages: [{ role: 'user', content: '17*23=? 只回数字' }],
        max_tokens: PROBE_MAX_TOKENS,
        stream: false,
        reasoning_effort: 'low',
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const tokens = Number(j?.usage?.completion_tokens_details?.reasoning_tokens ?? 0);
    const trace = j?.choices?.[0]?.message?.reasoning_content;
    return tokens > 0 || (typeof trace === 'string' && trace.length > 0);
  };
  try {
    let thinks = await once();
    if (!thinks) thinks = await once();
    return { thinks, at: Date.now() };
  } catch (err) {
    log(`probe ${id} failed: ${err?.message}`);
    return null;
  }
}

function cachedProbe(cfg, id) {
  const p = (cfg.probes ?? {})[id];
  // 旧版缓存没有 thinks 字段，判不出来就重新探一次
  if (!p || typeof p.thinks !== 'boolean' || !Number.isFinite(Number(p.at))) return null;
  const ttlDays = Number(cfg.probeTtlDays ?? DEFAULTS.probeTtlDays);
  if (Date.now() - Number(p.at) > Math.max(1, ttlDays) * 24 * 3600 * 1000) return null;
  return p;
}

/** 并发受限的 map。 */
async function mapLimit(items, limit, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

/**
 * 去重：同一模型的 :free 变体只保留首条，
 * 并折叠重复的「（免费）」后缀。
 */
function dedupeModels(current) {
  const byBase = new Map();
  const renamed = [];
  const dropped = [];
  for (const m of current) {
    const name = String(m.name ?? '').replace(/(（免费）){2,}/g, '（免费）');
    if (name !== m.name) renamed.push(String(m.id));
    const entry = { ...m, name };
    const seen = byBase.get(baseId(m.id));
    if (seen) {
      for (const [k, v] of Object.entries(entry)) if (seen[k] === undefined) seen[k] = v;
      dropped.push(String(m.id));
      continue;
    }
    byBase.set(baseId(m.id), entry);
  }
  return { byBase, renamed, dropped };
}

/** 免费模型：价 0 且可对话；已在列表里就不重复加。返回本轮新增的 id。 */
function addFreeModels(catalog, byBase, removed, freeLimit) {
  const added = [];
  const free = catalog
    .filter((c) => isChatModel(c) && isFree(c))
    .slice(0, freeLimit)
    .map(catalogEntry);
  for (const f of free) {
    const key = baseId(f.id);
    if (byBase.has(key) || removed.has(f.id) || removed.has(key)) continue;
    byBase.set(key, {
      id: f.id,
      name: looksFree(f.name) ? f.name : `${f.name}（免费）`,
      contextWindow: f.contextWindow,
      maxTokens: f.maxTokens,
      input: f.input,
    });
    added.push(f.id);
  }
  return added;
}

/** 探测缺档位的模型，结果并入 cfg.probes（调用方决定何时落盘）。 */
async function probeMissing(models, supportsOf, cfg, key) {
  const probes = new Map();
  let dirty = false;
  const need = models.map((m) => String(m.id)).filter((id) => !supportsOf(id)?.reasoning && key);
  await mapLimit(need, PROBE_CONCURRENCY, async (id) => {
    const hit = cachedProbe(cfg, id);
    if (hit) {
      probes.set(id, hit);
      return;
    }
    const p = await probeModel(id, key);
    if (!p) return;
    probes.set(id, p);
    cfg.probes = { ...(cfg.probes ?? {}), [id]: p };
    dirty = true;
  });
  return { probes, dirty };
}

/** 按 decideLevels 的结论改写每个模型的 reasoningEfforts，返回真正变动的 id。 */
function applyLevels(models, supportsOf, probes, levelPrefs) {
  const changed = [];
  for (const m of models) {
    const mid = String(m.id);
    const levels = decideLevels(mid, supportsOf(mid), probes.get(mid) ?? null, levelPrefs);
    if (levels === undefined) continue; // 探测失败：不动现有字段
    const efforts = levels ? effortsFor(levels) : null;
    const before = JSON.stringify(m.reasoningEfforts ?? null);
    if (efforts) m.reasoningEfforts = efforts;
    else delete m.reasoningEfforts;
    if ((efforts ? JSON.stringify(efforts) : 'null') !== before) changed.push(mid);
  }
  return changed;
}

/** 回写最便宜上游（手动指定的模型跳过），返回改动列表。 */
function repinAll(nextModels, table, manualPins) {
  const repinned = [];
  for (const t of table) {
    if (!t.best || manualPins[t.id]) continue;
    const m = nextModels.find((x) => String(x.id) === t.id);
    if (!m) continue;
    const only = m.compat?.openRouterRouting?.only;
    if (Array.isArray(only) && only.length === 1 && only[0] === t.best) continue;
    m.compat = { ...(m.compat ?? {}), openRouterRouting: { only: [t.best], allow_fallbacks: false } };
    repinned.push({ id: t.id, from: t.current, to: t.best });
  }
  return repinned;
}

async function run(ctx, patchConfig) {
  const settings = ctx.get('settings');
  if (state.running) return { skipped: 'running' };
  const cfg = readUserConfig();
  const autoAddFree = cfg.autoAddFree ?? patchConfig.autoAddFree ?? DEFAULTS.autoAddFree;
  const freeLimit = Number(cfg.freeLimit ?? patchConfig.freeLimit ?? DEFAULTS.freeLimit);
  const removed = new Set(cfg.removed ?? []);

  state.running = true;
  const started = Date.now();
  try {
    const current = rowModels(findRow(settings));
    const catalog = await fetchCatalog();
    state.catalogSize = catalog.length;
    const index = makeCatalogIndex(catalog);
    const supportsOf = (id) => {
      const item = index.find(id);
      return item ? deriveModel(item).supports : null;
    };
    const providersSeen = [...new Set(catalog.flatMap((c) => (c.providers ?? []).map((p) => String(p.provider_slug))))];

    const { byBase, renamed, dropped } = dedupeModels(current);
    const added = autoAddFree ? addFreeModels(catalog, byBase, removed, freeLimit) : [];
    const nextModels = [...byBase.values()];

    const key = resolveApiKey(cfg).key;
    const { probes, dirty: probesDirty } = await probeMissing(nextModels, supportsOf, cfg, key);
    const upgraded = applyLevels(nextModels, supportsOf, probes, cfg.levelPrefs ?? {});
    if (probesDirty) {
      try {
        writeUserConfig(cfg); // 探测结果攒完一次落盘，不再每个模型写一次
      } catch (err) {
        log(`probe cache write failed: ${err?.message}`);
      }
    }

    const table = await compare(nextModels, index, providersSeen);
    const repinned = repinAll(nextModels, table, cfg.manualPins ?? {});

    // 表里的 current 取自写前状态：本轮刚改钉的，下一次刷新才显示新值
    const changed = added.length + repinned.length + renamed.length + upgraded.length + dropped.length > 0;
    if (changed) {
      await settings.mutate(NS, [{ op: 'set', path: ['providers', PROVIDER, 'models'], value: nextModels }]);
      log(
        `mutate ok: +${added.length} free, ${repinned.length} repinned, ${upgraded.length} levels, ` +
          `${renamed.length} renamed, ${dropped.length} deduped`,
      );
    } else {
      log('no change');
    }

    Object.assign(state, {
      lastRunAt: new Date().toISOString(),
      lastDurationMs: Date.now() - started,
      error: null,
      table,
    });
    writeSnapshot({ lastRunAt: state.lastRunAt, lastDurationMs: state.lastDurationMs, table });
    return { ok: true, added: added.length, repinned: repinned.length };
  } catch (err) {
    state.error = String(err?.message ?? err);
    state.lastRunAt = new Date().toISOString();
    state.lastDurationMs = Date.now() - started;
    log(`run failed: ${state.error}`);
    return { ok: false, error: state.error };
  } finally {
    state.running = false;
  }
}

/** 按关键字在上游目录里搜索。 */
async function searchCatalog(q) {
  const list = await chatCatalog();
  const key = String(q ?? '').trim().toLowerCase();
  if (!key) return list.slice(0, SEARCH_LIMIT);
  return list
    .filter((m) => m.id.toLowerCase().includes(key) || String(m.name).toLowerCase().includes(key))
    .slice(0, SEARCH_LIMIT);
}

/** 手工编辑、新增或删除一个模型条目；改完立刻跑一轮，让表格与钉价跟上。 */
async function upsertModel(ctx, body) {
  const settings = ctx.get('settings');
  if (!settings) throw new Error('settings 服务不可用');
  const current = rowModels(findRow(settings));
  const id = String(body?.id ?? '').trim();
  if (!id) throw new Error('缺少模型 ID');
  const cfg = readUserConfig();
  const removed = new Set(cfg.removed ?? []);
  const levelPrefs = { ...(cfg.levelPrefs ?? {}) };
  const pins = { ...(cfg.manualPins ?? {}) };

  if (body.remove === true) {
    const rest = current.filter((m) => String(m.id) !== id);
    if (rest.length === current.length) return { ok: true, removed: false, note: '不存在' };
    await settings.mutate(NS, [{ op: 'set', path: ['providers', PROVIDER, 'models'], value: rest }]);
    // 记入 removed，自动添加时跳过
    removed.add(id);
    delete levelPrefs[id];
    delete pins[id];
    writeUserConfig({ ...cfg, removed: [...removed], levelPrefs, manualPins: pins });
    await run(ctx, {});
    return { ok: true, removed: true, id };
  }

  const idx = current.findIndex((m) => String(m.id) === id);
  const base =
    idx >= 0
      ? { ...current[idx] }
      : { id, name: id, contextWindow: DEFAULT_CONTEXT, maxTokens: DEFAULT_MAX_TOKENS, input: ['text'] };

  // 从上游目录直接取参数（搜索后点「加入」走这条）
  if (body.deriveFromCatalog === true) {
    const item = (await fetchCatalog()).find((c) => String(c.model_slug) === id);
    if (item) {
      const d = deriveModel(item);
      base.name = String(item.model_name ?? item.model_slug);
      base.contextWindow = d.contextWindow;
      base.maxTokens = d.maxTokens;
      base.input = d.input;
      if (d.supports.reasoning) base.reasoningEfforts = effortsFor(DEFAULT_LEVELS);
    }
  }

  if (typeof body.name === 'string' && body.name.trim()) base.name = body.name.trim();
  if (Number.isFinite(Number(body.contextWindow)) && Number(body.contextWindow) > 0) {
    base.contextWindow = Math.floor(Number(body.contextWindow));
  }
  if (Number.isFinite(Number(body.maxTokens)) && Number(body.maxTokens) > 0) {
    base.maxTokens = Math.floor(Number(body.maxTokens));
  }
  if (Array.isArray(body.input) && body.input.length > 0) {
    base.input = body.input.filter((x) => x === 'text' || x === 'image');
  }
  if (Array.isArray(body.reasoningLevels)) {
    const efforts = effortsFor(body.reasoningLevels);
    if (efforts) base.reasoningEfforts = efforts;
    else delete base.reasoningEfforts;
    // 空数组同样落盘
    levelPrefs[id] = body.reasoningLevels;
  }

  // 指定上游服务商：'auto' 交回自动最低价，其它值写死该 slug
  if (typeof body.provider === 'string') {
    if (body.provider === 'auto') {
      delete pins[id];
      if (base.compat) {
        const c = { ...base.compat };
        delete c.openRouterRouting;
        if (Object.keys(c).length === 0) delete base.compat;
        else base.compat = c;
      }
    } else {
      pins[id] = body.provider;
      base.compat = { ...(base.compat ?? {}), openRouterRouting: { only: [body.provider], allow_fallbacks: false } };
    }
  }

  // 加回时从 removed 中移除
  removed.delete(id);
  writeUserConfig({ ...cfg, removed: [...removed], levelPrefs, manualPins: pins });

  const next = idx >= 0 ? current.map((m, i) => (i === idx ? base : m)) : [...current, base];
  await settings.mutate(NS, [{ op: 'set', path: ['providers', PROVIDER, 'models'], value: next }]);
  log(`upsert ok: ${id} (${idx >= 0 ? 'update' : 'insert'})`);
  await run(ctx, {});
  return { ok: true, id, created: idx < 0, levels: levelsOf(base.reasoningEfforts) };
}

function settingsView(cfg) {
  const u = cfg ?? readUserConfig();
  const { key, source } = resolveApiKey(u);
  return {
    keyConfigured: Boolean(key),
    keyMasked: maskKey(key),
    /** 已配置的 Key 回填输入框。 */
    keyPlain: key ?? '',
    keySource: source,
    autoAddFree: u.autoAddFree ?? DEFAULTS.autoAddFree,
    refreshHours: Number(u.refreshHours ?? DEFAULTS.refreshHours),
  };
}

function publicStatus() {
  const cfg = readUserConfig();
  const pins = cfg.manualPins ?? {};
  // 叠加最新手动钉状态
  const table = (state.table ?? []).map((t) => ({ ...t, manual: Boolean(pins[t.id]) }));
  return {
    ok: true,
    running: state.running,
    lastRunAt: state.lastRunAt,
    lastDurationMs: state.lastDurationMs,
    error: state.error,
    catalogSize: state.catalogSize,
    table,
    catalog: state.catalog,
    settings: settingsView(cfg),
    account: accountView(cfg),
  };
}

// ---------------------------------------------------------------- 账户（余额/账单）

/**
 * 登录态放在 config（accountCookie），取到的余额/账单缓存在 accountData，
 * 重启后沿用上次数据，过期后提示重新登录。
 */
const accountState = {
  phase: 'idle', // idle | waiting | ready | expired | error
  error: null,
  at: 0,
  data: null,
  accountId: null,
  running: false,
};

function accountView(cfg) {
  const u = cfg ?? readUserConfig();
  return {
    phase: accountState.running ? 'waiting' : accountState.phase,
    loggedIn: Boolean(u.accountCookie) && accountState.phase !== 'expired',
    error: accountState.error,
    at: accountState.at || u.accountAt || null,
    balance: accountState.data?.balance ?? null,
    bills: accountState.data?.bills ?? [],
    accountName: accountState.data?.accountName ?? null,
    trend: trendView(),
  };
}

// ------------------------------------------------------------ 用量趋势（6h 分桶）

/** 图表参数：6h 一桶，默认 28 桶（7 天）。 */
const TREND = { hours: 6, buckets: 28, ttlMs: 10 * 60 * 1000 };

const trendState = { at: 0, data: null, loading: false, error: null };

function trendView() {
  return {
    loading: trendState.loading,
    error: trendState.error,
    at: trendState.at || null,
    data: trendState.data,
  };
}

/** 拉调用日志并聚合成 6h 分桶；TTL 内直接复用，并发只跑一份。 */
async function loadTrend(cookie, { force = false } = {}) {
  if (trendState.loading) return;
  if (!force && trendState.data && Date.now() - trendState.at < TREND.ttlMs) return;
  if (!accountState.accountId) {
    trendState.error = '拿不到账户 ID';
    return;
  }
  trendState.loading = true;
  trendState.error = null;
  try {
    const endMs = Date.now();
    const startMs = endMs - TREND.buckets * TREND.hours * 3600 * 1000;
    const res = await fetchLogs(cookie, { accountId: accountState.accountId, startMs, endMs });
    if (res.expired) {
      trendState.error = '登录已过期';
      return;
    }
    const logs = res.items.map(parseLog);
    trendState.data = {
      ...buildTrend(logs, { bucketHours: TREND.hours, buckets: TREND.buckets, endMs }),
      truncated: res.truncated,
    };
    trendState.at = Date.now();
    log(`trend: ${logs.length}/${res.total} 条日志，${TREND.buckets} 桶`);
  } catch (err) {
    trendState.error = String(err?.message ?? err);
    log(`trend failed: ${trendState.error}`);
  } finally {
    trendState.loading = false;
  }
}


function persistAccount(patch) {
  try {
    writeUserConfig({ ...readUserConfig(), ...patch });
  } catch (err) {
    log(`account config write failed: ${err?.message}`);
  }
}

/** 拉一次余额/账单；Cookie 失效就翻成 expired，让界面提示重新登录。 */
async function loadAccount(cookie) {
  const res = await fetchAccount(cookie, { log });
  if (res.expired) {
    accountState.phase = 'expired';
    accountState.error = '登录已过期，请重新登录';
    accountState.data = null;
    persistAccount({ accountCookie: undefined, accountAt: Date.now() });
    return;
  }
  accountState.phase = 'ready';
  accountState.error = null;
  accountState.accountId = res.accountId ?? accountState.accountId;
  accountState.data = { balance: res.balance, bills: res.bills, accountName: res.accountName };
  accountState.at = Date.now();
  persistAccount({ accountAt: accountState.at });
  log(`account: 余额=${res.balance?.available ?? '?'} 月度账单=${res.bills.length} 条`);
  void loadTrend(cookie);
}

/** 启动弹窗登录；不阻塞 HTTP，界面靠轮询看 phase。 */
function startLogin() {
  if (accountState.running) return { phase: 'waiting' };
  accountState.running = true;
  accountState.phase = 'waiting';
  accountState.error = null;
  void (async () => {
    try {
      const cookie = await loginAccount({ log });
      persistAccount({ accountCookie: cookie, accountAt: Date.now() });
      await loadAccount(cookie);
    } catch (err) {
      accountState.phase = 'error';
      accountState.error = String(err?.message ?? err);
      log(`account login failed: ${accountState.error}`);
    } finally {
      accountState.running = false;
    }
  })();
  return { phase: 'waiting' };
}

function logoutAccount() {
  accountState.phase = 'idle';
  accountState.error = null;
  accountState.data = null;
  accountState.accountId = null;
  accountState.at = 0;
  trendState.at = 0;
  trendState.data = null;
  trendState.error = null;
  persistAccount({ accountCookie: undefined, accountAt: undefined });
  return { ok: true };
}


function sendJson(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

/** 统一的请求体解析与错误响应。 */
function handler(fn, { method = 'POST' } = {}) {
  return async (req, res) => {
    if (method && req.method !== method) return sendJson(res, 405, { ok: false, error: `${method} only` });
    let body = {};
    if (method === 'POST') {
      try {
        body = await readJson(req);
      } catch {
        return sendJson(res, 400, { ok: false, error: 'body 不是合法 JSON' });
      }
    }
    try {
      return sendJson(res, 200, { ...(await fn(body, req)), status: publicStatus() });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) });
    }
  };
}

/** 设置写入口：只接受白名单字段，落盘后按需重排定时器。 */
function saveSettings(body) {
  const next = { ...readUserConfig() };
  if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') next.apiKey = body.apiKey.trim();
  if (body.clearKey === true) delete next.apiKey;
  if (typeof body.autoAddFree === 'boolean') next.autoAddFree = body.autoAddFree;
  if (Number.isFinite(Number(body.refreshHours))) next.refreshHours = Math.max(1, Number(body.refreshHours));
  try {
    writeUserConfig(next);
  } catch (err) {
    throw new Error(`写入失败：${err?.message}`);
  }
  if (Number.isFinite(Number(body.refreshHours))) rearm?.();
  return { ok: true, settings: settingsView(next) };
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config ?? {}) };
  log('apply: start');

  const snap = readSnapshot();
  if (snap) {
    state.lastRunAt = snap.lastRunAt ?? null;
    state.lastDurationMs = snap.lastDurationMs ?? null;
    state.table = snap.table ?? [];
  }

  ctx.effect(() => {
    let alive = true;
    let timer;
    const intervalMs = () =>
      Math.max(1, Number(readUserConfig().refreshHours ?? cfg.refreshHours ?? DEFAULTS.refreshHours)) * 3600 * 1000;
    const arm = (ms) => {
      if (!alive) return;
      clearTimeout(timer);
      timer = setTimeout(tick, ms);
    };
    const tick = async () => {
      await run(ctx, cfg);
      arm(intervalMs());
    };
    arm(FIRST_RUN_DELAY_MS);
    rearm = () => arm(intervalMs());
    return () => {
      alive = false;
      clearTimeout(timer);
      rearm = null;
    };
  });

  // 启动后补拉一次账户数据
  ctx.effect(() => {
    const t = setTimeout(() => {
      const cfg = readUserConfig();
      if (!cfg.accountCookie) return;
      loadAccount(cfg.accountCookie).catch((err) => log(`account refresh failed: ${err?.message}`));
    }, FIRST_RUN_DELAY_MS + 2000);
    return () => clearTimeout(t);
  });

  ctx.inject(['webServer'], (scoped) => {
    const webServer = scoped.webServer;
    if (!webServer || typeof webServer.register !== 'function') {
      log('webServer 不可用，设置页将拿不到数据');
      return;
    }

    const route = (path, fn, opts) =>
      webServer.register({ kind: 'exact', path, handler: handler(fn, opts) });

    const disposers = [
      // status 直接返平铺结构（前端读 r.table / r.settings），不走 handler 的信封
      webServer.register({
        kind: 'exact',
        path: PATHS.status,
        handler: async (req, res) => {
          const cookie = readUserConfig().accountCookie;
          if (cookie && accountState.accountId) void loadTrend(cookie);
          return sendJson(res, 200, publicStatus());
        },
      }),
      route(PATHS.refresh, async () => {
        const result = await run(ctx, cfg);
        if (!result.ok) throw new Error(result.error ?? '刷新失败');
        return result;
      }),
      webServer.register({
        kind: 'exact',
        path: PATHS.settings,
        handler: async (req, res) => {
          if (req.method === 'GET') return sendJson(res, 200, { ok: true, settings: settingsView() });
          if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'GET or POST only' });
          let body;
          try {
            body = await readJson(req);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'body 不是合法 JSON' });
          }
          try {
            return sendJson(res, 200, saveSettings(body));
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) });
          }
        },
      }),
      route(PATHS.model, (body) => upsertModel(ctx, body)),
      webServer.register({
        kind: 'exact',
        path: PATHS.search,
        handler: async (req, res) => {
          const url = new URL(req.url, 'http://127.0.0.1');
          try {
            return sendJson(res, 200, { ok: true, items: await searchCatalog(url.searchParams.get('q') ?? '') });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) });
          }
        },
      }),
      webServer.register({
        kind: 'exact',
        path: PATHS.login,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
          try {
            return sendJson(res, 200, { ok: true, ...startLogin(), status: publicStatus() });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) });
          }
        },
      }),
      webServer.register({
        kind: 'exact',
        path: PATHS.logout,
        handler: async (req, res) => {
          if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST only' });
          try {
            return sendJson(res, 200, { ...logoutAccount(), status: publicStatus() });
          } catch (err) {
            return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) });
          }
        },
      }),
      route(PATHS.account, async () => {
        const cfg = readUserConfig();
        if (!cfg.accountCookie) throw new Error('未登录 TokenPlus');
        await loadAccount(cfg.accountCookie);
        // 刷新账户时一并重算趋势
        await loadTrend(cfg.accountCookie, { force: true });
        return { ok: true };
      }),
      route(PATHS.trend, async () => {
        const cfg = readUserConfig();
        if (!cfg.accountCookie) throw new Error('未登录 TokenPlus');
        await loadTrend(cfg.accountCookie, { force: true });
        return { ok: true };
      }),
    ];

    ctx.effect(() => () => disposers.forEach((d) => d?.()));
    log('http routes mounted');
  });
}

