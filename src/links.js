// Link normalization and platform detection for avu (S2).
// Keeps only URL parsing; network/browser work lives in resolve.js.

const URL_RE = /https?:\/\/[^\s<>"'\u3000-\u303f\uff01-\uff0f\uff1a-\uff20]+/i;

/** Pull the first http(s) URL out of a share text; strips trailing sentence punctuation. */
export function extractFirstUrl(text) {
  const m = String(text ?? '').match(URL_RE);
  if (!m) return null;
  return m[0].replace(/[),.;!?\]\}]+$/, '');
}

/** Pull the last http(s) URL out of a share text. Platform share texts put the link at the end. */
export function extractLastUrl(text) {
  const all = String(text ?? '').match(new RegExp(URL_RE.source, 'gi')) || [];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const u = all[i].replace(/[),.;!?\]\}]+$/, '');
    if (/^https?:\/\//i.test(u)) return u;
  }
  return null;
}

/**
 * Parse a platform share text into the URL plus the title/tags that ship with it.
 * Douyin:  ... <code>:/ <title> #tag ... <last http>
 * Bilibili: 【<title>】 <last http>
 * The parsed title is only a fallback/extra: the platform API title stays authoritative.
 */
export function parseShareText(raw) {
  const text = String(raw ?? '').trim();
  const url = extractLastUrl(text);
  if (!url) return null;
  const platform = detectPlatform(url);
  const at = text.lastIndexOf(url);
  let body = text.slice(0, at).trim();
  let shareTitle = '';
  let shareTags = [];
  if (platform === 'douyin') {
    // Everything between the last ':/' and the URL is the title + hashtags.
    const marker = body.lastIndexOf(':/');
    let part = (marker >= 0 ? body.slice(marker + 2) : body).trim();
    part = stripDouyinShareNoise(part);
    const hash = part.indexOf('#');
    if (hash >= 0) {
      shareTitle = part.slice(0, hash).trim();
      shareTags = part.slice(hash).split('#').map((s) => s.trim()).filter(Boolean);
    } else {
      shareTitle = part;
    }
  } else if (platform === 'bilibili') {
    const open = body.indexOf('【');
    const close = body.lastIndexOf('】');
    if (open >= 0 && close > open) shareTitle = body.slice(open + 1, close).trim();
    else shareTitle = body.replace(/^\s*标题[:：]?\s*/, '').trim();
    shareTags = [...shareTitle.matchAll(/#([^\s#]+)/g)].map((m) => m[1]).filter(Boolean);
  } else {
    shareTitle = body;
  }
  return {
    url, platform,
    shareTitle: [...shareTitle.replace(/\s+/g, ' ')].slice(0, 200).join(''),
    shareTags: shareTags.slice(0, 20),
  };
}

/**
 * Strip leading share-text noise from a Douyin title: time markers (':2pm'),
 * date markers ('03/12') and random alphanumeric tokens like 'H@v.fb' that
 * the app inserts between the share code and the real title. Only whole
 * leading tokens after the last ':/' are removed, so a title that legitimately
 * contains '@' or a date is left alone.
 */
function stripDouyinShareNoise(part) {
  const TIME_RE = /^:\d{1,2}(?:am|pm)\s+/i;
  const DATE_RE = /^\d{1,2}\/\d{1,2}\s+/;
  const CODE_RE = /^[A-Za-z0-9]{1,4}@[A-Za-z0-9]{1,8}(?:\.[A-Za-z0-9]{1,8})+\s+/;
  let s = String(part ?? '').trim();
  let prev;
  do {
    prev = s;
    s = s.replace(TIME_RE, '').replace(DATE_RE, '').replace(CODE_RE, '').trim();
  } while (s !== prev);
  return s;
}

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** 'douyin' | 'bilibili' | null */
export function detectPlatform(url) {
  const h = hostOf(url);
  if (!h) return null;
  if (/(^|\.)douyin\.com$/.test(h) || /(^|\.)iesdouyin\.com$/.test(h)) return 'douyin';
  if (/(^|\.)bilibili\.com$/.test(h) || h === 'b23.tv' || h === 'bili2233.cn') return 'bilibili';
  return null;
}

/** Find a douyin aweme id inside a URL (video / note / share / modal_id). */
export function douyinIdFromUrl(url) {
  const s = String(url ?? '');
  const m = s.match(/\/(?:video|note|share\/video|share\/note)\/(\d{15,})/)
    || s.match(/[?&](?:modal_id|aweme_id|vid)=(\d{15,})/);
  return m ? m[1] : null;
}

/** Find a douyin short-link URL inside text. */
export function douyinShortFromUrl(url) {
  const m = String(url ?? '').match(/https?:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/?/);
  return m ? m[0] : null;
}

/** Parse a Bilibili video reference: BV id, av id, and optional page number. */
export function bilibiliRefFromUrl(url) {
  const s = String(url ?? '');
  const bv = s.match(/\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/) || s.match(/[?&]bvid=(BV[0-9A-Za-z]{10})/);
  const av = s.match(/\/video\/av(\d+)/i) || s.match(/[?&]aid=(\d+)/);
  const p = s.match(/[?&]p=(\d+)/);
  const page = p ? Math.max(1, Number(p[1])) : 1;
  if (bv) return { bvid: bv[1], page };
  if (av) return { aid: av[1], page };
  return null;
}

export function isBilibiliShort(url) {
  const h = hostOf(url);
  return h === 'b23.tv' || h === 'bili2233.cn';
}

/** Cross-platform unique list preserving order. */
export function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const x of list || []) { if (x && !seen.has(x)) { seen.add(x); out.push(x); } }
  return out;
}

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';

/** Follow manual redirects with plain fetch (short links -> final URL). */
export async function followRedirects(url, { maxHops = 6, timeoutMs = 12000, fetchImpl = fetch } = {}) {
  let cur = url;
  for (let i = 0; i < maxHops; i += 1) {
    let r;
    try {
      r = await fetchImpl(cur, { redirect: 'manual', headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const err = new Error(`短链解析失败（网络错误）：${e?.message ?? e}`);
      err.code = 'network_error';
      err.retryable = true;
      throw err;
    }
    const loc = r.headers.get('location');
    try { await r.body?.cancel(); } catch { /* drain best-effort */ }
    if (!loc) return cur;
    cur = new URL(loc, cur).toString();
  }
  return cur;
}

export const DOUYIN_API_BASE = {
  device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web', pc_client_type: '1',
  version_code: '290100', version_name: '29.1.0', cookie_enabled: 'true', platform: 'PC', downlink: '10',
};

export const DOUYIN_NOT_LOGIN_CODES = new Set([8, 2190008]);

/** Pick the downloadable media URLs + quality info from a douyin aweme_detail.video. */
export function pickDouyinVideo(video) {
  const bitRates = Array.isArray(video?.bit_rate) ? video.bit_rate : [];
  const mp4s = bitRates
    .filter((b) => b && b.format === 'mp4' && Array.isArray(b.play_addr?.url_list) && b.play_addr.url_list.length)
    .sort((a, b) => Number(b.bit_rate || 0) - Number(a.bit_rate || 0));
  const best = mp4s[0] || null;
  const urls = uniq([...(best?.play_addr?.url_list || []), ...(video?.play_addr?.url_list || [])]);
  const quality = {
    gearName: best?.gear_name || '',
    bitrate: Number(best?.bit_rate) || 0,
    // bit_rate entries on some responses carry no dimensions; fall back to the top-level video dims.
    width: Number(best?.play_addr?.width) || Number(video?.width) || 0,
    height: Number(best?.play_addr?.height) || Number(video?.height) || 0,
  };
  return { urls, quality };
}

const numOrZero = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * Summarize a douyin aweme_detail into safe metadata (no URLs/cookies/signatures).
 * S3.2 adds the Aurabot normalizeAweme-style fields: statistics, category, summary, chapters, music,
 * authorSecUid and createdAt (ms). Absent platform fields degrade to 0/''/[] instead of throwing.
 */
export function douyinMetadata(a) {
  const clean = (t, max = 300) => [...String(t ?? '').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
  const src = a && typeof a === 'object' ? a : {};
  const st = src.statistics && typeof src.statistics === 'object' ? src.statistics : {};
  const au = src.author && typeof src.author === 'object' ? src.author : {};
  const music = src.music && typeof src.music === 'object' ? src.music : {};
  return {
    awemeId: String(src.aweme_id || ''),
    title: clean(src.item_title, 80) || clean(src.desc, 300).replace(/#\S+/g, '').trim().slice(0, 80),
    desc: clean(src.desc, 500),
    author: clean(au.nickname, 60),
    authorSecUid: clean(au.sec_uid, 128),
    durationMs: Number(src.video?.duration ?? src.duration) || 0,
    tags: (Array.isArray(src.text_extra) ? src.text_extra : []).map((t) => t?.hashtag_name).filter(Boolean).slice(0, 10),
    likes: numOrZero(st.digg_count),
    comments: numOrZero(st.comment_count),
    shares: numOrZero(st.share_count),
    collects: numOrZero(st.collect_count),
    category: (Array.isArray(src.video_tag) ? src.video_tag : []).map((t) => clean(t?.tag_name, 40)).filter(Boolean).slice(0, 10),
    summary: clean(src.chapter_abstract, 600),
    chapters: (Array.isArray(src.chapter_list) ? src.chapter_list : [])
      .map((c) => clean([c?.desc, c?.detail].filter(Boolean).join('：'), 120))
      .filter(Boolean).slice(0, 8),
    music: music.title ? clean(`${music.title}${music.author ? ` - ${music.author}` : ''}`, 60) : '',
    createdAt: numOrZero(src.create_time) * 1000,
  };
}

/** Cover image candidates for a Douyin aweme (origin_cover first, then cover). */
export function pickDouyinCover(video) {
  const lists = [video?.origin_cover?.url_list, video?.cover?.url_list, video?.dynamic_cover?.url_list];
  return uniq(lists.flatMap((l) => (Array.isArray(l) ? l : [])).filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)));
}

/** Cover image URL for a Bilibili video from the view API payload. */
export function pickBilibiliCover(data) {
  const pic = String(data?.pic || '').trim();
  if (!pic) return [];
  return [pic.startsWith('//') ? `https:${pic}` : pic];
}

/**
 * Summarize a Bilibili view payload into safe metadata (no URLs/cookies).
 * S3.2 adds the Aurabot view() field set: play/like/reply (+favorite/coin/share), tname, owner mid,
 * pubdate (ms). Existing avu keys keep their names/limits (desc ≤ 500, page/cid of the selected part).
 */
export function bilibiliMetadata(d, { cid, page } = {}) {
  const src = d && typeof d === 'object' ? d : {};
  const stat = src.stat && typeof src.stat === 'object' ? src.stat : {};
  const owner = src.owner && typeof src.owner === 'object' ? src.owner : {};
  const pages = Array.isArray(src.pages) ? src.pages : [];
  const title = String(src.title || '').trim();
  const author = String(owner.name || '').trim();
  return {
    bvid: String(src.bvid || ''),
    aid: numOrZero(src.aid),
    cid: numOrZero(cid ?? src.cid),
    page: Number(page || 1) || 1,
    pages: pages.length || 1,
    title,
    author,
    desc: String(src.desc || '').trim().slice(0, 500),
    durationMs: numOrZero(src.duration) * 1000,
    play: numOrZero(stat.view),
    like: numOrZero(stat.like),
    reply: numOrZero(stat.reply),
    favorite: numOrZero(stat.favorite),
    coin: numOrZero(stat.coin),
    share: numOrZero(stat.share),
    tname: String(src.tname || '').trim().slice(0, 40),
    authorMid: numOrZero(owner.mid),
    pubdate: numOrZero(src.pubdate) * 1000,
  };
}
