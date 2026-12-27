// Browser bridge for avu link resolution (S2).
// Candidates, in order: explicit CDP port -> already-open Aurabot douyin Edge (its profile dir DevToolsActivePort)
// -> avu's own persistent Edge profile (launched headed, off-screen, when not running).
// Only the debugging port and page origin are used; cookies are never read, logged or stored by avu.

import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE_CANDIDATES = [
  process.env.EDGE_PATH, process.env.CHROME_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

export function avuProfileDir() {
  return process.env.AVU_BROWSER_PROFILE_DIR || join(dshHome(), 'plugins-data', 'avu', 'browser-profile');
}

export function aurabotDouyinProfileDir() {
  return join(dshHome(), 'plugins-data', 'aurabot', 'douyin', 'edge-profile');
}

export function findBrowser(explicit = '', exists = existsSync) {
  if (explicit && exists(explicit)) return explicit;
  return EDGE_CANDIDATES.find((p) => exists(p)) || '';
}

export function readDevToolsPort(profileDir) {
  try {
    const n = Number(String(readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0].trim());
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
  } catch { return 0; }
}

async function cdpGet(port, path, ms = 2500) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function isAlive(port) {
  return Boolean(await cdpGet(port, '/json/version'));
}

async function listPages(port) {
  const list = await cdpGet(port, '/json/list');
  return Array.isArray(list) ? list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl) : [];
}

const DOUYIN_ORIGIN = /^https:\/\/www\.douyin\.com\//;

/** One CDP Runtime.evaluate against a page target; returns the JSON value. */
export async function evaluateInPage(webSocketDebuggerUrl, expression, { awaitPromise = true, timeoutMs = 30000 } = {}) {
  const WS = globalThis.WebSocket;
  if (!WS) throw new Error('当前 Node 没有 WebSocket（需要 Node 22+）');
  const ws = new WS(webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('连接浏览器页面超时')), 8000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('连接浏览器页面失败')); }, { once: true });
    });
    const id = 1;
    const reply = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('浏览器页面执行超时')), timeoutMs);
      ws.addEventListener('message', (ev) => {
        let msg; try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
        if (msg.id !== id) return;
        clearTimeout(t); resolve(msg);
      });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise, returnByValue: true } }));
    });
    if (reply.error) throw new Error(`浏览器执行出错：${reply.error.message || 'CDP error'}`);
    if (reply.result?.exceptionDetails) {
      const d = reply.result.exceptionDetails;
      throw new Error(`浏览器页面脚本出错：${d.exception?.description || d.text || 'exception'}`);
    }
    return reply.result?.result?.value;
  } finally {
    try { ws.close(); } catch { /* ignore */ }
  }
}

async function ensureDouyinPage(port, { create = false, waitMs = 15000 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const pages = await listPages(port);
    const hit = pages.find((p) => DOUYIN_ORIGIN.test(p.url || ''));
    if (hit) return hit;
    if (create) {
      try {
        await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent('https://www.douyin.com/')}`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
      } catch { /* already opened or unsupported; keep polling */ }
      create = false;
    }
    if (Date.now() >= deadline) return null;
    await sleep(400);
  }
}

/** Wait until the page has finished loading (new tabs / freshly launched Edge are not ready immediately). */
async function waitPageReady(webSocketDebuggerUrl, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const state = await evaluateInPage(webSocketDebuggerUrl, 'document.readyState', { awaitPromise: false, timeoutMs: 5000 });
      if (state === 'complete') return true;
    } catch { /* target not attached yet */ }
    if (Date.now() >= deadline) return false;
    await sleep(300);
  }
}

/**
 * Launch avu's own persistent Edge/Chrome. Exported with injectable dependencies so the
 * asynchronous spawn failure / timeout cleanup can be regression-tested without opening a browser.
 * @param {any} config
 * @param {{ spawn?: typeof spawn, find?: typeof findBrowser, readPort?: typeof readDevToolsPort, alive?: typeof isAlive, sleep?: typeof sleep, mkdir?: typeof mkdir, now?: () => number, launchTimeoutMs?: number }} [deps]
 */
export async function launchOwnBrowser(config = {}, deps = {}) {
  const spawnImpl = deps.spawn ?? spawn;
  const find = deps.find ?? findBrowser;
  const readPort = deps.readPort ?? readDevToolsPort;
  const alive = deps.alive ?? isAlive;
  const sleepFn = deps.sleep ?? sleep;
  const now = deps.now ?? Date.now;
  const mkdirImpl = deps.mkdir ?? mkdir;
  const launchTimeoutMs = Number.isFinite(deps.launchTimeoutMs) ? deps.launchTimeoutMs : 30000;
  const profileDir = config.browserProfileDir || avuProfileDir();
  const exe = find(config.browserPath || '');
  if (!exe) {
    const e = new Error('本机未找到 Edge/Chrome，无法启动 avu 自带浏览器');
    e.code = 'browser_unavailable';
    throw e;
  }
  await mkdirImpl(profileDir, { recursive: true });
  const args = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-features=Translate,MediaRouter,CalculateNativeWinOcclusion',
    '--window-size=1280,860', '--window-position=-2400,-2400',
    'https://www.douyin.com/',
  ];
  let child;
  let spawnError = null;
  try {
    child = spawnImpl(exe, args, { detached: true, stdio: 'ignore', windowsHide: true });
  } catch (e) {
    const err = new Error(`avu 自带浏览器启动失败：${e?.message ?? e}`);
    err.code = 'browser_unavailable'; err.cause = e;
    throw err;
  }
  if (!child || typeof child.on !== 'function') {
    const e = new Error('avu 自带浏览器启动失败：spawn 未返回子进程');
    e.code = 'browser_unavailable';
    throw e;
  }
  // H-2: spawn errors (ENOENT/EACCES/...) are emitted asynchronously. Without this listener Node
  // would crash with an unhandled 'error' event. Remember the error so the wait loop can fail fast.
  child.on('error', (e) => { spawnError = e; });
  child.unref?.();
  const killChild = () => {
    try { if (child.exitCode == null && child.signalCode == null) child.kill(); } catch { /* already gone */ }
  };
  try {
    const deadline = now() + launchTimeoutMs;
    for (;;) {
      if (spawnError) {
        const e = new Error(`avu 自带浏览器启动失败：${spawnError.message || spawnError}`);
        e.code = 'browser_unavailable'; e.cause = spawnError;
        throw e;
      }
      const port = readPort(profileDir);
      if (port && await alive(port)) return port;
      if (now() >= deadline) {
        const e = new Error(`avu 自带浏览器启动超时（资料目录 ${profileDir}）`);
        e.code = 'browser_unavailable';
        throw e;
      }
      await sleepFn(500);
    }
  } catch (e) {
    // H-2: a timed-out/failed launch must not leave a detached browser process behind.
    killChild();
    throw e;
  }
}

/** Ordered candidate ports. Each entry: { port, source, profileDir? } */
export function candidatePorts(config = {}) {
  const list = [];
  const explicit = Number(config.browserCdpPort || process.env.AVU_BROWSER_CDP_PORT || 0);
  if (explicit > 0) list.push({ port: explicit, source: 'explicit' });
  if (process.env.AVU_BROWSER_OWN !== '1' && config.useAurabotBrowser !== false) {
    const p = readDevToolsPort(aurabotDouyinProfileDir());
    if (p > 0 && p !== explicit) list.push({ port: p, source: 'aurabot-douyin-edge', profileDir: aurabotDouyinProfileDir() });
  }
  const ownDir = config.browserProfileDir || avuProfileDir();
  const ownPort = readDevToolsPort(ownDir);
  if (ownPort > 0 && !list.some((x) => x.port === ownPort)) list.push({ port: ownPort, source: 'avu-edge', profileDir: ownDir, own: true });
  return list;
}

/** Find a browser page on https://www.douyin.com/ (launching avu's own Edge if needed). */
export async function acquireDouyinPage(config = {}, { log } = {}) {
  const tried = [];
  for (const c of candidatePorts(config)) {
    if (!(await isAlive(c.port))) { tried.push(`${c.source}:${c.port} 无响应`); continue; }
    const page = await ensureDouyinPage(c.port, { create: c.source !== 'aurabot-douyin-edge', waitMs: c.own || c.source === 'explicit' ? 8000 : 1500 });
    if (page && await waitPageReady(page.webSocketDebuggerUrl, 15000)) return { port: c.port, source: c.source, page };
    tried.push(page ? `${c.source}:${c.port} 页面未就绪` : `${c.source}:${c.port} 无抖音页面`);
  }
  // No usable running browser: launch avu's own persistent Edge off-screen.
  try {
    const port = await launchOwnBrowser(config);
    log?.(`browser: launched avu Edge on port ${port}`);
    const page = await ensureDouyinPage(port, { create: true, waitMs: 20000 });
    if (page && await waitPageReady(page.webSocketDebuggerUrl, 20000)) return { port, source: 'avu-edge-launched', page };
    tried.push('avu-edge: 启动后没有抖音页面或页面未就绪');
  } catch (e) { tried.push(`avu-edge: ${e?.message ?? e}`); }
  const err = new Error(`没有可用的浏览器来解析抖音（已尝试：${tried.join('；') || '无候选'}）。请先启动已登录的 Aurabot 抖音浏览器，或让 avu 自带浏览器完成登录。`);
  err.code = 'browser_unavailable';
  throw err;
}

// For diagnostics/tests: check which candidate ports are currently alive.
export async function probeBrowsers(config = {}) {
  const out = [];
  for (const c of candidatePorts(config)) out.push({ ...c, alive: await isAlive(c.port) });
  return out;
}
