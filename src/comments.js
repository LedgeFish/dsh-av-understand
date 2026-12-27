// S3.2: hot comments (Douyin in-page same-origin fetch; Bilibili anonymous buvid + WBI).
// Everything here is best-effort: callers merge the returned fragment into source.metadata and never
// let a comment failure abort coarse/inspect. No user cookie is read or written; no signed URL,
// cookie or signature parameter is ever placed in the returned/persisted fragment or its messages.
// For that reason persisted messages are a fixed reason->text table, never raw exception text.

import { createHash } from 'node:crypto';
import { BROWSER_UA, DOUYIN_API_BASE, DOUYIN_NOT_LOGIN_CODES } from './links.js';
import { evaluateInPage } from './browser.js';

export const HOT_COMMENT_LIMIT = 8;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const clean = (t, max = 120) => [...String(t ?? '').replace(/\s+/g, ' ').trim()].slice(0, max).join('');

// Fixed, credential-free descriptions. Raw network/page error text is deliberately never persisted.
const REASON_TEXT = {
  login_required: '平台要求登录，未获取热评',
  risk_control: '平台风控拦截，未获取热评',
  network_error: '网络请求失败，未获取热评',
  http_error: '平台返回非成功 HTTP 状态，未获取热评',
  empty_response: '平台返回空内容，未获取热评',
  invalid_json: '平台返回的不是 JSON，未获取热评',
  invalid_payload: '平台返回结构异常，未获取热评',
  platform_error: '平台接口返回错误码，未获取热评',
  comments_disabled: '评论区未开放或没有可展示的评论',
  browser_unavailable: '浏览器页面不可用，未获取热评',
  buvid_unavailable: '未取得匿名 buvid，未获取热评',
  wbi_unavailable: '未取得 WBI 签名 key，未获取热评',
  invalid_aid: '缺少 B站 aid，未获取热评',
  internal_error: '评论取数出现未预期错误，未获取热评',
  mapping_failed: '平台元数据整理失败',
};

export function commentReasonText(reason) {
  return REASON_TEXT[reason] || '未获取热评';
}

const ok = (items) => ({ hotComments: items, commentsStatus: 'ok' });
const unavailable = (reason) => ({
  hotComments: [], commentsStatus: 'unavailable', commentsReason: reason, commentsMessage: commentReasonText(reason),
});
const failed = (reason) => ({
  hotComments: [], commentsStatus: 'failed', commentsReason: reason, commentsMessage: commentReasonText(reason),
});

// Shared HTTP status mapping for the anonymous Bilibili stages (same as reply/wbi/main):
// 401 -> login_required (unavailable); 403/412 -> risk_control; other non-2xx -> http_error; null -> 2xx.
const bilibiliHttpFailure = (status) => {
  if (status === 401) return unavailable('login_required');
  if (status === 403 || status === 412) return failed('risk_control');
  if (!(status >= 200 && status < 300)) return failed('http_error');
  return null;
};

/** Sort by likes (desc), drop empty text, truncate to max. Shared by both platforms. */
export function sortTopComments(list, max = HOT_COMMENT_LIMIT) {
  const cap = Math.max(0, Number.isFinite(Number(max)) ? Math.floor(Number(max)) : HOT_COMMENT_LIMIT);
  return (Array.isArray(list) ? list : [])
    .map((c) => ({ name: clean(c?.name, 20), text: clean(c?.text, 120), likes: num(c?.likes) }))
    .filter((c) => c.text)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, cap);
}

// ---------- Douyin ----------

/** Parse a comment/list response body into hot comments: [{ name, text, likes }] sorted by likes. */
export function parseDouyinComments(json, { max = HOT_COMMENT_LIMIT } = {}) {
  const list = Array.isArray(json?.comments) ? json.comments : [];
  return sortTopComments(list.map((c) => ({ name: c?.user?.nickname, text: c?.text, likes: c?.digg_count })), max);
}

/** Map one in-page fetch result ({status,text}) to a metadata fragment; never throws. */
export function interpretDouyinComments(api, { max = HOT_COMMENT_LIMIT } = {}) {
  if (!api || typeof api !== 'object') return failed('empty_response');
  const status = Number(api.status || 0);
  if (status === 401) return unavailable('login_required');
  if (status === 403 || status === 412) return failed('risk_control');
  if (status !== 200) return failed('http_error');
  const text = String(api.text ?? '');
  if (!text.trim()) return failed('empty_response');
  let json;
  try { json = JSON.parse(text); } catch { return failed('invalid_json'); }
  const sc = Number(json?.status_code || 0);
  if (DOUYIN_NOT_LOGIN_CODES.has(sc)) return unavailable('login_required');
  if (sc) return failed('platform_error');
  return ok(parseDouyinComments(json, { max }));
}

export function douyinCommentUrl(awemeId) {
  const u = new URL('https://www.douyin.com/aweme/v1/web/comment/list/');
  for (const [k, v] of Object.entries({ ...DOUYIN_API_BASE, aweme_id: String(awemeId || ''), cursor: 0, count: 20, item_type: 0 })) u.searchParams.set(k, String(v));
  return u.toString();
}

/** Fetch hot comments in the existing Douyin browser page (same-origin, page signs the request itself). */
export async function fetchDouyinComments({
  pageWs, awemeId, max = HOT_COMMENT_LIMIT, evaluate = evaluateInPage, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (!pageWs) return unavailable('browser_unavailable');
  const expr = `fetch(${JSON.stringify(douyinCommentUrl(awemeId))}, { credentials: 'include' }).then(async (r) => ({ status: r.status, text: await r.text() }))`;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const api = await evaluate(pageWs, expr, { timeoutMs: 15000 });
      return interpretDouyinComments(api, { max });
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await sleep(500);
    }
  }
  return failed(lastErr ? 'browser_unavailable' : 'empty_response');
}

// ---------- Bilibili (anonymous buvid + WBI) ----------

const WBI_MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];
const BILI_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com' };

/** WBI signing (same algorithm as the platform web client). Output is used only for one request URL. */
export function wbiSign(params, imgKey, subKey, now = Date.now()) {
  const raw = String(imgKey || '') + String(subKey || '');
  const mixin = WBI_MIXIN.map((i) => raw[i]).join('').slice(0, 32);
  const p = { ...params, wts: Math.round(Number(now) / 1000) };
  const query = Object.keys(p).sort().map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g, ''))}`).join('&');
  return query + '&w_rid=' + createHash('md5').update(query + mixin).digest('hex');
}

/** Extract the two WBI keys from a nav response (nav works anonymously; code may be -101). */
export function parseWbiKeys(nav) {
  const d = nav && typeof nav.data === 'object' && nav.data ? nav.data : (nav || {});
  const key = (u) => String(u || '').split('/').pop().split('.')[0];
  const img = key(d?.wbi_img?.img_url);
  const sub = key(d?.wbi_img?.sub_url);
  return img && sub ? { img, sub } : null;
}

/** Parse reply/wbi/main data into hot comments sorted by likes. */
export function parseBilibiliReplies(json, { max = HOT_COMMENT_LIMIT } = {}) {
  const replies = Array.isArray(json?.data?.replies) ? json.data.replies : [];
  return sortTopComments(replies.map((r) => ({ name: r?.member?.uname, text: r?.content?.message, likes: r?.like })), max);
}

/** Map a parsed reply/wbi/main body to a metadata fragment; never throws. */
export function interpretBilibiliReplies(json, { max = HOT_COMMENT_LIMIT } = {}) {
  if (!json || typeof json !== 'object') return failed('empty_response');
  const code = Number(json.code);
  if (code === 0) {
    const data = json.data;
    if (!data || typeof data !== 'object') return failed('invalid_payload');
    if (data.replies === null || data.replies === undefined) return unavailable('comments_disabled');
    if (!Array.isArray(data.replies)) return failed('invalid_payload');
    return ok(parseBilibiliReplies(json, { max }));
  }
  if (code === -101) return unavailable('login_required');
  if (code === -404) return unavailable('comments_disabled');
  if (code === -403 || code === -412) return failed('risk_control');
  return failed('platform_error');
}

/**
 * Anonymous hot comments: request an anonymous buvid3 from the public spi endpoint, take the WBI keys
 * from nav, then call reply/wbi/main (type=1, mode=3, plat=1, web_location=1315875). The anonymous
 * buvid is used as an in-memory request header only; it is never returned, logged or persisted.
 */
export async function fetchBilibiliComments({
  aid, max = HOT_COMMENT_LIMIT, fetchImpl = fetch, timeoutMs = 12000, now = () => Date.now(),
} = {}) {
  const oid = Number(aid) || 0;
  if (!(oid > 0)) return unavailable('invalid_aid');
  const sig = () => AbortSignal.timeout(timeoutMs);

  // 1) anonymous buvid3 (public fingerprint endpoint; no user cookie involved)
  let spi;
  try { spi = await fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', { headers: BILI_HEADERS, signal: sig() }); }
  catch { return failed('network_error'); }
  const spiHttp = bilibiliHttpFailure(Number(spi?.status ?? 0));
  if (spiHttp) return spiHttp;
  let spiJson = null;
  try { spiJson = await spi.json(); } catch { /* handled below */ }
  const buvid = String(spiJson?.data?.b_3 || '').trim();
  if (Number(spiJson?.code ?? -1) !== 0 || !buvid) return unavailable('buvid_unavailable');
  const anonHeaders = { ...BILI_HEADERS, cookie: `buvid3=${buvid}` };

  // 2) WBI keys from nav (works while not logged in)
  let nav;
  try { nav = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', { headers: anonHeaders, signal: sig() }); }
  catch { return failed('network_error'); }
  const navHttp = bilibiliHttpFailure(Number(nav?.status ?? 0));
  if (navHttp) return navHttp;
  let navJson = null;
  try { navJson = await nav.json(); } catch { /* handled below */ }
  const keys = parseWbiKeys(navJson);
  if (!keys) return unavailable('wbi_unavailable');

  // 3) signed reply/wbi/main request (signed URL stays local to this call)
  const query = wbiSign({ type: 1, oid, mode: 3, plat: 1, web_location: 1315875 }, keys.img, keys.sub, now());
  let res;
  try { res = await fetchImpl(`https://api.bilibili.com/x/v2/reply/wbi/main?${query}`, { headers: anonHeaders, signal: sig() }); }
  catch { return failed('network_error'); }
  const status = Number(res?.status ?? 0);
  if (status === 401) return unavailable('login_required');
  if (status === 403 || status === 412) return failed('risk_control');
  if (!(status >= 200 && status < 300)) return failed('http_error');
  let text = '';
  try { text = await res.text(); } catch { return failed('invalid_json'); }
  if (!String(text || '').trim()) return failed('empty_response');
  let json;
  try { json = JSON.parse(text); } catch { return failed('invalid_json'); }
  return interpretBilibiliReplies(json, { max });
}
