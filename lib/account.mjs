/**
 * account.mjs —— TokenPlus 账户：弹窗登录 + 余额/账单取数
 *
 * 登录使用一次性 profile 的浏览器窗口，
 * 登录态写入该 profile 的 Cookie，
 * 由 CDP 读出后关闭窗口并删除 profile。
 *
 * 只依赖 Node 内置能力（spawn / fetch / 全局 WebSocket）。
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** TokenPlus 站点根域。 */
const BASE = 'https://www.tokenplus.cn';
const LOGIN_URL = `${BASE}/account/bills`;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

/**
 * 解析系统默认浏览器，不列举安装路径。
 *   Windows → 注册表 UrlAssociations\http\UserChoice 的 ProgId → 该 ProgId 的 open 命令
 *   Linux   → xdg-settings / xdg-mime 取默认浏览器 .desktop → 解析 Exec
 * 解析失败时报错，由调用方设置 TOKENPLUS_BROWSER。
 */

/** 读注册表一个键值；不存在返回 null。 */
function regQuery(key, value) {
  try {
    const args = value ? ['query', key, '/v', value] : ['query', key, '/ve'];
    const out = execFileSync('reg', args, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(/REG_SZ\s+(\S.*)/);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

/** 从命令行里抠出 exe 路径（兼容带引号与不带引号两种写法）。 */
const exeOf = (cmd) => cmd?.match(/^"([^"]+\.exe)"/i)?.[1] ?? cmd?.match(/^(\S+\.exe)/i)?.[1] ?? null;

/** Windows：默认浏览器的 ProgId → open 命令里的 exe。 */
function defaultBrowserWindows() {
  const userChoice = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice';
  const progId = regQuery(userChoice, 'ProgId');
  if (!progId) return null;
  const cmd =
    regQuery(`HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, '') ??
    regQuery(`HKLM\\Software\\Classes\\${progId}\\shell\\open\\command`, '');
  const exe = exeOf(cmd);
  return exe ? { exe, progId } : null;
}

/** Linux：默认浏览器的 .desktop 名 → Exec 里的可执行文件。 */
function defaultBrowserLinux() {
  const read = (args) => {
    try {
      return execFileSync(args[0], args.slice(1), {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  };
  // xdg-settings 给 .desktop 名；xdg-mime 给 x-scheme-handler/http 的默认处理者
  const desktop =
    read(['xdg-settings', 'get', 'default-web-browser']) ||
    read(['xdg-mime', 'query', 'default', 'x-scheme-handler/http']);
  if (!desktop) return null;

  const candidates = [
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'applications', desktop),
    join('/usr/share/applications', desktop),
    join('/usr/local/share/applications', desktop),
    join('/var/lib/flatpak/exports/share/applications', desktop),
  ];
  const file = candidates.find((p) => existsSync(p));
  if (!file) return null;

  // Exec= 可能带 %u / %U 占位符与前置环境变量
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((l) => /^Exec\s*=/.test(l));
  if (!line) return null;
  const exe = (line.slice(line.indexOf('=') + 1).trim().match(/^"?([^\s"]+)/)?.[1] ?? '').replace(/^["']|["']$/g, '');
  return exe && existsSync(exe) ? { exe, progId: desktop } : null;
}

/** 需要 Chromium 系浏览器（CDP）。 */
const CHROMIUM_RE = /(chrome|chromium|msedge|brave|helium|thorium|vivaldi|yandex)/i;

export function resolveBrowser() {
  const env = process.env.TOKENPLUS_BROWSER;
  if (env && existsSync(env)) return { exe: env, source: 'env' };

  const found = process.platform === 'win32'
    ? defaultBrowserWindows()
    : process.platform === 'linux'
      ? defaultBrowserLinux()
      : null;

  if (!found) {
    throw new Error('读不到系统默认浏览器，请用 TOKENPLUS_BROWSER 指定一个 Chromium 系浏览器的可执行文件路径');
  }
  if (!CHROMIUM_RE.test(found.exe)) {
    throw new Error(`默认浏览器不是 Chromium 系（${found.exe}），读不到 Cookie；请用 TOKENPLUS_BROWSER 指定 Chrome/Edge/Brave 等`);
  }
  return { exe: found.exe, source: `default:${found.progId}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** CDP 在浏览器级 target 上读全部 Cookie，再按域名过滤。 */
async function readCookies(port) {
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = await new Promise((res, rej) => {
    const s = new WebSocket(info.webSocketDebuggerUrl);
    s.onopen = () => res(s);
    s.onerror = () => rej(new Error('CDP 连接失败'));
  });
  try {
    const cookies = await new Promise((res, rej) => {
      const id = 1;
      const timer = setTimeout(() => rej(new Error('Storage.getCookies 超时')), 10000);
      ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id !== id) return;
        clearTimeout(timer);
        m.error ? rej(new Error(m.error.message)) : res(m.result.cookies ?? []);
      });
      ws.send(JSON.stringify({ id, method: 'Storage.getCookies', params: {} }));
    });
    return cookies.filter((c) => String(c.domain ?? '').replace(/^\./, '').endsWith('tokenplus.cn'));
  } finally {
    ws.close();
  }
}

const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join('; ');

async function httpJson(path, cookie, opts = {}) {  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      accept: 'application/json',
      'user-agent': UA,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 300);
  }
  return { ok: res.ok, status: res.status, body };
}

/** 会话有效 = auth/session 返回 200 且带用户信息。 */
async function hasSession(cookie) {
  if (!cookie) return false;
  const r = await httpJson('/portal/api/v1/auth/session', cookie);
  return r.ok;
}

async function freePort(start = 9411) {
  for (let p = start; p < start + 40; p++) {
    try {
      await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(300) });
    } catch {
      return p; // 连不上 = 端口空着
    }
  }
  throw new Error('没有空闲调试端口');
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(pid);
  } catch {
    /* 进程可能自己退了 */
  }
}

/**
 * 弹窗登录：等待登录成功后返回 Cookie 串。
 * @returns {Promise<string>}
 */
export async function login({ timeoutMs = 180000, log = () => {} } = {}) {
  const { exe, source } = resolveBrowser();
  const profile = mkdtempSync(join(tmpdir(), 'tp-login-'));
  const port = await freePort();
  // 调试端口无法复用正在使用的 profile，
  // 因此使用一次性 profile。
  log(`登录窗口：${exe}（来源 ${source}，一次性 profile）port=${port}`);
  const child = spawn(
    exe,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--no-default-browser-check',
      LOGIN_URL,
    ],
    { stdio: 'ignore' },
  );

  let lastErr = null;
  try {
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try {
        await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
        break;
      } catch {
        if (i === 59) throw new Error('浏览器未就绪');
      }
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(1500);
      try {
        const cookie = cookieHeader(await readCookies(port));
        if (await hasSession(cookie)) {
          log('登录成功，已取得会话');
          return cookie;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`登录超时${lastErr ? `（${lastErr.message}）` : ''}`);
  } finally {
    killTree(child.pid);
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 1500);
  }
}

/** 带会话 Cookie 的 GET，返回 { ok, status, body }，供其它模块复用。 */
export function apiGet(cookie, path) {
  return httpJson(path, cookie);
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * 取余额与账单。
 *   fund  → balance_amount / available_fund_amount / recharge_summary.total_amount
 *   bills → items[].amounts.{base_charge_amount,pricing_discount_amount,bill_amount,request_count}
 *           + accounting_period / status
 */
export async function fetchAccount(cookie, { log = () => {} } = {}) {
  const overview = await httpJson('/portal/api/v1/accounts/current/overview', cookie);
  if (overview.status === 401) return { expired: true };
  if (!overview.ok) throw new Error(`账户接口 ${overview.status}`);

  const o = overview.body?.data ?? overview.body ?? {};
  const accountId = o.id ?? o.account_id;
  if (!accountId) throw new Error('账户接口没返回 id');

  const fund = await httpJson(`/portal/api/v1/accounts/${encodeURIComponent(accountId)}/fund`, cookie);
  if (fund.status === 401) return { expired: true };
  const f = fund.body?.data ?? {};

  const billsRes = await httpJson(
    `/portal/api/v1/accounts/${encodeURIComponent(accountId)}/bills?page=1&page_size=6`,
    cookie,
  );
  if (billsRes.status === 401) return { expired: true };
  const items = billsRes.body?.data?.items ?? [];
  const periods = items.filter((it) => (it.record_type ?? 'period') === 'period');
  // 只取当前月与上个月
  const now = new Date();
  const ym = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const keep = new Set([ym(now), ym(new Date(now.getFullYear(), now.getMonth() - 1, 1))]);
  const bills = periods.filter((it) => keep.has(it.accounting_period)).map((it) => ({
    period: it.accounting_period ?? null,
    base: num(it.amounts?.base_charge_amount),
    discount: num(it.amounts?.pricing_discount_amount),
    bill: num(it.amounts?.bill_amount),
    // 没定稿的月份金额还会变，界面上标一下
    status: it.status ?? null,
    requests: num(it.amounts?.request_count),
    currency: it.currency_code ?? 'CNY',
  }));

  const currentPeriod = new Date().toISOString().slice(0, 7);
  const thisMonth = bills.find((b) => b.period === currentPeriod) ?? bills[0] ?? null;

  const balance = {
    available: num(f.available_fund_amount),
    balance: num(f.balance_amount),
    cash: num(f.cash_balance_amount),
    credit: num(f.available_credit_amount),
    frozen: num(f.frozen_amount),
    currency: f.currency_code ?? 'CNY',
    blocked: Boolean(f.spending_blocked),
    blockedReason: f.spending_block_reason || null,
    monthRecharge: num(f.recharge_summary?.current_month_amount),
    monthUsed: thisMonth?.bill ?? null,
    monthPeriod: thisMonth?.period ?? null,
    updatedAt: f.updated_at ?? null,
  };

  if (!bills.length) log('账单接口没有返回 period 记录');

  return { expired: false, accountId, accountName: o.name ?? null, balance, bills };
}

