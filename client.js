/**
 * dsh-tokenplus-connect —— 设置页（Client 半）
 *
 * Copyright (C) 2026 dsh-tokenplus-connect contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 * 本文件是自由软件，按 GNU 通用公共许可证第 3 版（或更高版本）发布，不含任何担保；
 * 完整条款见仓库根目录 LICENSE。
 *
 *  1) StatusCard  运行状态与「立即刷新」
 *  2) KeyCard     API Key
 *  3) AutoCard    自动添加免费模型、刷新间隔
 *  4) ModelTable  已选模型：上游对照 + 逐个编辑 + 搜索加入
 *
 * 样式全部走 DSH 主题 token（--dsw-alias-*），深浅色自动跟随；
 * 下拉框自绘，不使用原生 <select>（弹层不跟随主题）。
 * 客户端由 __ModuleLoader__ 单文件加载，按文件内区块分层。
 */
window.__ModuleLoader__.load({
  id: 'dsh-tokenplus-connect',
  factory(require) {
    const React = require('react');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    const UiSwitch = primitives?.Switch ?? null;
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    // ---------------------------------------------------------------- 常量

    /** pi-ai 合法的思考档位，顺序同 MODEL_THINKING_LEVELS。 */
    const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

    const API = {
      status: '/tokenplus-price/status',
      refresh: '/tokenplus-price/refresh',
      settings: '/tokenplus-price/settings',
      model: '/tokenplus-price/model',
      search: '/tokenplus-price/search',
      login: '/tokenplus-price/login',
      logout: '/tokenplus-price/logout',
      account: '/tokenplus-price/account',
    };

    /** 状态轮询间隔：只在标签页可见时跑。 */
    const POLL_MS = 10000;
    /** 搜索防抖。 */
    const SEARCH_DEBOUNCE_MS = 260;
    const SEARCH_LIMIT_HINT = 30;

    const KEY_SOURCE = { config: '插件配置', env: '环境变量', credentials: '凭据文件' };

    const INTERVAL_OPTIONS = [1, 2, 6, 12, 24].map((v) => ({ value: String(v), label: `${v} 小时` }));

    // ----------------------------------------------------------------- CSS

    const CSS = `
.tpw-page{display:flex;flex-direction:column;gap:14px;padding:4px 2px 32px;font-size:13px;color:var(--dsw-alias-label-primary,inherit)}
.tpw-card{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:10px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,transparent);min-width:0}
.tpw-h1{font-size:16px;font-weight:600;margin:0}
.tpw-h2{font-size:13px;font-weight:600;margin:0 0 8px}
.tpw-h2-inline{font-size:13px;font-weight:600;flex:1;min-width:160px;margin:0}
.tpw-h2-left{font-size:13px;font-weight:600;margin:0;flex:none}
.tpw-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.tpw-row-gap{gap:18px}
.tpw-row-between{justify-content:space-between}
.tpw-inline{display:inline-flex;align-items:center;gap:10px}
.tpw-grow{flex:1 1 auto}
.tpw-mb6{margin-bottom:6px}
.tpw-mb8{margin-bottom:8px}
.tpw-meta{font-size:12px;color:var(--dsw-alias-label-tertiary,inherit)}
.tpw-label{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.tpw-label-in{margin-left:8px}
.tpw-err{font-size:12px;margin-top:8px;color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.tpw-input{padding:7px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;outline:none;color-scheme:light dark}
.tpw-input:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
.tpw-input::placeholder{color:var(--dsw-alias-label-caption,currentColor)}
.tpw-btn{padding:6px 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.tpw-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.tpw-btn:disabled{opacity:.5;cursor:default}
.tpw-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-label-primary-foreground,#fff)}
.tpw-btn-primary:hover{background:var(--dsw-alias-brand-primary,#4d6bfe);filter:brightness(1.08)}
.tpw-btn-danger{border-color:var(--dsw-alias-state-error-primary,#ff6b6b);color:var(--dsw-alias-state-error-primary,#ff6b6b);background:transparent}
.tpw-badge{display:inline-block;padding:1px 8px;border-radius:20px;font-size:11px;line-height:18px;white-space:nowrap;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.16));color:var(--dsw-alias-label-secondary,inherit)}
.tpw-badge-ok{color:var(--dsw-alias-state-success-primary,#34c77b)}
.tpw-badge-warn{color:var(--dsw-alias-state-warn-primary,#f0b429)}
.tpw-badge-err{color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.tpw-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.tpw-mono{font-family:ui-monospace,Consolas,monospace;font-size:11px}
.tpw-dd{position:relative;display:inline-block}
.tpw-dd-btn{display:flex;width:100%;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;text-align:left;min-height:32px}
.tpw-dd-caret{font-size:9px;opacity:.7;flex:none}
.tpw-dd-menu{position:absolute;z-index:40;top:calc(100% + 4px);left:0;right:0;min-width:100%;max-height:264px;overflow-y:auto;padding:4px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));background:var(--dsw-alias-bg-layer-3,#242424);box-shadow:0 10px 28px rgba(0,0,0,.34)}
.tpw-dd-item{display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:6px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary,inherit)}
.tpw-dd-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}
.tpw-dd-item[data-active="true"]{background:var(--dsw-alias-interactive-bg-active,rgba(127,127,127,.22))}
.tpw-dd-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);flex:none}
.tpw-scroll{overflow-x:auto}
.tpw-table{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed}
.tpw-table col:nth-child(1){width:30%}
.tpw-table col:nth-child(2){width:26%}
.tpw-table col:nth-child(3){width:26%}
.tpw-table col:nth-child(4){width:18%}
.tpw-th{text-align:center;padding:6px 8px;font-weight:500;white-space:nowrap;color:var(--dsw-alias-label-tertiary,inherit);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28))}
.tpw-td{padding:6px 8px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16))}
.tpw-td-form{white-space:normal}
.tpw-in{color:var(--dsw-alias-state-success-primary,#34c77b)}
.tpw-out{color:var(--dsw-alias-state-error-primary,#ff6b6b)}
.tpw-sep{color:var(--dsw-alias-label-caption,inherit)}
.tpw-form{border:1px dashed var(--dsw-alias-border-l3,rgba(127,127,127,.4));border-radius:8px;padding:12px 12px 6px;margin:8px 0 4px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05))}
.tpw-field{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.tpw-field-top{align-items:flex-start}
.tpw-field-label{flex:none;min-width:76px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.tpw-field-label-sm{min-width:44px}
.tpw-small{flex:1;min-width:120px}
.tpw-chips{display:flex;flex-wrap:wrap;gap:6px;flex:1;min-width:0}
.tpw-chip{padding:3px 10px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;cursor:pointer}
.tpw-chip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.tpw-chip[aria-pressed="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.16));color:var(--dsw-alias-brand-primary,#4d6bfe)}
.tpw-switch{display:inline-flex;align-items:center;gap:8px;padding:0;border:none;background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.tpw-track{position:relative;flex:none;width:34px;height:19px;border-radius:20px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.5));transition:background .15s}
.tpw-track[data-on="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe)}
.tpw-thumb{position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);transition:left .15s}
.tpw-track[data-on="true"] .tpw-thumb{left:17px}
.tpw-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:2px 0 10px}
.tpw-pick{max-height:264px;overflow-y:auto;margin:0 0 8px 84px}
.tpw-pick-row{display:flex;align-items:center;gap:10px;padding:5px 6px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.16))}
.tpw-pick-id{flex:2}
.tpw-pick-name{flex:1.4}
.tpw-pick-ctx{width:48px;text-align:right}
.tpw-stats{display:flex;gap:26px;flex-wrap:wrap;margin:2px 0 2px}
.tpw-stat{display:flex;flex-direction:column;align-items:center;text-align:center;gap:2px;min-width:64px}
.tpw-stat-k{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.tpw-stat-v{font-size:15px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,inherit)}
.tpw-billtable{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed;margin-top:10px}
.tpw-billtable col:nth-child(1){width:15%}
.tpw-billtable col:nth-child(2){width:19%}
.tpw-billtable col:nth-child(3){width:19%}
.tpw-billtable col:nth-child(4){width:19%}
.tpw-billtable col:nth-child(5){width:14%}
.tpw-billtable col:nth-child(6){width:14%}
.tpw-num{text-align:center;font-variant-numeric:tabular-nums}
.tpw-chart{--tpw-c-line:#4d6bfe;--tpw-c-in:#5f8f7a;--tpw-c-out:#a86f6f;--tpw-c-cache:#7f7bb0;--tpw-c-req:#7c8590;display:block;width:100%;height:auto;overflow:visible}
.tpw-chart .tpw-grid{stroke:var(--dsw-alias-border-l1,rgba(127,127,127,.22));stroke-dasharray:3 4}
.tpw-chart .tpw-axis{fill:var(--dsw-alias-label-tertiary,inherit);font-size:10px}
.tpw-chart .tpw-axis-dim{opacity:.7;font-size:9px}
.tpw-chart .tpw-axis-right{opacity:.85}
.tpw-chart .tpw-axis-line{stroke:var(--dsw-alias-border-l2,rgba(127,127,127,.35));stroke-width:1}
.tpw-chart .tpw-line{fill:none;stroke:var(--tpw-c-line,#4d6bfe);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.tpw-chart .tpw-line-halo{fill:none;stroke:var(--tpw-c-line,#4d6bfe);stroke-width:6;stroke-linecap:round;stroke-linejoin:round;opacity:.16}
.tpw-chart .tpw-dot{fill:var(--tpw-c-line,#4d6bfe)}
.tpw-chart .tpw-bar-in{fill:var(--tpw-c-in,#5f8f7a);opacity:.7}
.tpw-chart .tpw-bar-out{fill:var(--tpw-c-out,#a86f6f);opacity:.7}
.tpw-chart .tpw-bar-cache{fill:var(--tpw-c-cache,#7f7bb0);opacity:.7}
.tpw-chart .tpw-bar-req{fill:var(--tpw-c-req,#7c8590);opacity:.32}
.tpw-legend{display:flex;gap:16px;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);margin:0 0 6px 8px}
.tpw-legend-item{display:inline-flex;align-items:center;gap:6px}
.tpw-swatch{width:8px;height:8px;border-radius:2px;display:inline-block}
.tpw-swatch.tpw-swatch-line{width:14px;height:2px;border-radius:1px;background:var(--tpw-c-line,#4d6bfe)}
.tpw-swatch-in{background:var(--tpw-c-in,#5f8f7a)}
.tpw-swatch-out{background:var(--tpw-c-out,#a86f6f)}
.tpw-swatch-cache{background:var(--tpw-c-cache,#7f7bb0)}
.tpw-swatch-req{background:var(--tpw-c-req,#7c8590)}
.tpw-chart-wrap{position:relative;border-radius:8px;touch-action:pan-y}
.tpw-chart-wrap:focus{outline:none}
.tpw-chart-wrap:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:2px}
.tpw-hit{fill:transparent;cursor:crosshair;touch-action:pan-y}
.tpw-chart .tpw-cross{stroke:var(--dsw-alias-border-l3,rgba(127,127,127,.48));stroke-width:1;stroke-dasharray:2 3;pointer-events:none}
.tpw-chart .tpw-dot-active{fill:var(--tpw-c-line,#4d6bfe);stroke:var(--dsw-alias-bg-layer-1,#1b1b1b);stroke-width:1.5}
.tpw-chart .tpw-axis[data-active="true"]{fill:var(--dsw-alias-label-primary,inherit);opacity:1}
.tpw-chart .tpw-bar{transition:opacity .12s linear}
.tpw-chart .tpw-bar[data-dim="true"]{opacity:.18}
.tpw-tip{position:absolute;z-index:30;box-sizing:border-box;top:clamp(calc(var(--tip-h,110px)/2 + 2px),var(--tip-y,50%),calc(100% - var(--tip-h,110px)/2 - 2px));transform:translate(10px,-50%);min-width:132px;max-width:min(240px,48%);padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));background:var(--dsw-alias-bg-layer-3,#242424);box-shadow:0 8px 24px rgba(0,0,0,.28);font-size:11px;line-height:17px;color:var(--dsw-alias-label-primary,inherit);pointer-events:none}
.tpw-tip[data-flip-x="true"]{transform:translate(calc(-100% - 10px),-50%)}
.tpw-tip-head{font-size:11px;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap;margin-bottom:4px}
.tpw-tip-row{display:flex;align-items:center;gap:6px;white-space:nowrap}
.tpw-tip-k{flex:1 1 auto;color:var(--dsw-alias-label-secondary,inherit)}
.tpw-tip-v{flex:none;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,inherit)}
.tpw-tip-sep{margin:5px 0 3px;padding-top:5px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.22));font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.tpw-tip,.tpw-chart .tpw-bar{transition:none}}
`;

    /** 注入样式表，返回卸载时的移除函数；重复注入返回空操作。 */
    function injectStyle() {
      if (typeof document === 'undefined' || document.getElementById('tpw-style')) return () => {};
      const el = document.createElement('style');
      el.id = 'tpw-style';
      el.textContent = CSS;
      document.head.appendChild(el);
      return () => el.remove();
    }

    // ----------------------------------------------------------- 网络与格式化

    async function api(path, init) {
      const res = await fetch(path, init);
      const text = await res.text();
      let body;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = { ok: false, error: text.slice(0, 200) };
      }
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      return body;
    }

    const post = (path, payload) =>
      api(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      });

    function fmtTime(iso) {
      if (!iso) return '未运行';
      const d = new Date(iso);
      return `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`;
    }

    /** 模型 ID 裁掉厂家前缀，只留模型名；完整值放在 title 里。 */
    function shortModelId(id) {
      const s = String(id ?? '');
      const i = s.lastIndexOf('/');
      return i >= 0 ? s.slice(i + 1) : s;
    }

    function fmtCtx(n) {
      if (!n) return '—';
      return n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
    }

    /** 表格行 → 编辑表单草稿。 */
    const draftFromRow = (row) => ({
      id: row.id,
      name: row.name ?? row.id,
      contextWindow: String(row.contextWindow ?? ''),
      maxTokens: String(row.maxTokens ?? ''),
      input: row.input ?? ['text'],
      levels: row.levels ?? [],
      provider: row.manual && row.current ? row.current : 'auto',
      providers: row.providers ?? [],
    });

    /** 编辑表单草稿 → 保存载荷。 */
    const payloadOf = (draft) => ({
      id: draft.id,
      name: draft.name,
      contextWindow: Number(draft.contextWindow),
      maxTokens: Number(draft.maxTokens),
      input: draft.input,
      reasoningLevels: draft.levels ?? [],
      provider: draft.provider ?? 'auto',
    });

    // ------------------------------------------------------------- 基础控件

    function Badge({ tone, children, ...rest }) {
      return h('span', { ...rest, className: `tpw-badge${tone ? ` tpw-badge-${tone}` : ''}` }, children);
    }

    /** 开关优先使用宿主原语，不可用时退回自绘。 */
    function Toggle({ checked, onChange, label, testid }) {
      return h(
        'span',
        { className: 'tpw-switch', 'data-tp': testid },
        UiSwitch
          ? h(UiSwitch, { checked, label, onChange: (next) => onChange(next) })
          : h(
              'button',
              {
                type: 'button',
                role: 'switch',
                'aria-checked': checked ? 'true' : 'false',
                'aria-label': label,
                className: 'tpw-switch',
                onClick: () => onChange(!checked),
              },
              h('span', { className: 'tpw-track', 'data-on': checked ? 'true' : 'false' },
                h('span', { className: 'tpw-thumb' })),
            ),
        h('span', null, label),
      );
    }

    /** 自绘下拉，避免原生弹层不跟随主题。 */
    function Dropdown({ value, options, onChange, size = 'sm', testid }) {
      const [open, setOpen] = useState(false);
      const box = useRef(null);

      useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => {
          if (!box.current?.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      const current = options.find((o) => o.value === value) ?? options[0];
      return h(
        'div',
        { className: `tpw-dd tpw-dd-w${size === 'md' ? 220 : 120}`, ref: box },
        h(
          'button',
          {
            type: 'button',
            className: 'tpw-input tpw-dd-btn',
            'aria-expanded': open ? 'true' : 'false',
            'data-tp': testid,
            onClick: () => setOpen((v) => !v),
          },
          h('span', { className: 'tpw-ellipsis' }, current?.label ?? ''),
          h('span', { className: 'tpw-dd-caret' }, '▼'),
        ),
        open
          ? h(
              'div',
              { className: 'tpw-dd-menu', role: 'listbox' },
              options.map((o) =>
                h(
                  'div',
                  {
                    key: o.value,
                    role: 'option',
                    'aria-selected': o.value === value ? 'true' : 'false',
                    'data-active': o.value === value ? 'true' : 'false',
                    className: 'tpw-dd-item',
                    'data-tp-value': o.value,
                    onClick: () => {
                      setOpen(false);
                      onChange(o.value);
                    },
                  },
                  h('span', { className: 'tpw-ellipsis' }, o.label),
                  o.meta ? h('span', { className: 'tpw-dd-meta' }, o.meta) : null,
                ),
              ),
            )
          : null,
      );
    }

    /** 思考档位多选；未选任何档位时不声明该字段。 */
    function LevelChips({ levels, onChange }) {
      const picked = new Set(levels ?? []);
      return h(
        'div',
        { className: 'tpw-chips', 'data-tp': 'levels' },
        LEVELS.map((lv) =>
          h(
            'button',
            {
              key: lv,
              type: 'button',
              className: 'tpw-chip',
              'aria-pressed': picked.has(lv) ? 'true' : 'false',
              'data-tp-level': lv,
              onClick: () => {
                const next = new Set(picked);
                if (next.has(lv)) next.delete(lv);
                else next.add(lv);
                onChange(LEVELS.filter((l) => next.has(l)));
              },
            },
            lv,
          ),
        ),
      );
    }

    // --------------------------------------------------------------- 状态层

    /**
     * 统一状态源：拉取、可见性轮询与变更响应，
     * 变更后无需额外请求。
     */
    function useStatus() {
      const [status, setStatus] = useState(null);
      const [uiErr, setUiErr] = useState(null);
      const [busy, setBusy] = useState(false);
      const inflight = useRef(null);

      const load = useCallback(async () => {
        inflight.current?.abort();
        const ac = new AbortController();
        inflight.current = ac;
        try {
          const r = await api(API.status, { signal: ac.signal });
          setStatus(r);
          setUiErr(null);
        } catch (e) {
          if (e?.name !== 'AbortError') setUiErr(String(e.message ?? e));
        }
      }, []);

      /** 变更接口返回最新状态。 */
      const applyStatus = useCallback((r) => {
        if (r?.status) setStatus(r.status);
      }, []);

      useEffect(() => {
        void load();
        const timer = setInterval(() => {
          if (!document.hidden) void load();
        }, POLL_MS);
        const onVisible = () => {
          if (!document.hidden) void load();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
          inflight.current?.abort();
        };
      }, [load]);

      const refresh = useCallback(async () => {
        setBusy(true);
        setUiErr(null);
        try {
          const r = await post(API.refresh);
          if (r.status) setStatus(r.status);
          else await load();
        } catch (e) {
          setUiErr(String(e.message ?? e));
        } finally {
          setBusy(false);
        }
      }, [load]);

      const saveSettings = useCallback(async (patch) => {
        setUiErr(null);
        try {
          const r = await post(API.settings, patch);
          setStatus((s) => (s ? { ...s, settings: r.settings ?? s.settings } : s));
          return true;
        } catch (e) {
          setUiErr(String(e.message ?? e));
          return false;
        }
      }, []);

      return { status, uiErr, busy, refresh, saveSettings, applyStatus, reload: load };
    }

    // ------------------------------------------------------------------ 卡片

    function StatusCard({ status, uiErr, opErr, busy, onRefresh }) {
      const tone = status?.running ? 'warn' : status?.lastRunAt ? 'ok' : null;
      return h(
        'div',
        { className: 'tpw-card' },
        h('div', { className: 'tpw-row tpw-mb8' },
          h('div', { className: 'tpw-h1', 'data-tp': 'title' }, 'TokenPlus'),
          h(Badge, { tone, 'data-tp': 'badge' },
            status?.running ? '刷新中' : status?.lastRunAt ? '就绪' : '待运行'),
        ),
        h('div', { className: 'tpw-row' },
          h('span', { className: 'tpw-meta', 'data-tp': 'meta' },
            `上次刷新 ${fmtTime(status?.lastRunAt)}`,
            status?.lastDurationMs ? `　耗时 ${(status.lastDurationMs / 1000).toFixed(1)}s` : '',
            status?.catalogSize ? `　目录 ${status.catalogSize} 个` : ''),
          h('div', { className: 'tpw-grow' }),
          h('button', {
            type: 'button',
            className: 'tpw-btn tpw-btn-primary',
            'data-tp': 'refresh',
            disabled: busy,
            onClick: onRefresh,
          }, busy ? '刷新中…' : '立即刷新'),
        ),
        status?.error ? h('div', { className: 'tpw-err' }, `错误：${status.error}`) : null,
        uiErr ? h('div', { className: 'tpw-err', 'data-tp': 'ui-error' }, `界面错误：${uiErr}`) : null,
        opErr ? h('div', { className: 'tpw-err', 'data-tp': 'op-error' }, `操作失败：${opErr}`) : null,
      );
    }

    function KeyCard({ settings, onSave }) {
      /** null 表示未修改，输入后以输入值为准。 */
      const [draft, setDraft] = useState(null);
      const stored = settings?.keyPlain ?? '';
      const shown = draft ?? (stored ? (settings?.keyMasked ?? '') : '');
      const dirty = draft !== null && draft.trim() !== stored;

      const save = async () => {
        if (!draft || !draft.trim()) return;
        if (await onSave({ apiKey: draft.trim() })) setDraft(null);
      };

      return h(
        'div',
        { className: 'tpw-card' },
        h('div', { className: 'tpw-row tpw-mb8' },
          h('div', { className: 'tpw-h2 tpw-h2-inline' }, 'API Key'),
          settings?.keyConfigured && settings.keySource !== 'config'
            ? h('span', { className: 'tpw-meta' }, `来自${KEY_SOURCE[settings.keySource] ?? settings.keySource}`)
            : null,
        ),
        h('div', { className: 'tpw-row' },
          h('input', {
            className: 'tpw-input tpw-small',
            type: 'text',
            spellCheck: false,
            'data-tp': 'key-input',
            placeholder: '粘贴 TokenPlus API Key（sk-…）',
            value: shown,
            onChange: (e) => setDraft(e.target.value),
          }),
          h('button', {
            type: 'button',
            className: 'tpw-btn tpw-btn-primary',
            'data-tp': 'key-save',
            disabled: !dirty,
            onClick: save,
          }, '保存'),
          settings?.keyConfigured && settings.keySource === 'config'
            ? h('button', {
                type: 'button',
                className: 'tpw-btn',
                'data-tp': 'key-clear',
                onClick: () => {
                  setDraft(null);
                  void onSave({ clearKey: true });
                },
              }, '清除')
            : null,
        ),
      );
    }

    function AutoCard({ settings, onSave }) {
      return h(
        'div',
        { className: 'tpw-card', 'data-tp': 'auto-card' },
        h('div', { className: 'tpw-row tpw-row-between', 'data-tp': 'auto-row' },
          h('div', { className: 'tpw-h2-left' }, '自动化'),
          h(Toggle, {
            label: '自动添加免费模型',
            testid: 'auto-add',
            checked: Boolean(settings?.autoAddFree),
            onChange: (v) => onSave({ autoAddFree: v }),
          }),
          // 标签与下拉放在同一容器内
          h('div', { className: 'tpw-inline' },
            h('span', { className: 'tpw-label' }, '刷新间隔'),
            h(Dropdown, {
              value: String(settings?.refreshHours ?? 12),
              options: INTERVAL_OPTIONS,
              onChange: (v) => onSave({ refreshHours: Number(v) }),
              testid: 'interval',
            }),
          ),
        ),
      );
    }

    /** 编辑单个模型的网关参数（新增走 ModelPicker，不经过这里）。 */
    function ModelForm({ draft, setDraft, onSave, onCancel, onRemove }) {
      const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));
      const offers = draft.providers ?? [];
      const providerOptions = [
        { value: 'auto', label: '自动（最低价）' },
        ...(offers.some((p) => p.slug === draft.provider)
          ? []
          : draft.provider && draft.provider !== 'auto'
            ? [{ value: draft.provider, label: draft.provider }]
            : []),
        ...offers.map((p) => ({ value: p.slug, label: p.slug, meta: `${p.input} / ${p.output}` })),
      ];

      return h(
        'div',
        { className: 'tpw-form' },
        h('div', { className: 'tpw-field' },
          h('span', { className: 'tpw-field-label' }, '模型 ID'),
          h('span', { className: 'tpw-mono tpw-ellipsis tpw-small', title: draft.id }, draft.id),
        ),

        h('div', { className: 'tpw-field' },
          h('span', { className: 'tpw-field-label' }, '显示名称'),
          h('input', { className: 'tpw-input tpw-small', 'data-tp': 'name', value: draft.name, onChange: set('name') }),
        ),

        h('div', { className: 'tpw-field' },
          h('span', { className: 'tpw-field-label' }, '上下文 / 输出'),
          h('input', {
            className: 'tpw-input tpw-small',
            'data-tp': 'ctx',
            value: draft.contextWindow,
            onChange: set('contextWindow'),
          }),
          h('input', {
            className: 'tpw-input tpw-small',
            'data-tp': 'max',
            value: draft.maxTokens,
            onChange: set('maxTokens'),
          }),
        ),

        h('div', { className: 'tpw-field' },
          h('span', { className: 'tpw-field-label' }, '服务商'),
          h(Dropdown, {
            value: draft.provider ?? 'auto',
            options: providerOptions,
            onChange: (v) => setDraft((d) => ({ ...d, provider: v })),
            size: 'md',
            testid: 'provider',
          }),
          h('span', { className: 'tpw-field-label tpw-field-label-sm' }, '输入'),
          h('button', {
            type: 'button',
            className: 'tpw-btn',
            'data-tp': 'input-type',
            onClick: () =>
              setDraft((d) => ({
                ...d,
                input: d.input.includes('image') ? ['text'] : ['text', 'image'],
              })),
          }, draft.input.includes('image') ? '文本 + 图片' : '仅文本'),
        ),

        h('div', { className: 'tpw-field tpw-field-top' },
          h('span', { className: 'tpw-field-label' }, '思考档位'),
          h(LevelChips, {
            levels: draft.levels,
            onChange: (levels) => setDraft((d) => ({ ...d, levels })),
          }),
        ),

        h('div', { className: 'tpw-actions' },
          h('button', { type: 'button', className: 'tpw-btn tpw-btn-primary', 'data-tp': 'save', onClick: onSave }, '保存'),
          h('button', { type: 'button', className: 'tpw-btn', 'data-tp': 'cancel', onClick: onCancel }, '取消'),
          onRemove
            ? h('button', { type: 'button', className: 'tpw-btn tpw-btn-danger', 'data-tp': 'remove', onClick: onRemove }, '删除')
            : null,
        ),
      );
    }

    /** 加入新模型：向上游网关搜索 → 加入。 */
    function ModelPicker({ joinedIds, onAdded, onClose }) {
      const [q, setQ] = useState('');
      const [items, setItems] = useState([]);
      const [busyId, setBusyId] = useState(null);
      const [err, setErr] = useState(null);

      useEffect(() => {
        let alive = true;
        const t = setTimeout(async () => {
          try {
            const r = await api(`${API.search}?q=${encodeURIComponent(q)}`);
            if (alive) {
              setItems(r.items ?? []);
              setErr(null);
            }
          } catch (e) {
            if (alive) setErr(String(e.message ?? e));
          }
        }, SEARCH_DEBOUNCE_MS);
        return () => {
          alive = false;
          clearTimeout(t);
        };
      }, [q]);

      const add = async (id) => {
        setBusyId(id);
        try {
          const r = await post(API.model, { id, deriveFromCatalog: true });
          onAdded(r);
        } catch (e) {
          setErr(String(e.message ?? e));
        } finally {
          setBusyId(null);
        }
      };

      return h(
        'div',
        { className: 'tpw-form' },
        h('div', { className: 'tpw-field' },
          h('span', { className: 'tpw-field-label' }, '搜模型'),
          h('input', {
            className: 'tpw-input tpw-small',
            'data-tp': 'picker-input',
            placeholder: `输入关键字（最多列 ${SEARCH_LIMIT_HINT} 条），如 glm / qwen`,
            value: q,
            onChange: (e) => setQ(e.target.value),
            autoFocus: true,
          }),
          h('button', { type: 'button', className: 'tpw-btn', onClick: onClose }, '收起'),
        ),
        err ? h('div', { className: 'tpw-err' }, `搜索失败：${err}`) : null,
        h('div', { className: 'tpw-pick' },
          items.map((m) => {
            const joined = joinedIds.includes(m.id);
            return h(
              'div',
              { key: m.id, className: 'tpw-pick-row' },
              h('span', { className: 'tpw-mono tpw-ellipsis tpw-pick-id', title: m.id }, shortModelId(m.id)),
              h('span', { className: 'tpw-meta tpw-ellipsis tpw-pick-name', title: m.name }, m.name),
              h('span', { className: 'tpw-meta tpw-pick-ctx' }, fmtCtx(m.contextWindow)),
              m.free ? h(Badge, { tone: 'ok' }, '免费') : null,
              m.supports?.effort ? h(Badge, { tone: 'warn' }, '思考四档') : m.supports?.reasoning ? h(Badge, null, '思考') : null,
              joined
                ? h(Badge, { tone: 'ok' }, '已加入')
                : h('button', {
                    type: 'button',
                    className: 'tpw-btn',
                    'data-tp': 'picker-add',
                    disabled: busyId === m.id,
                    onClick: () => add(m.id),
                  }, busyId === m.id ? '加入中…' : '加入'),
            );
          }),
        ),
      );
    }

    function providerText(t) {
      if (t.manual) return t.current ?? t.currentName ?? '—';
      if (t.best && t.current && t.best !== t.current) return `${t.current} → ${t.best}`;
      return t.best ?? t.current ?? '—';
    }

    function PriceCell({ row }) {
      const i = row.currentInput ?? row.bestInput;
      const o = row.currentOutput ?? row.bestOutput;
      if (i == null && o == null) return '—';
      return [
        h('span', { key: 'i', className: 'tpw-in' }, String(i)),
        h('span', { key: 's', className: 'tpw-sep' }, ' / '),
        h('span', { key: 'o', className: 'tpw-out' }, String(o)),
      ];
    }

    function ModelTable(props) {
      const { table, mode, draft, setDraft, onEdit, onClose, onSave, onRemove, onTogglePicker, applyStatus } = props;
      const joinedIds = table.map((t) => t.id);

      return h(
        'div',
        { className: 'tpw-card' },
        h('div', { className: 'tpw-row tpw-mb6' },
          h('div', { className: 'tpw-h2-inline' }, `已选模型 · 服务商对照（${table.length}）`),
          h('button', {
            type: 'button',
            className: 'tpw-btn',
            'data-tp': 'add-model',
            onClick: onTogglePicker,
          }, '+ 加入新模型'),
        ),

        mode === 'picker'
          ? h(ModelPicker, { joinedIds, onAdded: applyStatus, onClose })
          : null,

        table.length === 0
          ? h('div', { className: 'tpw-meta' }, '暂无数据，点「立即刷新」。')
          : h('div', { className: 'tpw-scroll' },
              h('table', { className: 'tpw-table', 'data-tp': 'table' },
                h('colgroup', null, h('col'), h('col'), h('col'), h('col')),
                h('thead', null, h('tr', null,
                  ['模型', '服务商', '价格（M/¥）', '操作'].map((t, i) => h('th', { key: `${t}-${i}`, className: 'tpw-th' }, t)),
                )),
                h('tbody', null, table.flatMap((t) => {
                  const rows = [
                    h('tr', { key: t.id, 'data-tp-row': t.id },
                      h('td', { className: 'tpw-td tpw-mono', title: t.id }, shortModelId(t.id)),
                      h('td', { className: 'tpw-td', title: `${t.current ?? '—'} → ${t.best ?? '—'}`, 'data-tp': 'provider-cell' },
                        providerText(t)),
                      h('td', { className: 'tpw-td tpw-mono', 'data-tp': 'price-cell' }, h(PriceCell, { row: t })),
                      h('td', { className: 'tpw-td' },
                        h('button', {
                          type: 'button',
                          className: 'tpw-btn',
                          'data-tp': 'edit',
                          onClick: () => (mode === 'edit' && draft?.id === t.id ? onClose() : onEdit(t)),
                        }, mode === 'edit' && draft?.id === t.id ? '收起' : '编辑'),
                      ),
                    ),
                  ];
                  if (mode === 'edit' && draft?.id === t.id) {
                    rows.push(
                      h('tr', { key: `${t.id}-edit` },
                        h('td', { colSpan: 4, className: 'tpw-td tpw-td-form' },
                          h(ModelForm, {
                            draft,
                            setDraft,
                            onSave,
                            onCancel: onClose,
                            onRemove: () => onRemove(t.id),
                          }),
                        ),
                      ),
                    );
                  }
                  return rows;
                })),
              ),
            ),
      );
    }

    const money = (n, currency) => {
      if (n == null || Number.isNaN(Number(n))) return '—';
      const symbol = !currency || currency === 'CNY' ? '¥' : `${currency} `;
      return `${symbol}${Number(n).toFixed(2)}`;
    };

    const BILL_STATUS = {
      unissued: '未出账',
      issued: '已出账',
      paid: '已结清',
      pending: '待支付',
      overdue: '已逾期',
      void: '已作废',
    };

    function AccountCard({ account, applyStatus, reload }) {
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState(null);
      const waiting = account?.phase === 'waiting';
      const loggedIn = Boolean(account?.loggedIn);

      // 轮询登录状态，成功后停止
      useEffect(() => {
        if (!waiting) return;
        const t = setInterval(() => void reload(), 2000);
        return () => clearInterval(t);
      }, [waiting, reload]);

      const call = async (path) => {
        setErr(null);
        setBusy(true);
        try {
          applyStatus(await post(path));
        } catch (e) {
          setErr(String(e.message ?? e));
        } finally {
          setBusy(false);
        }
      };

      const b = account?.balance;
      const bills = account?.bills ?? [];

      const stat = (k, v, tp) =>
        h('div', { className: 'tpw-stat' },
          h('span', { className: 'tpw-stat-k' }, k),
          h('span', { className: 'tpw-stat-v', ...(tp ? { 'data-tp': tp } : {}) }, v),
        );

      const actions = () => {
        if (waiting) return h('span', { className: 'tpw-meta' }, '等待登录');
        if (loggedIn)
          return [
            h('button', {
              key: 'r',
              type: 'button',
              className: 'tpw-btn',
              'data-tp': 'account-refresh',
              disabled: busy,
              onClick: () => call(API.account),
            }, busy ? '刷新中…' : '刷新'),
            h('button', {
              key: 'o',
              type: 'button',
              className: 'tpw-btn',
              'data-tp': 'account-logout',
              onClick: () => call(API.logout),
            }, '退出登录'),
          ];
        return h('button', {
          type: 'button',
          className: 'tpw-btn tpw-btn-primary',
          'data-tp': 'account-login',
          disabled: busy,
          onClick: () => call(API.login),
        }, '登录 TokenPlus');
      };

      return h(
        'div',
        { className: 'tpw-card', 'data-tp': 'account-card' },
        h('div', { className: 'tpw-row tpw-mb8' },
          h('div', { className: 'tpw-h2-left' }, '账户'),
          account?.accountName ? h('span', { className: 'tpw-meta' }, account.accountName) : null,
          h('div', { className: 'tpw-grow' }),
          actions(),
        ),
        b
          ? h('div', { className: 'tpw-stats' },
              stat('余额', money(b.available, b.currency), 'account-balance'),
              stat('本月消费', money(b.monthUsed, b.currency)),
              stat('本月充值', money(b.monthRecharge, b.currency)),
              b.frozen ? stat('冻结', money(b.frozen, b.currency)) : null,
            )
          : null,
        account?.error ? h('div', { className: 'tpw-err', 'data-tp': 'account-error' }, account.error) : null,
        err ? h('div', { className: 'tpw-err', 'data-tp': 'account-op-error' }, err) : null,
        bills.length
          ? h('table', { className: 'tpw-billtable', 'data-tp': 'account-bills' },
              h('colgroup', null, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((k) => h('col', { key: k }))),
              h('thead', null, h('tr', null,
                h('th', { className: 'tpw-th' }, '月份'),
                h('th', { className: 'tpw-th tpw-num' }, '刊例价'),
                h('th', { className: 'tpw-th tpw-num' }, '优惠'),
                h('th', { className: 'tpw-th tpw-num' }, '实付'),
                h('th', { className: 'tpw-th tpw-num' }, '请求数'),
                h('th', { className: 'tpw-th' }, '状态'),
              )),
              h('tbody', null, bills.map((row, i) =>
                h('tr', { key: row.period ?? i },
                  h('td', { className: 'tpw-td' }, row.period ?? '—'),
                  h('td', { className: 'tpw-td tpw-num' }, money(row.base, row.currency)),
                  h('td', { className: 'tpw-td tpw-num' }, money(row.discount, row.currency)),
                  h('td', { className: 'tpw-td tpw-num' }, money(row.bill, row.currency)),
                  h('td', { className: 'tpw-td tpw-num' }, row.requests == null ? '—' : String(row.requests)),
                  h('td', { className: 'tpw-td' }, BILL_STATUS[row.status] ?? row.status ?? '—'),
                ),
              )),
            )
          : null,
      );
    }

    // ------------------------------------------------------------- 趋势图
    //
    // ① 常量与色板
    // ② 几何计算
    // ③ 交互状态
    // ④ 渲染组件

    const SERIES = {
      line: { key: 'line', name: '费用' },
      in: { key: 'in', name: '输入' },
      cache: { key: 'cache', name: '缓存命中' },
      out: { key: 'out', name: '输出' },
      req: { key: 'req', name: '请求数' },
    };

    const CHART = {
      w: 660,
      pad: { l: 58, r: 58, t: 14, b: 32 },
      grid: [0, 0.25, 0.5, 0.75, 1],
      /** 柱子占绘图区高度的上限。 */
      headroom: 0.86,
      /** 超过这个横向百分比就把气泡翻到指针左侧。 */
      tipFlipAt: 62,
    };

    const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const pad2 = (n) => String(n).padStart(2, '0');
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

    const fmtInt = (n) => String(Math.round(n ?? 0));

    const fmtCount = (n) => {
      if (!n) return '0';
      if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
      if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
      if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
      return String(Math.round(n));
    };

    const fmtMoney = (v) => `¥${Number(v || 0).toFixed(2)}`;
    const fmtDay = (ms) => {
      const d = new Date(ms);
      return `${d.getMonth() + 1}/${d.getDate()} ${WEEK[d.getDay()]}`;
    };
    const fmtHour = (ms) => `${pad2(new Date(ms).getHours())}:00`;
    const dayStartOf = (ms) => {
      const d = new Date(ms);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    };

    /** 上界取整到 1/1.5/2/2.5/3/4/5/6/8/10 × 10^n。 */
    const niceMax = (v) => {
      if (!v) return 1;
      const mag = Math.pow(10, Math.floor(Math.log10(v)));
      const norm = v / mag;
      const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
      return (steps.find((s) => norm <= s) ?? 10) * mag;
    };

    /**
     * 复合图的全部坐标映射与刻度。
     * 折线走 6h 桶，柱走整天，两条时间轴共用同一组网格线。
     */
    function comboGeometry({ values, bars, barCenters, barDays, bucketTimes, height, barLog }) {
      const { w: W, pad, headroom, grid } = CHART;
      const n = Math.max(values.length, 1);
      const plotW = W - pad.l - pad.r;
      const plotH = height - pad.t - pad.b;
      const step = plotW / Math.max(1, n - 1);

      // 左轴上界按数据计算，留 8% 余量
      const lineMax = niceMax(Math.max(...values, 0));
      const lineRange = lineMax * 1.08;

      const barAll = bars.flatMap((b) => b.values);
      const barMaxRaw = Math.max(...barAll, 1);
      let normBar;
      let rightTicks;

      if (barLog) {
        // token 量级跨度大时使用对数轴
        const positive = barAll.filter((v) => v > 0);
        const baseExp = Math.floor(Math.log10(positive.length ? Math.min(...positive) : 1));
        const topExp = Math.max(Math.ceil(Math.log10(barMaxRaw)), baseExp + 1);
        const denom = Math.max(1, topExp - baseExp);
        normBar = (v) => (v <= 0 ? 0 : Math.min(1, (Math.log10(v) - baseExp) / denom) * headroom);
        const midExp = Math.round((baseExp + topExp) / 2);
        rightTicks = [...new Set([baseExp, midExp, topExp])].map((d) => Math.pow(10, d));
      } else {
        const bm = niceMax(barMaxRaw);
        normBar = (v) => (bm ? (v / bm) * headroom : 0);
        rightTicks = [bm * 0.25, bm * 0.5, bm * 0.75, bm];
      }

      const x = (i) => pad.l + step * i;
      const yLine = (v) => pad.t + plotH * (1 - v / lineRange);
      const yBar = (v) => height - pad.b - plotH * normBar(v);

      const slot = plotW / n;
      const perDay = Math.max(1, Math.round(n / Math.max(bars[0]?.values.length ?? 1, 1)));
      const groupW = Math.min(slot * perDay * 0.56, Math.max(bars.length, 1) * 17);
      const barW = Math.max(2, (groupW - (bars.length - 1) * 2) / Math.max(bars.length, 1));

      const path = values
        .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${yLine(v).toFixed(1)}`)
        .join(' ');

      /** 指针在绘图区内的 x（viewBox 坐标）→ 最近的桶；越界返回 null。 */
      const hitIndex = (px) => {
        const k = Math.round((px - pad.l) / step);
        return k < 0 || k >= n ? null : k;
      };

      /** 桶落在哪一根日柱上；旧缓存缺 bucketTimes 时返回 -1。 */
      const dayOf = (i) => {
        const ts = bucketTimes?.[i];
        if (ts == null) return -1;
        const ds = dayStartOf(ts);
        return barDays.findIndex((d) => d.start === ds);
      };

      return {
        W,
        H: height,
        pad,
        n,
        plotW,
        plotH,
        step,
        lineMax,
        path,
        x,
        yLine,
        yBar,
        barX: (si, d) => x(barCenters[d]) - groupW / 2 + si * (barW + 2),
        barW,
        groupW,
        leftTicks: grid.map((f) => ({ v: lineMax * f, y: yLine(lineMax * f) })),
        rightTicks: rightTicks.map((v) => ({ v, y: yBar(v) })),
        hitIndex,
        dayOf,
      };
    }

    /** 纯展示：一个 6h 桶的费用 + 该桶所属整天的柱值。 */
    function ChartTip({ header, cost, dayLabel, rows, fmtBar, leftPct, topPct, tipH, flipX }) {
      return h(
        'div',
        {
          className: 'tpw-tip',
          role: 'tooltip',
          'aria-hidden': 'true',
          'data-tp': 'tip',
          'data-flip-x': flipX ? 'true' : 'false',
          // --tip-h 供 CSS clamp() 钳制上下边界
          style: { left: `${leftPct}%`, '--tip-y': `${topPct}%`, '--tip-h': `${tipH}px` },
        },
        header ? h('div', { className: 'tpw-tip-head', 'data-tp': 'tip-head' }, header) : null,
        h('div', { className: 'tpw-tip-row' },
          h('i', { className: 'tpw-swatch tpw-swatch-line' }),
          h('span', { className: 'tpw-tip-k' }, SERIES.line.name),
          h('span', { className: 'tpw-tip-v' }, fmtMoney(cost)),
        ),
        dayLabel
          ? h('div', { className: 'tpw-tip-sep' }, dayLabel)
          : null,
        rows.map((r) =>
          h('div', { className: 'tpw-tip-row', key: r.key },
            h('i', { className: `tpw-swatch tpw-swatch-${r.key}` }),
            h('span', { className: 'tpw-tip-k' }, SERIES[r.key]?.name ?? r.name ?? r.key),
            h('span', { className: 'tpw-tip-v' }, fmtBar(r.value)),
          )),
      );
    }

    /**
     * 复合图：左轴费用折线 + 右轴柱，共用一条时间轴。
     * line = { values }；bars = [{ key, values, total? }]（名称与色板来自 SERIES）
     * barLog 为 true 时右轴走对数（token 量级跨 3 个数量级时用）。
     */
    function TrendCombo({
      line, bars, barCenters, barDays, bucketTimes, bucketHours = 6,
      height = 250, barLog = false, fmtBar = fmtCount,
    }) {
      const [idx, setIdx] = useState(null);
      const g = comboGeometry({
        values: line.values,
        bars,
        barCenters,
        barDays,
        bucketTimes,
        height,
        barLog,
      });
      const dayIdx = idx == null ? -1 : g.dayOf(idx);
      const at = idx == null ? null : bucketTimes?.[idx];

      const setFromPointer = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (!r.width) return;
        // 容器宽度即 SVG 渲染宽度，按比例换回 viewBox 坐标
        setIdx(g.hitIndex(((e.clientX - r.left) / r.width) * g.W));
      };

      const onKeyDown = (e) => {
        const stepBy = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (stepBy) {
          e.preventDefault();
          setIdx((v) => clamp((v ?? (stepBy > 0 ? -1 : g.n)) + stepBy, 0, g.n - 1));
        } else if (e.key === 'Home') {
          e.preventDefault();
          setIdx(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          setIdx(g.n - 1);
        } else if (e.key === 'Escape') {
          setIdx(null);
        }
      };

      const dayLabel = dayIdx >= 0 ? `${fmtDay(barDays[dayIdx].start)} 全天` : null;
      const rows = dayIdx >= 0 ? bars.map((b) => ({ key: b.key, name: b.name, value: b.values[dayIdx] })) : [];
      // 气泡高度：内边距 20 + 标题 20 + 每行 17 + 分隔线 27
      const tipH = 20 + (at != null ? 20 : 0) + 17 * (1 + rows.length) + (dayLabel ? 27 : 0);

      const tip = at != null
        ? {
            header: `${fmtDay(at)} ${fmtHour(at)}–${fmtHour(at + bucketHours * 3600 * 1000)}`,
            leftPct: (g.x(idx) / g.W) * 100,
            topPct: (g.yLine(line.values[idx]) / g.H) * 100,
            dayLabel,
            rows,
            cost: line.values[idx],
            tipH,
          }
        : null;

      return h(
        'div',
        { className: 'tpw-combo', 'data-tp': 'trend-combo' },
        h('div', { className: 'tpw-legend' },
          h('span', { key: 'line', className: 'tpw-legend-item' },
            h('i', { className: 'tpw-swatch tpw-swatch-line' }),
            SERIES.line.name,
          ),
          bars.map((b) =>
            h('span', { key: b.key, className: 'tpw-legend-item' },
              h('i', { className: `tpw-swatch tpw-swatch-${b.key}` }),
              b.total == null ? (SERIES[b.key]?.name ?? b.name) : `${SERIES[b.key]?.name ?? b.name} ${fmtBar(b.total)}`,
            )),
        ),
        h('div', {
          className: 'tpw-chart-wrap',
          tabIndex: 0,
          role: 'group',
          'aria-label': '用量复合图，左右方向键逐点查看数值',
          'data-tp': 'trend-wrap',
          'data-hover': idx == null ? 'false' : 'true',
          onPointerMove: setFromPointer,
          onPointerDown: setFromPointer,
          onPointerLeave: () => setIdx(null),
          onFocus: () => setIdx((v) => (v == null ? g.n - 1 : v)),
          onBlur: () => setIdx(null),
          onKeyDown,
        },
          h('svg', {
            className: 'tpw-chart',
            viewBox: `0 0 ${g.W} ${g.H}`,
            'data-tp': 'trend-svg',
            role: 'img',
            'aria-label': '费用折线与每日用量柱状图',
          },
            g.leftTicks.map((t, i) =>
              h('g', { key: `gl${i}` },
                h('line', { className: 'tpw-grid', x1: g.pad.l, x2: g.W - g.pad.r, y1: t.y, y2: t.y }),
                h('text', { className: 'tpw-axis', x: g.pad.l - 8, y: t.y + 3.5, textAnchor: 'end' }, fmtMoney(t.v)),
              )),
            g.rightTicks.map((t, i) =>
              h('text', {
                className: 'tpw-axis tpw-axis-right',
                key: `gr${i}`,
                x: g.W - 6,
                y: t.y + 3.5,
                textAnchor: 'end',
              }, fmtBar(t.v))),
            h('g', { 'data-tp': 'trend-bars' },
              barCenters.map((center, d) =>
                bars.map((b, si) =>
                  h('rect', {
                    key: `${b.key}-${d}`,
                    className: `tpw-bar tpw-bar-${b.key}`,
                    'data-dim': idx != null && dayIdx >= 0 && d !== dayIdx ? 'true' : 'false',
                    x: g.barX(si, d),
                    y: g.yBar(b.values[d]),
                    width: g.barW,
                    height: Math.max(0, g.H - g.pad.b - g.yBar(b.values[d])),
                    rx: Math.min(2, g.barW / 2),
                  }))),
            ),
            h('line', {
              className: 'tpw-axis-line',
              x1: g.pad.l, x2: g.W - g.pad.r, y1: g.H - g.pad.b, y2: g.H - g.pad.b,
            }),
            idx == null ? null : h('line', {
              className: 'tpw-cross',
              'data-tp': 'tip-cross',
              x1: g.x(idx), x2: g.x(idx),
              y1: g.pad.t, y2: g.H - g.pad.b,
            }),
            h('path', { className: 'tpw-line-halo', d: g.path }),
            h('path', { className: 'tpw-line', d: g.path }),
            line.values.map((v, i) =>
              v > 0 || i === idx
                ? h('circle', {
                    key: `d${i}`,
                    className: i === idx ? 'tpw-dot tpw-dot-active' : 'tpw-dot',
                    cx: g.x(i),
                    cy: g.yLine(v),
                    r: i === idx ? 4 : 2.2,
                  })
                : null),
            barDays.map((d, i) =>
              h('text', {
                key: `x${i}`,
                className: 'tpw-axis',
                'data-active': idx != null && dayIdx === i ? 'true' : 'false',
                x: g.x(d.center),
                y: g.H - 10,
                textAnchor: 'middle',
              }, d.label)),
            h('rect', {
              className: 'tpw-hit',
              'data-tp': 'trend-hit',
              'data-points': String(g.n),
              'data-plot-x': String(g.pad.l),
              'data-plot-w': String(g.plotW),
              x: g.pad.l,
              y: g.pad.t,
              width: g.plotW,
              height: g.plotH,
            }),
          ),
          tip
            ? h(ChartTip, {
                header: tip.header,
                cost: tip.cost,
                dayLabel: tip.dayLabel,
                rows: tip.rows,
                fmtBar,
                leftPct: tip.leftPct,
                topPct: tip.topPct,
                tipH: tip.tipH,
                flipX: tip.leftPct > CHART.tipFlipAt,
              })
            : null,
        ),
      );
    }

    function TrendCard({ trend, account }) {
      const [view, setView] = useState('total');
      const data = trend?.data;
      const models = data?.models ?? [];
      const loggedIn = Boolean(account?.loggedIn);
      const sel = view === 'total' ? null : models.find((m) => m.slug === view) ?? null;

      const options = [
        { value: 'total', label: '总体费用' },
        ...models.map((m) => ({ value: m.slug, label: m.name })),
      ];

      const combo = () => {
        if (!data) return null;
        const base = {
          barCenters: data.barCenters,
          barDays: data.barDays,
          bucketTimes: data.bucketTimes,
          bucketHours: data.bucketHours,
        };
        if (!sel) {
          return h(TrendCombo, {
            ...base,
            line: { values: data.overall.cost },
            bars: [{ key: 'req', values: data.overallDays.requests, total: data.total.requests }],
            fmtBar: fmtInt,
          });
        }
        return h(TrendCombo, {
          ...base,
          line: { values: sel.cost },
          // 柱序：输入、缓存命中、输出
          bars: [
            { key: 'in', values: sel.days.input, total: sel.sub.input },
            { key: 'cache', values: sel.days.cache, total: sel.sub.cache },
            { key: 'out', values: sel.days.output, total: sel.sub.output },
          ],
          barLog: true,
        });
      };

      return h(
        'div',
        { className: 'tpw-card', 'data-tp': 'trend-card' },
        h('div', { className: 'tpw-row tpw-mb8' },
          h('div', { className: 'tpw-h2-left' }, '用量趋势'),
          h('div', { className: 'tpw-grow' }),
          loggedIn && data
            ? h(Dropdown, { value: view, options, size: 'sm', onChange: setView, testid: 'trend-view' })
            : null,
        ),
        !loggedIn ? null : !data
          ? h('div', { className: 'tpw-meta' }, trend?.loading ? '加载中…' : '暂无数据')
          : combo(),
        data?.truncated
          ? h('div', { className: 'tpw-meta', 'data-tp': 'trend-truncated' }, '日志量超出单次抓取上限，最早几天可能偏少')
          : null,
        trend?.error ? h('div', { className: 'tpw-err', 'data-tp': 'trend-error' }, trend.error) : null,
      );
    }

    // --------------------------------------------------------------- 容器

    function Section() {
      const { status, uiErr, busy, refresh, saveSettings, applyStatus, reload } = useStatus();
      /** 'idle' | 'picker' | 'edit'，三态互斥。 */
      const [mode, setMode] = useState('idle');
      const [draft, setDraft] = useState(null);
      const [opErr, setOpErr] = useState(null);

      const settings = status?.settings ?? null;
      const table = status?.table ?? [];

      const openEdit = (row) => {
        setDraft(draftFromRow(row));
        setOpErr(null);
        setMode('edit');
      };
      const openPicker = () => setMode((m) => (m === 'picker' ? 'idle' : 'picker'));
      const close = () => {
        setMode('idle');
        setDraft(null);
      };

      const saveDraft = async () => {
        setOpErr(null);
        try {
          applyStatus(await post(API.model, payloadOf(draft)));
          close();
        } catch (e) {
          setOpErr(String(e.message ?? e));
        }
      };

      const removeModel = async (id) => {
        setOpErr(null);
        try {
          applyStatus(await post(API.model, { id, remove: true }));
          close();
        } catch (e) {
          setOpErr(String(e.message ?? e));
        }
      };

      return h(
        'div',
        { className: 'tpw-page' },
        h(StatusCard, { status, uiErr, opErr, busy, onRefresh: refresh }),
        h(KeyCard, { settings, onSave: saveSettings }),
        h(AccountCard, { account: status?.account ?? null, applyStatus, reload }),
        status?.account?.loggedIn
          ? h(TrendCard, { trend: status?.account?.trend ?? null, account: status?.account ?? null })
          : null,
        h(AutoCard, { settings, onSave: saveSettings }),
        h(ModelTable, {
          table,
          mode,
          draft,
          setDraft,
          onEdit: openEdit,
          onClose: close,
          onSave: saveDraft,
          onRemove: removeModel,
          onTogglePicker: openPicker,
          applyStatus,
        }),
      );
    }

    /**
     * 品牌标：2×2 圆角块 + 8° 横向切变。
     * 与 icon.svg 同源。
     */
    const MARK = {
      plate: '#F6F6F7',
      ink: '#0B0B0C',
      brand: '#6F2BF6',
      transform: 'translate(4.16 16.95) scale(0.25288) skewX(-8.14)',
      blocks: [
        { x: 70.6, y: 13, w: 38.3, h: 38, fill: 'ink' },
        { x: 125.7, y: 13, w: 77.2, h: 38, fill: 'brand' },
        { x: 34.3, y: 68, w: 77, h: 38, fill: 'brand' },
        { x: 128.4, y: 68, w: 38.3, h: 38, fill: 'ink' },
      ],
    };

    function TokenPlusIcon({ size = 16 }) {
      const s = Math.max(12, Math.round(size ?? 16));
      return h(
        'svg',
        {
          width: s,
          height: s,
          viewBox: '0 0 64 64',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block', borderRadius: `${Math.round(s * 0.22)}px` },
        },
        h('rect', { width: 64, height: 64, rx: 14, fill: MARK.plate }),
        h('g', { transform: MARK.transform },
          MARK.blocks.map((b, i) =>
            h('rect', {
              key: `b${i}`,
              x: b.x,
              y: b.y,
              width: b.w,
              height: b.h,
              rx: 9,
              fill: b.fill === 'ink' ? MARK.ink : MARK.brand,
            }))),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(injectStyle);
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'tokenplus-price',
          order: 36,
          label: 'TokenPlus',
        }, Section));
        // id 与 section id 保持一致
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'tokenplus-price',
          order: 36,
        }, TokenPlusIcon));
      },
    };
  },
});