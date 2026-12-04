/**
 * pricing.mjs —— 目录 / 报价 / 思考档位的纯函数层
 *
 * 纯函数层，无 IO 与副作用。
 * 宿主侧 index.mjs 负责 IO；单测直接 import 本文件。
 */

/** DSH / pi-ai 允许的全部思考档位，顺序即 MODEL_THINKING_LEVELS。 */
export const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 默认声明的档位，与 DSH 模型编辑器一致。 */
export const DEFAULT_LEVELS = ['off', 'low', 'medium', 'high'];

export const DEFAULT_CONTEXT = 32768;
export const DEFAULT_MAX_TOKENS = 8192;
const MAX_TOKENS_CAP = 32768;

/** 取条目报价（单位：元 / 百万 token）；缺字段给 NaN，交给调用方判有限性。 */
export function priceOf(item) {
  const p = item?.pricing ?? {};
  return {
    input: Number(p.input_price?.actual_amount ?? 'NaN'),
    output: Number(p.output_price?.actual_amount ?? 'NaN'),
  };
}

/** 输入输出都 0 才算免费；单边 0 不算。 */
export function isFree(item) {
  const { input, output } = priceOf(item);
  return input === 0 && output === 0;
}

/** 能对话的模型：排除 embedding / rerank / ocr 这类非 chat 条目。 */
export function isChatModel(item) {
  const type = String(item?.model_type ?? '').toLowerCase();
  if (type && type !== 'llm') return false;
  return !/(embedding|rerank|bge-|ocr)/i.test(String(item?.model_slug ?? ''));
}

/** 去掉 :free 后缀后的稳定身份，用于去重与目录匹配。 */
export function baseId(slug) {
  return String(slug).replace(/:free$/i, '');
}

export function looksFree(text) {
  return /(免费|free)/i.test(String(text ?? ''));
}

/** 目录项 → DSH 模型字段（上下文 / 输出上限 / 模态 / 能力位）。 */
export function deriveModel(item) {
  const params = (item?.supported_parameters ?? []).map((p) => String(p).toLowerCase());
  const caps = (item?.capabilities ?? []).map((c) => String(c).toLowerCase());
  const modalities = (item?.input_modalities ?? ['text']).map((m) => String(m).toLowerCase());

  const supportsEffort = params.includes('reasoning_effort');
  const isReasoning =
    supportsEffort ||
    params.includes('reasoning') ||
    params.includes('include_reasoning') ||
    caps.includes('reasoning');

  const contextWindow = Number(item?.context_length ?? 0) || DEFAULT_CONTEXT;
  const declaredMax = Number(item?.max_output_tokens ?? 0);
  const maxTokens =
    declaredMax > 0 ? Math.min(declaredMax, contextWindow) : Math.min(MAX_TOKENS_CAP, contextWindow);

  return {
    contextWindow,
    maxTokens,
    input: modalities.includes('image') ? ['text', 'image'] : ['text'],
    supports: {
      reasoning: isReasoning,
      effort: supportsEffort,
      tools: params.includes('tools') || caps.includes('tools'),
      vision: modalities.includes('image'),
    },
  };
}

/** 目录项 → 前端搜索 / 展示用的精简结构。 */
export function catalogEntry(item) {
  const d = deriveModel(item);
  return {
    id: String(item.model_slug),
    name: String(item.model_name ?? item.model_slug),
    free: isFree(item),
    contextWindow: d.contextWindow,
    maxTokens: d.maxTokens,
    input: d.input,
    supports: d.supports,
  };
}

/** 档位数组 → reasoningEfforts；没有非 off 档位就返回 null（该字段整段不写）。 */
export function effortsFor(levels) {
  const picked = LEVELS.filter((l) => Array.isArray(levels) && levels.includes(l));
  if (picked.filter((l) => l !== 'off').length === 0) return null;
  const out = {};
  if (picked.includes('off')) out.off = null; // null = 该档不发任何参数
  for (const l of picked) if (l !== 'off') out[l] = l;
  return out;
}

/** reasoningEfforts → 档位数组，剔除未知键。 */
export function levelsOf(efforts) {
  if (!efforts || typeof efforts !== 'object') return null;
  return LEVELS.filter((l) => Object.prototype.hasOwnProperty.call(efforts, l));
}

/**
 * 决策顺序：显式选择 > 声明支持 > 探测结果；
 * 探测失败返回 undefined，保持现状。
 */
export function decideLevels(id, supports, probe, levelPrefs) {
  const pref = levelPrefs?.[id];
  if (Array.isArray(pref)) return pref;
  if (supports?.reasoning) return DEFAULT_LEVELS;
  if (probe?.thinks === true) return DEFAULT_LEVELS;
  if (probe?.thinks === false) return null;
  return undefined;
}

/**
 * 报价排序与同价保护：最便宜者与当前选择同价时保留当前选择；
 * 返回排序列表、最优解与当前报价。
 */
export function pickBestOffer(offers, currentSlug) {
  const currentOffer = offers.find((o) => o.slug === currentSlug) ?? null;
  const sorted = [...offers].sort((a, b) => a.input - b.input || a.output - b.output);
  let best = sorted[0] ?? null;
  if (best && currentOffer && currentOffer.input === best.input && currentOffer.output === best.output) {
    best = currentOffer;
  }
  return { sorted, best, currentOffer };
}

/**
 * 目录索引：先按完整 slug 精确命中，再退化到去掉 :free 的基名。
 * 同一基名出现多条时保留首条。
 */
export function makeCatalogIndex(catalog) {
  const exact = new Map();
  const byBase = new Map();
  for (const c of catalog) {
    const slug = String(c.model_slug);
    if (!exact.has(slug)) exact.set(slug, c);
    const b = baseId(slug);
    if (!byBase.has(b)) byBase.set(b, c);
  }
  return {
    find(id) {
      const key = String(id);
      return exact.get(key) ?? byBase.get(baseId(key)) ?? null;
    },
  };
}

/** 密钥脱敏：只露头尾各 4 位。 */
export function maskKey(key) {
  if (!key) return null;
  const s = String(key);
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…${s.slice(-4)}`;
}
