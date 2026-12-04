/**
 * pricing.test.mjs —— 纯函数层单测（node:test，无外部依赖）
 *
 * 跑法：node --test lib/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LEVELS,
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
} from './pricing.mjs';

const item = (over = {}) => ({
  model_slug: 'vendor/model-1',
  model_name: 'Model 1',
  model_type: 'llm',
  context_length: 128000,
  max_output_tokens: 8192,
  input_modalities: ['text'],
  supported_parameters: ['tools'],
  pricing: {
    input_price: { actual_amount: '1.5' },
    output_price: { actual_amount: '6' },
  },
  ...over,
});

test('priceOf 解析字符串金额，缺字段给 NaN', () => {
  assert.deepEqual(priceOf(item()), { input: 1.5, output: 6 });
  const { input, output } = priceOf({});
  assert.ok(Number.isNaN(input) && Number.isNaN(output));
});

test('isFree 要求输入输出同时为 0', () => {
  const free = item({ pricing: { input_price: { actual_amount: '0' }, output_price: { actual_amount: '0' } } });
  assert.equal(isFree(free), true);
  const half = item({ pricing: { input_price: { actual_amount: '0' }, output_price: { actual_amount: '2' } } });
  assert.equal(isFree(half), false);
  assert.equal(isFree(item()), false);
});

test('baseId 只剥末尾 :free', () => {
  assert.equal(baseId('a/b:free'), 'a/b');
  assert.equal(baseId('a/b'), 'a/b');
  assert.equal(baseId('a/b:free:free'), 'a/b:free');
});

test('isChatModel 排除 embedding / rerank / ocr 与非 llm 类型', () => {
  assert.equal(isChatModel(item()), true);
  assert.equal(isChatModel(item({ model_slug: 'vendor/text-embedding-3' })), false);
  assert.equal(isChatModel(item({ model_slug: 'vendor/bge-m3' })), false);
  assert.equal(isChatModel(item({ model_type: 'image' })), false);
  assert.equal(isChatModel(item({ model_type: '' })), true);
});

test('deriveModel 认得 reasoning_effort 与会思考的能力位', () => {
  const effort = deriveModel(item({ supported_parameters: ['tools', 'reasoning_effort'] }));
  assert.equal(effort.supports.reasoning, true);
  assert.equal(effort.supports.effort, true);

  const viaCaps = deriveModel(item({ capabilities: ['REASONING'] }));
  assert.equal(viaCaps.supports.reasoning, true);
  assert.equal(viaCaps.supports.effort, false);

  const plain = deriveModel(item());
  assert.equal(plain.supports.reasoning, false);
});

test('deriveModel 输出上限不超过上下文', () => {
  const d = deriveModel(item({ context_length: 4096, max_output_tokens: 99999 }));
  assert.equal(d.contextWindow, 4096);
  assert.equal(d.maxTokens, 4096);

  const noDecl = deriveModel(item({ context_length: 8000, max_output_tokens: 0 }));
  assert.equal(noDecl.maxTokens, 8000);

  const fallback = deriveModel({});
  assert.equal(fallback.contextWindow, 32768);
  assert.equal(fallback.maxTokens, 32768, '无声明时输出上限吃满上下文（不超过 32K 帽）');
});

test('deriveModel 按 input_modalities 判多模态', () => {
  assert.deepEqual(deriveModel(item()).input, ['text']);
  const vision = deriveModel(item({ input_modalities: ['text', 'image'] }));
  assert.deepEqual(vision.input, ['text', 'image']);
  assert.equal(vision.supports.vision, true);
});

test('catalogEntry 输出前端精简结构', () => {
  const e = catalogEntry(item());
  assert.equal(e.id, 'vendor/model-1');
  assert.equal(e.name, 'Model 1');
  assert.equal(e.free, false);
  assert.equal(e.contextWindow, 128000);
  assert.ok(e.supports && 'reasoning' in e.supports);
});

test('effortsFor：全空 / 只有 off 都返回 null', () => {
  assert.equal(effortsFor([]), null);
  assert.equal(effortsFor(undefined), null);
  assert.equal(effortsFor(['off']), null);
  assert.equal(effortsFor(['off', 'bogus']), null, '未知键不算有效档位');
  assert.equal(effortsFor(['bogus']), null);
});

test('effortsFor：off 映射成 null，其余档位同名', () => {
  assert.deepEqual(effortsFor(['off', 'low']), { off: null, low: 'low' });
  assert.deepEqual(effortsFor(['medium', 'off', 'xhigh']), { off: null, medium: 'medium', xhigh: 'xhigh' });
  assert.deepEqual(effortsFor(['high']), { high: 'high' });
});

test('effortsFor 输出顺序跟 LEVELS 走', () => {
  assert.deepEqual(Object.keys(effortsFor(['max', 'off', 'minimal'])), ['off', 'minimal', 'max']);
});

test('levelsOf 往返一致并剔除未知键', () => {
  assert.deepEqual(levelsOf(effortsFor(DEFAULT_LEVELS)), DEFAULT_LEVELS);
  assert.deepEqual(levelsOf({ off: null, low: 'low', bogus: 'x' }), ['off', 'low']);
  assert.equal(levelsOf(null), null);
  assert.equal(levelsOf('nope'), null);
});

test('decideLevels：用户偏好优先于一切', () => {
  assert.deepEqual(decideLevels('m', { reasoning: true }, { thinks: false }, { m: [] }), []);
  assert.deepEqual(decideLevels('m', null, null, { m: ['high'] }), ['high']);
});

test('decideLevels：上游声明会思考 → 默认四档', () => {
  assert.deepEqual(decideLevels('m', { reasoning: true }, null, {}), DEFAULT_LEVELS);
});

test('decideLevels：没声明但探测会思考 → 默认四档', () => {
  assert.deepEqual(decideLevels('m', { reasoning: false }, { thinks: true }, {}), DEFAULT_LEVELS);
});

test('decideLevels：两次都没思考 → null（删字段）', () => {
  assert.equal(decideLevels('m', { reasoning: false }, { thinks: false }, {}), null);
});

test('decideLevels：不知道 → undefined（保持现状）', () => {
  assert.equal(decideLevels('m', null, null, {}), undefined);
  assert.equal(decideLevels('m', { reasoning: false }, null, {}), undefined);
});

test('pickBestOffer 按输入价再按输出价排序', () => {
  const offers = [
    { slug: 'b', input: 1, output: 4 },
    { slug: 'a', input: 0.4, output: 8 },
    { slug: 'c', input: 0.4, output: 1.6 },
  ];
  const { best, sorted } = pickBestOffer(offers, null);
  assert.equal(best.slug, 'c');
  assert.deepEqual(sorted.map((o) => o.slug), ['c', 'a', 'b']);
});

test('pickBestOffer 同价保留当前选择（不因排序改钉）', () => {
  const offers = [
    { slug: 'a', input: 1, output: 2 },
    { slug: 'z', input: 1, output: 2 },
  ];
  const { best, currentOffer } = pickBestOffer(offers, 'z');
  assert.equal(best.slug, 'z');
  assert.equal(currentOffer.slug, 'z');
});

test('pickBestOffer 当前选择更贵时换成最优', () => {
  const offers = [
    { slug: 'pricey', input: 2, output: 8 },
    { slug: 'cheap', input: 0.3, output: 1.2 },
  ];
  assert.equal(pickBestOffer(offers, 'pricey').best.slug, 'cheap');
  assert.equal(pickBestOffer(offers, 'gone').currentOffer, null);
  assert.equal(pickBestOffer([], 'x').best, null);
});

test('makeCatalogIndex 先精确后基名，重复基名取首条', () => {
  const catalog = [
    { model_slug: 'v/m:free', model_name: 'first' },
    { model_slug: 'v/m', model_name: 'second' },
    { model_slug: 'v/only:free', model_name: 'solo' },
  ];
  const idx = makeCatalogIndex(catalog);
  assert.equal(idx.find('v/m').model_name, 'second');
  assert.equal(idx.find('v/m:free').model_name, 'first');
  assert.equal(idx.find('v/only').model_name, 'solo', '基名兜底');
  assert.equal(idx.find('missing'), null);
});

test('maskKey 脱敏', () => {
  assert.equal(maskKey(null), null);
  assert.equal(maskKey('short'), '****');
  assert.equal(maskKey('sk-1234567890abcd'), 'sk-1…abcd');
});

test('LEVELS 与 DEFAULT_LEVELS 关系正确', () => {
  assert.equal(LEVELS.length, 7);
  for (const l of DEFAULT_LEVELS) assert.ok(LEVELS.includes(l), `${l} 应在 LEVELS 内`);
  assert.ok(DEFAULT_LEVELS.includes('medium'), '默认档必须含 medium');
});

test('looksFree 认中英文免费字样', () => {
  assert.equal(looksFree('GLM-5 免费'), true);
  assert.equal(looksFree('mimo:free'), true);
  assert.equal(looksFree('deepseek-v4'), false);
});
