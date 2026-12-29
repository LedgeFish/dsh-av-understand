// S2: resolve Douyin/Bilibili links -> metadata + media URLs -> download -> ffprobe validate.
// The downloaded local file then enters the unchanged S1 coarse pipeline.

import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  BROWSER_UA, DOUYIN_API_BASE, DOUYIN_NOT_LOGIN_CODES, bilibiliRefFromUrl, detectPlatform,
  bilibiliMetadata, douyinIdFromUrl, douyinMetadata, followRedirects, hostOf, pickBilibiliCover, pickDouyinCover, pickDouyinVideo, uniq,
} from './links.js';
import { acquireDouyinPage, evaluateInPage } from './browser.js';
import { commentReasonText, fetchBilibiliComments, fetchDouyinComments } from './comments.js';
import { loadStoryboard } from './runtime.js';

const execFileAsync = promisify(execFile);

export class SourceError extends Error {
  constructor(code, message, { retryable = false, hint = '' } = {}) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.retryable = retryable;
    if (hint) this.hint = hint;
  }
}

function fail(code, message, opts) { throw new SourceError(code, message, opts); }

async function readJsonResponse(res, label) {
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) fail('login_required', `${label} 需要登录（HTTP 401）`);
    if (res.status === 403 || res.status === 412) fail('risk_control', `${label} 被风控拦截（HTTP ${res.status}）`);
    if (res.status === 404) fail('source_unavailable', `${label} 不存在或已删除（HTTP 404）`);
    fail('network_error', `${label} 返回 HTTP ${res.status}`, { retryable: res.status >= 500 });
  }
  try { return JSON.parse(text); } catch { fail('risk_control', `${label} 返回的不是 JSON（可能被风控或需要验证）`); }
}

// ---------- Douyin ----------

export async function resolveDouyin(job, { config = {}, manager, log, acquirePage = acquireDouyinPage, evaluate = evaluateInPage } = {}) {
  let pageUrl = job.inputUrl;
  let id = douyinIdFromUrl(pageUrl);
  if (!id) {
    try { pageUrl = await followRedirects(pageUrl); }
    catch (e) { throw new SourceError(e.code || 'network_error', `抖音短链解析失败：${e.message}`, { retryable: e.retryable !== false }); }
    id = douyinIdFromUrl(pageUrl);
  }
  if (!id) fail('unsupported_link', `无法从链接中识别抖音视频 id：${pageUrl}`);
  await manager.log(job, `douyin: aweme_id=${id}`);

  let browser;
  try {
    browser = await acquirePage(config, { log: (m) => manager.log(job, m) });
  } catch (e) {
    throw new SourceError(e.code || 'browser_unavailable', e.message, { retryable: false, hint: '启动 Aurabot 抖音浏览器并保持登录，或让 avu 自带浏览器登录一次抖音。' });
  }
  await manager.log(job, `douyin: using browser ${browser.source} (port ${browser.port})`);

  const u = new URL('https://www.douyin.com/aweme/v1/web/aweme/detail/');
  for (const [k, v] of Object.entries({ ...DOUYIN_API_BASE, aweme_id: id })) u.searchParams.set(k, String(v));
  const expr = `fetch(${JSON.stringify(u.toString())}, { credentials: 'include' }).then(async (r) => ({ status: r.status, text: await r.text() }))`;
  let api;
  let lastEvalError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { api = await evaluate(browser.page.webSocketDebuggerUrl, expr, { timeoutMs: 25000 }); lastEvalError = null; break; }
    catch (e) {
      lastEvalError = e;
      // A freshly launched Edge may still be settling its network stack: retry briefly on fetch failures.
      if (!/Failed to fetch|超时/i.test(String(e.message)) || attempt === 2) break;
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  if (lastEvalError) throw new SourceError('browser_unavailable', `抖音详情接口调用失败：${lastEvalError.message}`);
  if (!api || typeof api !== 'object') fail('browser_unavailable', '抖音详情接口没有返回内容');
  if (api.status === 401) fail('login_required', '抖音详情接口要求登录（HTTP 401）');
  if (api.status === 403 || api.status === 412) fail('risk_control', `抖音详情接口被风控拦截（HTTP ${api.status}）`);
  if (api.status !== 200) fail('network_error', `抖音详情接口返回 HTTP ${api.status}`, { retryable: api.status >= 500 });
  if (!api.text) fail('risk_control', '抖音详情接口返回空内容：可能未登录或触发风控，请在已登录的抖音浏览器中确认账号状态后再试');
  let json;
  try { json = JSON.parse(api.text); } catch { fail('risk_control', '抖音详情接口返回的不是 JSON（可能被风控）'); }
  const sc = Number(json.status_code || 0);
  if (DOUYIN_NOT_LOGIN_CODES.has(sc)) fail('login_required', `抖音未登录（status_code=${sc}），请先登录抖音浏览器`);
  if (sc) fail('risk_control', `抖音接口出错（status_code=${sc}）：${json.status_msg || '未知原因'}`);
  const a = json.aweme_detail;
  if (!a) fail('source_unavailable', '抖音作品不存在、已删除、私密或为直播，无法解析');
  if (a.is_ads || a.cell_room || a.is_live || a.live_reason) fail('unsupported_link', '这是广告或直播内容，没有可下载的视频');
  if (Array.isArray(a.images) && a.images.length > 0) fail('unsupported_link', '这是抖音图文作品，没有视频内容');
  const { urls, quality } = pickDouyinVideo(a.video);
  if (!urls.length) fail('expired', '抖音未返回可下载的视频地址（可能已失效或无权限）', { retryable: true });
  let meta;
  let metadataStatus = 'ok';
  let metadataReason = '';
  let metadataMessage = '';
  try { meta = douyinMetadata(a); }
  catch (e) {
    metadataStatus = 'failed'; metadataReason = 'mapping_failed'; metadataMessage = commentReasonText('mapping_failed');
    meta = { awemeId: String(a?.aweme_id || id) };
  }
  // Hot comments are opt-in (default off); when enabled, any failure is recorded and never blocks the source.
  const fetchHotComments = config.fetchHotComments === true;
  let comments;
  if (fetchHotComments) {
    try {
      comments = await fetchDouyinComments({ pageWs: browser.page.webSocketDebuggerUrl, awemeId: String(a?.aweme_id || id), evaluate });
    } catch (e) {
      comments = { hotComments: [], commentsStatus: 'failed', commentsReason: 'internal_error', commentsMessage: commentReasonText('internal_error') };
    }
    await manager.log(job, comments.commentsStatus === 'ok'
      ? `douyin comments: ok (${comments.hotComments.length})`
      : `douyin comments: ${comments.commentsStatus}${comments.commentsReason ? ` (${comments.commentsReason})` : ''} — coarse/inspect continue`);
  }
  const metadata = {
    ...meta,
    metadataStatus,
    ...(metadataReason ? { metadataReason } : {}),
    ...(metadataMessage ? { metadataMessage } : {}),
    ...(fetchHotComments ? comments : {}),
  };
  return {
    kind: 'douyin',
    ...meta,
    id: meta.awemeId || id,
    pageUrl: `https://www.douyin.com/video/${meta.awemeId || id}`,
    mediaUrls: urls,
    quality,
    coverUrls: pickDouyinCover(a.video),
    metadata,
    browserSource: browser.source,
  };
}

// ---------- Bilibili ----------

const BILI_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com' };

async function biliGetJson(url, label, fetchImpl = fetch) {
  let res;
  try { res = await fetchImpl(url, { headers: BILI_HEADERS, signal: AbortSignal.timeout(15000) }); }
  catch (e) { fail('network_error', `${label} 请求失败：${e?.message ?? e}`, { retryable: true }); }
  return await readJsonResponse(res, label);
}

export async function resolveBilibili(job, { config = {}, manager, fetchImpl = fetch } = {}) {
  let pageUrl = job.inputUrl;
  let ref = bilibiliRefFromUrl(pageUrl);
  if (!ref) {
    try { pageUrl = await followRedirects(pageUrl); }
    catch (e) { throw new SourceError(e.code || 'network_error', `B站短链解析失败：${e.message}`, { retryable: e.retryable !== false }); }
    ref = bilibiliRefFromUrl(pageUrl);
  }
  if (!ref) fail('unsupported_link', `无法从链接中识别 B 站视频编号（BV/av）：${pageUrl}`);
  await manager.log(job, `bilibili: ${ref.bvid ? `bvid=${ref.bvid}` : `aid=${ref.aid}`} page=${ref.page}`);
  const viewQ = new URL('https://api.bilibili.com/x/web-interface/view');
  if (ref.bvid) viewQ.searchParams.set('bvid', ref.bvid); else viewQ.searchParams.set('aid', ref.aid);
  const view = await biliGetJson(viewQ.toString(), 'B站视频信息接口', fetchImpl);
  const vc = Number(view.code);
  if (vc === -101) fail('login_required', 'B站视频信息接口要求登录');
  if (vc === -403) fail('risk_control', 'B站视频信息接口被风控拦截');
  if (vc === -404 || vc === -400 || vc === 62002) fail('source_unavailable', `B站视频不存在、已删除或不可见（code=${vc}）`);
  if (vc !== 0 || !view.data) fail('risk_control', `B站视频信息接口出错（code=${vc}）：${view.message || '未知'}`, { retryable: vc === -500 });
  const d = view.data;
  const bvid = d.bvid || ref.bvid;
  const pages = Array.isArray(d.pages) ? d.pages : [];
  const page = pages[Math.min(Math.max(1, ref.page), Math.max(1, pages.length)) - 1] || { cid: d.cid, page: 1, part: '' };
  const cid = page.cid || d.cid;
  if (!cid) fail('source_unavailable', 'B站视频信息缺少 cid，无法获取播放地址');
  const playQ = new URL('https://api.bilibili.com/x/player/playurl');
  for (const [k, v] of Object.entries({ bvid, cid, qn: 64, fnver: 0, fnval: 0, fourk: 0, platform: 'html5', high_quality: 1 })) playQ.searchParams.set(k, String(v));
  const play = await biliGetJson(playQ.toString(), 'B站播放地址接口', fetchImpl);
  const pc = Number(play.code);
  if (pc === -101) fail('login_required', 'B站播放地址接口要求登录');
  if (pc === -403 || pc === -412) fail('risk_control', 'B站播放地址接口被风控拦截');
  if (pc !== 0 || !play.data) fail('risk_control', `B站播放地址接口出错（code=${pc}）：${play.message || '未知'}`, { retryable: pc === -500 });
  const durl = Array.isArray(play.data.durl) ? play.data.durl : [];
  const mediaUrls = uniq(durl.map((x) => x?.url).filter(Boolean));
  if (!mediaUrls.length) fail('expired', 'B站未返回可下载的媒体地址（可能受版权、地区或清晰度限制）', { retryable: true });
  const ext = /\.flv(\?|$)/i.test(mediaUrls[0]) ? 'flv' : 'mp4';
  const title = String(d.title || '').trim();
  const author = String(d.owner?.name || '').trim();
  const pageNo = Number(page.page || ref.page || 1);
  const baseMeta = {
    bvid: bvid || '', aid: Number(d.aid) || 0, cid: Number(cid), page: pageNo, pages: pages.length || 1,
    title, author, desc: String(d.desc || '').trim().slice(0, 500), durationMs: Number(d.duration) * 1000 || 0,
  };
  let meta;
  let metadataStatus = 'ok';
  let metadataReason = '';
  let metadataMessage = '';
  try { meta = bilibiliMetadata(d, { cid, page: pageNo }); }
  catch (e) {
    metadataStatus = 'failed'; metadataReason = 'mapping_failed'; metadataMessage = commentReasonText('mapping_failed');
    meta = { ...baseMeta };
  }
  // Hot comments are opt-in (default off); when enabled, failure is recorded and never fatal.
  const fetchHotComments = config.fetchHotComments === true;
  let comments;
  if (fetchHotComments) {
    try {
      comments = await fetchBilibiliComments({ aid: Number(d.aid) || Number(ref.aid) || 0, fetchImpl });
    } catch (e) {
      comments = { hotComments: [], commentsStatus: 'failed', commentsReason: 'internal_error', commentsMessage: commentReasonText('internal_error') };
    }
    await manager.log(job, comments.commentsStatus === 'ok'
      ? `bilibili comments: ok (${comments.hotComments.length})`
      : `bilibili comments: ${comments.commentsStatus}${comments.commentsReason ? ` (${comments.commentsReason})` : ''} — coarse/inspect continue`);
  }
  const metadata = {
    ...meta,
    metadataStatus,
    ...(metadataReason ? { metadataReason } : {}),
    ...(metadataMessage ? { metadataMessage } : {}),
    ...(fetchHotComments ? comments : {}),
  };
  return {
    kind: 'bilibili',
    id: bvid || String(d.aid || ref.aid || ''),
    bvid: bvid || '',
    aid: Number(d.aid) || 0,
    cid: Number(cid),
    page: pageNo,
    pages: pages.length || 1,
    title,
    author,
    desc: String(d.desc || '').trim().slice(0, 500),
    durationMs: Number(d.duration) * 1000 || 0,
    pageUrl: `https://www.bilibili.com/video/${bvid || `av${d.aid}`}${Number(page.page || ref.page) > 1 ? `?p=${page.page || ref.page}` : ''}`,
    mediaUrls,
    coverUrls: pickBilibiliCover(d),
    segments: mediaUrls.length,
    ext,
    quality: { qn: Number(play.data.quality) || 0, format: play.data.format || '', description: play.data.accept_description?.[0] || '' },
    metadata,
  };
}

// ---------- Download ----------

function platformHeaders(kind) {
  return {
    'user-agent': BROWSER_UA,
    referer: kind === 'bilibili' ? 'https://www.bilibili.com/' : 'https://www.douyin.com/',
    accept: '*/*',
  };
}

// ---------- Cover image ----------

function imageExt(buf, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('image/png')) return 'png';
  if (ct.includes('image/webp')) return 'webp';
  if (ct.includes('image/gif')) return 'gif';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'jpg';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 4 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  return null;
}

/** Download the platform cover to source/cover.<ext>; returns safe metadata only (no URL). */
async function downloadCover(urls, destDir, { headers, timeoutMs = 20000, maxBytes = 15 * 1024 * 1024 } = {}) {
  let lastErr = null;
  for (const url of urls || []) {
    try {
      const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        try { await res.body?.cancel(); } catch { /* ignore */ }
        continue;
      }
      const ct = String(res.headers.get('content-type') || '');
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) { lastErr = new Error('返回空内容'); continue; }
      if (buf.length > maxBytes) { lastErr = new Error(`图片超过上限 ${maxBytes} 字节`); continue; }
      const ext = imageExt(buf, ct);
      if (!ext) { lastErr = new Error(`返回的不是可识别图片（content-type=${ct || '未知'}）`); continue; }
      const name = `cover.${ext}`;
      await writeFile(join(destDir, name), buf);
      return { file: `source/${name}`, bytes: buf.length, contentType: ct || `image/${ext}` };
    } catch (e) { lastErr = e; }
  }
  const err = new Error(`封面下载失败：${lastErr?.message ?? '未知'}`);
  err.code = 'cover_failed';
  throw err;
}

async function downloadOne(url, dest, { headers, maxBytes = 2 * 1024 * 1024 * 1024, timeoutMs = 10 * 60 * 1000, signal } = {}) {
  const part = `${dest}.part`;
  let res;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const fetchSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
  try { res = await fetch(url, { headers, redirect: 'follow', signal: fetchSignal }); }
  catch (e) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
    const err = new Error(`下载请求失败：${e?.message ?? e}`); err.code = 'download_failed'; err.retryable = true; throw err;
  }
  if (!res.ok) {
    const err = new Error(`下载返回 HTTP ${res.status}`);
    err.code = [403, 404, 410].includes(res.status) ? 'expired' : 'download_failed';
    err.retryable = true;
    try { await res.body?.cancel(); } catch { /* ignore */ }
    throw err;
  }
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    const err = new Error(`下载地址返回了 ${ct}，不是视频流（可能已失效）`);
    err.code = 'expired'; err.retryable = true; throw err;
  }
  const total = Number(res.headers.get('content-length') || 0);
  if (total > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    const err = new Error(`视频大小 ${total} 字节超过上限 ${maxBytes}`); err.code = 'download_failed'; throw err;
  }
  let bytes = 0;
  try {
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        if (bytes > maxBytes) return cb(new Error('超过下载大小上限'));
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(part));
  } catch (e) {
    await rm(part, { force: true }).catch(() => {});
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
    const err = new Error(`下载中断：${e?.message ?? e}`); err.code = 'download_failed'; err.retryable = true; throw err;
  }
  await rename(part, dest);
  return { bytes, contentType: ct, contentLength: total };
}

async function downloadWithFallback(urls, dest, opts, { log } = {}) {
  let lastErr = null;
  for (let i = 0; i < urls.length; i += 1) {
    try {
      if (opts?.signal?.aborted) throw opts.signal.reason instanceof Error ? opts.signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
      if (i > 0) log?.(`download: retrying with fallback URL #${i + 1}`);
      return await downloadOne(urls[i], dest, opts);
    } catch (e) {
      if (opts?.signal?.aborted) throw e;
      lastErr = e;
      log?.(`download: attempt #${i + 1} failed (${e.code || 'error'}): ${String(e.message).slice(0, 160)}`);
    }
  }
  const err = new Error(`所有下载地址均失败：${lastErr?.message ?? '未知'}`);
  err.code = lastErr?.code || 'download_failed';
  err.retryable = lastErr?.retryable === true;
  throw err;
}

async function concatSegments(parts, dest, { config = {}, log, signal } = {}) {
  const listFile = `${dest}.concat.txt`;
  const lines = parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
  await writeFile(listFile, `${lines.join('\n')}\n`, 'utf8');
  const exe = config.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
    await execFileAsync(exe, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', dest], { timeout: 180000, windowsHide: true, ...(signal ? { signal } : {}) });
  } catch (e) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
    const err = new Error(`B站分段流合并失败：${e?.stderr || e?.message || e}`); err.code = 'decode_failed'; throw err;
  } finally {
    await rm(listFile, { force: true }).catch(() => {});
  }
}

// ---------- Orchestration ----------

/** Resolve + download + validate a URL job in place. Sets job.input to the local file on success. */
export async function resolveJobSource(job, { config = {}, manager, signal } = {}) {
  const platform = detectPlatform(job.inputUrl);
  const log = (m) => manager.log(job, m);
  try {
    signal?.throwIfAborted?.();
    await manager.setStage(job, 'resolving');
    let resolved;
    if (platform === 'douyin') resolved = await resolveDouyin(job, { config, manager });
    else if (platform === 'bilibili') resolved = await resolveBilibili(job, { config, manager });
    else fail('unsupported_link', `不支持的链接：${job.inputUrl}。目前仅支持抖音（douyin.com / v.douyin.com）和 B 站（bilibili.com / b23.tv）视频链接。`);
    await manager.log(job, `resolved: kind=${resolved.kind} id=${resolved.id} title=${JSON.stringify(resolved.title || '').slice(0, 120)} author=${JSON.stringify(resolved.author || '').slice(0, 80)} mediaUrls=${resolved.mediaUrls.length}`);
    signal?.throwIfAborted?.();

    const sourceDir = join(job.dir, 'source');
    await mkdir(sourceDir, { recursive: true });
    await manager.setStage(job, 'downloading', { note: `${resolved.kind} ${resolved.id} (${resolved.mediaUrls.length} url${resolved.mediaUrls.length > 1 ? 's' : ''})` });
    const ext = resolved.ext || 'mp4';
    const localName = `${resolved.kind}_${resolved.id}.${ext}`;
    const dest = join(sourceDir, localName);
    const dlOpts = { headers: platformHeaders(resolved.kind), maxBytes: Number(config.maxDownloadBytes) || 2 * 1024 * 1024 * 1024, timeoutMs: Number(config.downloadTimeoutMs) || 10 * 60 * 1000, ...(signal ? { signal } : {}) };
    let dl;
    if (resolved.segments > 1) {
      const partsDir = join(sourceDir, 'parts');
      await mkdir(partsDir, { recursive: true });
      const parts = [];
      let total = 0;
      for (let i = 0; i < resolved.mediaUrls.length; i += 1) {
        const partDest = join(partsDir, `part-${String(i + 1).padStart(3, '0')}.${ext}`);
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
        const r = await downloadOne(resolved.mediaUrls[i], partDest, dlOpts);
        total += r.bytes; parts.push(partDest);
        await log(`download: segment ${i + 1}/${resolved.mediaUrls.length} ok (${r.bytes} bytes)`);
      }
      await concatSegments(parts, dest, { config, log, signal });
      await rm(partsDir, { recursive: true, force: true }).catch(() => {});
      dl = { bytes: total, segments: parts.length };
    } else {
      dl = await downloadWithFallback(resolved.mediaUrls, dest, dlOpts, { log });
    }
    await log(`download ok: ${localName} (${dl.bytes} bytes)`);
    signal?.throwIfAborted?.();

    await manager.setStage(job, 'validating');
    let probe;
    try {
      const sb = await loadStoryboard();
      probe = await sb.probeVideo(dest);
    } catch (e) {
      throw new SourceError('decode_failed', `下载完成但 ffprobe 无法读取（文件可能损坏或不是视频）：${String(e?.message ?? e).slice(0, 300)}`);
    }
    if (!probe || !(Number(probe.duration) > 0) || !(Number(probe.width) > 0) || !(Number(probe.height) > 0)) {
      throw new SourceError('decode_failed', '下载完成但无法读取有效的视频元数据（duration/width/height），文件可能不是有效视频');
    }
    await log(`validate ok: ${probe.width}x${probe.height} ${Number(probe.duration).toFixed(2)}s`);

    let cover = null;
    signal?.throwIfAborted?.();
    if (Array.isArray(resolved.coverUrls) && resolved.coverUrls.length) {
      try {
        cover = await downloadCover(resolved.coverUrls, sourceDir, { headers: platformHeaders(resolved.kind) });
        await log(`cover ok: ${cover.file} (${cover.bytes} bytes, ${cover.contentType})`);
      } catch (e) {
        await log(`cover unavailable: ${String(e?.message ?? e).slice(0, 200)}`);
      }
    } else {
      await log('cover unavailable: platform returned no cover image');
    }

    // Safe metadata only: no signed media URLs, no cookies, no request headers.
    job.sourceInfo = {
      kind: resolved.kind,
      input: job.inputRaw ?? job.inputUrl,
      url: job.inputUrl,
      pageUrl: resolved.pageUrl,
      id: resolved.id,
      ...(resolved.bvid ? { bvid: resolved.bvid } : {}),
      ...(resolved.cid ? { cid: resolved.cid, page: resolved.page } : {}),
      title: resolved.title || job.inputShare?.title || '',
      author: resolved.author || '',
      ...(job.inputShare?.title ? { shareTitle: job.inputShare.title } : {}),
      ...(Array.isArray(job.inputShare?.tags) && job.inputShare.tags.length ? { shareTags: job.inputShare.tags } : {}),
      ...(resolved.desc ? { desc: resolved.desc } : {}),
      ...(resolved.durationMs ? { durationMs: resolved.durationMs } : {}),
      quality: resolved.quality || {},
      ...(cover ? { cover } : {}),
      ...(cover ? {} : { coverUnavailable: true }),
      metadata: resolved.metadata || {},
      bytes: dl.bytes,
      ...(dl.segments ? { segments: dl.segments } : {}),
      downloadedAt: new Date().toISOString(),
    };
    job.input = dest;
    job.inputName = localName;
    await manager.persist(job);
    return job.sourceInfo;
  } catch (e) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Object.assign(new Error('cancelled'), { code: 'job/cancelled' });
    if (!(e instanceof SourceError)) {
      const wrapped = new SourceError(e.code || 'download_failed', String(e?.message ?? e));
      wrapped.stack = e.stack;
      throw wrapped;
    }
    throw e;
  }
}
