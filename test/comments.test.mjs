import test from 'node:test';
import assert from 'node:assert/strict';
import { douyinMetadata, bilibiliMetadata } from '../src/links.js';
import {
  HOT_COMMENT_LIMIT, fetchBilibiliComments, fetchDouyinComments, douyinCommentUrl,
  interpretBilibiliReplies, interpretDouyinComments, parseBilibiliReplies, parseDouyinComments, parseWbiKeys,
  sortTopComments, wbiSign,
} from '../src/comments.js';
import { resolveBilibili, resolveDouyin } from '../src/resolve.js';
import { buildSource } from '../src/analyze.js';
import { coarseText } from '../src/present.js';

const IMG_KEY = '7cd084941338484aae1ad9425b84077c';
const SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45';
const BUVID = 'ANON-BUVID-3-FOR-TEST-ONLY';
const SECRET = 'TOP_SECRET_CREDENTIAL_VALUE';

const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const textResponse = (text, status = 200) => new Response(text, { status });

// ---------- metadata mapping ----------

test('douyinMetadata maps Aurabot-style statistics/category/summary/chapters/music and keeps only safe fields', () => {
  const aweme = {
    aweme_id: '7701657969537431282',
    item_title: '标题',
    desc: '文案 #话题',
    author: { nickname: '作者', sec_uid: 'MS4wLjABAAAA-sec-uid' },
    video: { duration: 61000, play_addr: { url_list: ['https://cdn.example/v.mp4?signature=' + SECRET] } },
    statistics: { digg_count: 12345, comment_count: 67, share_count: 8, collect_count: 9 },
    video_tag: [{ tag_name: '游戏' }, { tag_name: '实况' }],
    chapter_abstract: '这是一段摘要',
    chapter_list: [{ desc: '开头', detail: '介绍' }, { desc: '中段' }, { desc: '' }],
    music: { title: '曲名', author: '歌手' },
    text_extra: [{ hashtag_name: '话题' }],
    create_time: 1700000000,
    cookie: 'SESSDATA=' + SECRET,
  };
  const m = douyinMetadata(aweme);
  assert.equal(m.awemeId, '7701657969537431282');
  assert.equal(m.title, '标题');
  assert.equal(m.author, '作者');
  assert.equal(m.authorSecUid, 'MS4wLjABAAAA-sec-uid');
  assert.equal(m.durationMs, 61000);
  assert.equal(m.likes, 12345);
  assert.equal(m.comments, 67);
  assert.equal(m.shares, 8);
  assert.equal(m.collects, 9);
  assert.deepEqual(m.category, ['游戏', '实况']);
  assert.equal(m.summary, '这是一段摘要');
  assert.deepEqual(m.chapters, ['开头：介绍', '中段']);
  assert.equal(m.music, '曲名 - 歌手');
  assert.deepEqual(m.tags, ['话题']);
  assert.equal(m.createdAt, 1700000000000);
  const s = JSON.stringify(m);
  for (const bad of [SECRET, 'url_list', 'signature', 'play_addr', 'SESSDATA', 'cookie', 'https://']) assert.ok(!s.includes(bad), `metadata leaked ${bad}`);
  const minimal = douyinMetadata({ aweme_id: '1' });
  assert.equal(minimal.likes, 0); assert.equal(minimal.comments, 0); assert.equal(minimal.shares, 0); assert.equal(minimal.collects, 0);
  assert.deepEqual(minimal.category, []); assert.equal(minimal.summary, ''); assert.deepEqual(minimal.chapters, []); assert.equal(minimal.music, '');
  assert.equal(minimal.createdAt, 0);
});

test('bilibiliMetadata maps view stat/owner/tname plus existing keys without URLs', () => {
  const view = {
    bvid: 'BV1xx411c7mD', aid: 170001, cid: 222, title: '标题', desc: '简介', duration: 123,
    owner: { name: 'UP主', mid: 42 },
    stat: { view: 1000, like: 200, reply: 30, favorite: 40, coin: 50, share: 60 },
    tname: '科技', pubdate: 1700000000, pages: [{ cid: 222 }, { cid: 223 }],
    pic: 'http://i0.hdslb.com/cover.jpg?token=' + SECRET,
  };
  const m = bilibiliMetadata(view, { cid: 223, page: 2 });
  assert.equal(m.bvid, 'BV1xx411c7mD');
  assert.equal(m.aid, 170001);
  assert.equal(m.cid, 223); assert.equal(m.page, 2); assert.equal(m.pages, 2);
  assert.equal(m.title, '标题'); assert.equal(m.author, 'UP主'); assert.equal(m.desc, '简介'); assert.equal(m.durationMs, 123000);
  assert.equal(m.play, 1000); assert.equal(m.like, 200); assert.equal(m.reply, 30);
  assert.equal(m.favorite, 40); assert.equal(m.coin, 50); assert.equal(m.share, 60);
  assert.equal(m.tname, '科技'); assert.equal(m.authorMid, 42); assert.equal(m.pubdate, 1700000000000);
  const s = JSON.stringify(m);
  for (const bad of [SECRET, 'hdslb', 'pic', 'https://']) assert.ok(!s.includes(bad), `metadata leaked ${bad}`);
  const empty = bilibiliMetadata(null);
  assert.equal(empty.play, 0); assert.equal(empty.like, 0); assert.equal(empty.reply, 0); assert.deepEqual(empty.page, 1);
});

// ---------- hot comment parsing/sorting ----------

test('sortTopComments sorts by likes desc, drops empty text and truncates to 8', () => {
  assert.equal(HOT_COMMENT_LIMIT, 8);
  const raw = [
    { name: 'a', text: 'low', likes: 1 }, { name: 'b', text: '', likes: 999 },
    ...Array.from({ length: 10 }, (_, i) => ({ name: `u${i}`, text: `评论${i}`, likes: i * 10 })),
  ];
  const out = sortTopComments(raw);
  assert.equal(out.length, 8);
  assert.deepEqual(out.map((c) => c.likes), [90, 80, 70, 60, 50, 40, 30, 20]);
  assert.ok(out.every((c) => Object.keys(c).join(',') === 'name,text,likes'));
  assert.equal(sortTopComments(raw, 3).length, 3);
});

test('parseDouyinComments and parseBilibiliReplies map the same {name,text,likes} shape and take top 8', () => {
  const dy = parseDouyinComments({ comments: [
    { user: { nickname: '甲' }, text: '第一条', digg_count: 5 },
    { user: { nickname: '乙' }, text: '第二条', digg_count: 50 },
    { user: { nickname: '丙' }, text: '   ', digg_count: 500 },
  ] });
  assert.deepEqual(dy, [{ name: '乙', text: '第二条', likes: 50 }, { name: '甲', text: '第一条', likes: 5 }]);
  const bl = parseBilibiliReplies({ code: 0, data: { replies: [
    { member: { uname: 'A' }, content: { message: '低赞' }, like: 1 },
    { member: { uname: 'B' }, content: { message: '高赞' }, like: 99 },
  ] } });
  assert.deepEqual(bl, [{ name: 'B', text: '高赞', likes: 99 }, { name: 'A', text: '低赞', likes: 1 }]);
  const many = parseBilibiliReplies({ code: 0, data: { replies: Array.from({ length: 12 }, (_, i) => ({ member: { uname: 'u' + i }, content: { message: 'm' + i }, like: i })) } });
  assert.equal(many.length, 8);
  assert.deepEqual(many.map((c) => c.likes), [11, 10, 9, 8, 7, 6, 5, 4]);
});

test('interpretDouyinComments distinguishes ok / unavailable / failed with reason codes', () => {
  const okBody = JSON.stringify({ status_code: 0, comments: [{ user: { nickname: '甲' }, text: '好', digg_count: 3 }] });
  const ok = interpretDouyinComments({ status: 200, text: okBody });
  assert.equal(ok.commentsStatus, 'ok'); assert.deepEqual(ok.hotComments, [{ name: '甲', text: '好', likes: 3 }]);
  assert.equal(ok.commentsReason, undefined);
  const none = interpretDouyinComments({ status: 200, text: JSON.stringify({ status_code: 0, comments: null }) });
  assert.equal(none.commentsStatus, 'ok'); assert.deepEqual(none.hotComments, []);
  const cases = [
    [null, 'failed', 'empty_response'],
    [{ status: 401, text: '' }, 'unavailable', 'login_required'],
    [{ status: 412, text: '' }, 'failed', 'risk_control'],
    [{ status: 500, text: '' }, 'failed', 'http_error'],
    [{ status: 200, text: '' }, 'failed', 'empty_response'],
    [{ status: 200, text: '<html>验证码</html>' }, 'failed', 'invalid_json'],
    [{ status: 200, text: JSON.stringify({ status_code: 8 }) }, 'unavailable', 'login_required'],
    [{ status: 200, text: JSON.stringify({ status_code: 2154, status_msg: 'blocked' }) }, 'failed', 'platform_error'],
  ];
  for (const [api, status, reason] of cases) {
    const r = interpretDouyinComments(api);
    assert.equal(r.commentsStatus, status, JSON.stringify(api));
    assert.equal(r.commentsReason, reason, JSON.stringify(api));
    assert.deepEqual(r.hotComments, []);
    assert.equal(typeof r.commentsMessage, 'string');
  }
});

test('interpretBilibiliReplies distinguishes ok / comments_disabled / login / risk / payload errors', () => {
  const ok = interpretBilibiliReplies({ code: 0, data: { replies: [{ member: { uname: 'A' }, content: { message: '嗨' }, like: 7 }] } });
  assert.equal(ok.commentsStatus, 'ok'); assert.deepEqual(ok.hotComments, [{ name: 'A', text: '嗨', likes: 7 }]);
  const cases = [
    [null, 'failed', 'empty_response'],
    [{ code: -404, message: '啥都木有' }, 'unavailable', 'comments_disabled'],
    [{ code: -101 }, 'unavailable', 'login_required'],
    [{ code: -412 }, 'failed', 'risk_control'],
    [{ code: -403 }, 'failed', 'risk_control'],
    [{ code: 12002 }, 'failed', 'platform_error'],
    [{ code: 0, data: { replies: null } }, 'unavailable', 'comments_disabled'],
    [{ code: 0, data: {} }, 'unavailable', 'comments_disabled'],
    [{ code: 0, data: { replies: 'nope' } }, 'failed', 'invalid_payload'],
    [{ code: 0 }, 'failed', 'invalid_payload'],
  ];
  for (const [json, status, reason] of cases) {
    const r = interpretBilibiliReplies(json);
    assert.equal(r.commentsStatus, status, JSON.stringify(json));
    assert.equal(r.commentsReason, reason, JSON.stringify(json));
    assert.deepEqual(r.hotComments, []);
  }
});

// ---------- WBI + anonymous Bilibili fetch ----------

test('wbiSign matches the published reference vector and parseWbiKeys extracts img/sub keys', () => {
  assert.equal(
    wbiSign({ foo: '114', bar: '514', zab: '1919810' }, IMG_KEY, SUB_KEY, 1702204169000),
    'bar=514&foo=114&wts=1702204169&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4',
  );
  assert.deepEqual(parseWbiKeys({ code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } }), { img: IMG_KEY, sub: SUB_KEY });
  assert.equal(parseWbiKeys(null), null);
  assert.equal(parseWbiKeys({ data: { wbi_img: {} } }), null);
});

test('fetchBilibiliComments uses anonymous buvid + WBI, sorts top 8, and never leaks buvid/w_rid/wts', async () => {
  const calls = [];
  const replies = Array.from({ length: 10 }, (_, i) => ({ member: { uname: 'u' + i }, content: { message: 'm' + i }, like: i }));
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, cookie: String(opts.headers?.cookie || '') });
    if (url.includes('/x/frontend/finger/spi')) return jsonResponse({ code: 0, data: { b_3: BUVID } });
    if (url.includes('/x/web-interface/nav')) return jsonResponse({ code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } });
    if (url.includes('/x/v2/reply/wbi/main')) return jsonResponse({ code: 0, data: { replies } });
    throw new Error('unexpected url');
  };
  const r = await fetchBilibiliComments({ aid: 117839121875959, fetchImpl, now: () => 1700000000000 });
  assert.equal(r.commentsStatus, 'ok');
  assert.equal(r.hotComments.length, 8);
  assert.deepEqual(r.hotComments.map((c) => c.likes), [9, 8, 7, 6, 5, 4, 3, 2]);
  const replyCall = calls.find((c) => c.url.includes('/x/v2/reply/wbi/main'));
  assert.ok(replyCall, 'reply endpoint called');
  const q = new URL(replyCall.url).searchParams;
  assert.equal(q.get('type'), '1'); assert.equal(q.get('oid'), '117839121875959');
  assert.equal(q.get('mode'), '3'); assert.equal(q.get('plat'), '1'); assert.equal(q.get('web_location'), '1315875');
  assert.equal(q.get('wts'), '1700000000');
  assert.equal(q.get('w_rid'), '6a979d79bb12a330d4caef801918a89a');
  // Anonymous buvid only: no user cookie is read or forwarded anywhere.
  assert.equal(replyCall.cookie, `buvid3=${BUVID}`);
  assert.equal(calls.find((c) => c.url.includes('/x/frontend/finger/spi')).cookie, '');
  const out = JSON.stringify(r);
  for (const bad of [BUVID, 'buvid3', 'w_rid', 'wts', '6a979d79', 'cookie', 'http']) assert.ok(!out.includes(bad), `comments fragment leaked ${bad}`);
});

test('fetchBilibiliComments degrades at every stage with distinct status/reason and never throws', async () => {
  const base = (overrides = {}) => async (url) => {
    if (url.includes('/x/frontend/finger/spi')) {
      if (overrides.spi) return overrides.spi();
      return jsonResponse({ code: 0, data: { b_3: BUVID } });
    }
    if (url.includes('/x/web-interface/nav')) {
      if (overrides.nav) return overrides.nav();
      return jsonResponse({ code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } });
    }
    if (url.includes('/x/v2/reply/wbi/main')) {
      if (overrides.reply) return overrides.reply();
      return jsonResponse({ code: 0, data: { replies: [] } });
    }
    throw new Error('unexpected');
  };
  const cases = [
    [{ spi: () => { throw new Error('offline ' + SECRET); } }, 'failed', 'network_error'],
    [{ spi: () => jsonResponse({ code: 0, data: {} }) }, 'unavailable', 'buvid_unavailable'],
    [{ nav: () => jsonResponse({ code: -101, data: {} }) }, 'unavailable', 'wbi_unavailable'],
    [{ nav: () => { throw new Error('offline'); } }, 'failed', 'network_error'],
    [{ reply: () => textResponse('blocked', 412) }, 'failed', 'risk_control'],
    [{ reply: () => textResponse('err', 500) }, 'failed', 'http_error'],
    [{ reply: () => textResponse('', 200) }, 'failed', 'empty_response'],
    [{ reply: () => textResponse('<html>', 200) }, 'failed', 'invalid_json'],
    [{ reply: () => jsonResponse({ code: -404, message: '啥都木有' }) }, 'unavailable', 'comments_disabled'],
    [{ reply: () => { throw new Error('socket https://api.example/x?w_rid=deadbeef ' + SECRET); } }, 'failed', 'network_error'],
  ];
  for (const [overrides, status, reason] of cases) {
    const r = await fetchBilibiliComments({ aid: 1, fetchImpl: base(overrides), now: () => 1700000000000 });
    assert.equal(r.commentsStatus, status, reason);
    assert.equal(r.commentsReason, reason);
    assert.deepEqual(r.hotComments, []);
    const s = JSON.stringify(r);
    for (const bad of [BUVID, 'deadbeef', 'w_rid=', 'wts=1700000000', SECRET, 'https://api.example']) assert.ok(!s.includes(bad), `${reason} leaked ${bad}: ${s}`);
  }
  const noAid = await fetchBilibiliComments({ aid: 0, fetchImpl: base() });
  assert.equal(noAid.commentsStatus, 'unavailable'); assert.equal(noAid.commentsReason, 'invalid_aid');
  const okEmpty = await fetchBilibiliComments({ aid: 1, fetchImpl: base() });
  assert.equal(okEmpty.commentsStatus, 'ok'); assert.deepEqual(okEmpty.hotComments, []);
});

test('fetchBilibiliComments classifies spi/nav HTTP failures like reply and never reads non-2xx bodies', async () => {
  const okSpi = () => jsonResponse({ code: 0, data: { b_3: BUVID } });
  const okNav = () => jsonResponse({ code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } });
  // Hand-built responses count json()/text() calls so we can prove non-2xx bodies are never touched.
  const spyResponse = (status, body) => {
    const reads = { json: 0, text: 0 };
    const res = {
      status,
      json: async () => { reads.json += 1; return body; },
      text: async () => { reads.text += 1; return JSON.stringify(body); },
    };
    return { res, reads };
  };
  const cases = [
    ['spi', 401, 'unavailable', 'login_required'],
    ['spi', 403, 'failed', 'risk_control'],
    ['spi', 412, 'failed', 'risk_control'],
    ['spi', 404, 'failed', 'http_error'],
    ['spi', 500, 'failed', 'http_error'],
    ['nav', 401, 'unavailable', 'login_required'],
    ['nav', 403, 'failed', 'risk_control'],
    ['nav', 412, 'failed', 'risk_control'],
    ['nav', 404, 'failed', 'http_error'],
    ['nav', 500, 'failed', 'http_error'],
  ];
  for (const [stage, httpStatus, status, reason] of cases) {
    let reads = null;
    let navCalled = false;
    let replyCalled = false;
    const fetchImpl = async (url) => {
      if (url.includes('/x/frontend/finger/spi')) {
        if (stage === 'spi') {
          const r = spyResponse(httpStatus, { code: 0, data: { b_3: BUVID } });
          reads = r.reads;
          return r.res;
        }
        return okSpi();
      }
      if (url.includes('/x/web-interface/nav')) {
        navCalled = true;
        if (stage === 'nav') {
          const r = spyResponse(httpStatus, { code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } });
          reads = r.reads;
          return r.res;
        }
        return okNav();
      }
      if (url.includes('/x/v2/reply/wbi/main')) { replyCalled = true; return jsonResponse({ code: 0, data: { replies: [] } }); }
      throw new Error('unexpected url');
    };
    const r = await fetchBilibiliComments({ aid: 1, fetchImpl, now: () => 1700000000000 });
    assert.equal(r.commentsStatus, status, `${stage} HTTP ${httpStatus}`);
    assert.equal(r.commentsReason, reason, `${stage} HTTP ${httpStatus}`);
    assert.equal(typeof r.commentsMessage, 'string');
    assert.deepEqual(r.hotComments, []);
    assert.deepEqual(reads, { json: 0, text: 0 }, `${stage} HTTP ${httpStatus} must not read the body`);
    assert.equal(navCalled, stage === 'nav', `${stage} HTTP ${httpStatus} stops at the failing stage`);
    assert.equal(replyCalled, false);
  }
  // 2xx malformed bodies may be read/parsed, and keep the original unavailable reason codes.
  const malformed = [
    [{ spi: () => textResponse('<html>not json</html>', 200) }, 'buvid_unavailable'],
    [{ nav: () => textResponse('<html>not json</html>', 200) }, 'wbi_unavailable'],
  ];
  for (const [overrides, reason] of malformed) {
    const fetchImpl = async (url) => {
      if (url.includes('/x/frontend/finger/spi')) return overrides.spi ? overrides.spi() : okSpi();
      if (url.includes('/x/web-interface/nav')) return overrides.nav ? overrides.nav() : okNav();
      if (url.includes('/x/v2/reply/wbi/main')) return jsonResponse({ code: 0, data: { replies: [] } });
      throw new Error('unexpected url');
    };
    const r = await fetchBilibiliComments({ aid: 1, fetchImpl, now: () => 1700000000000 });
    assert.equal(r.commentsStatus, 'unavailable', reason);
    assert.equal(r.commentsReason, reason);
  }
});

// ---------- Douyin in-page comments ----------

test('fetchDouyinComments fetches comment/list in the page, retries once, and degrades when page calls fail', async () => {
  const seen = [];
  const body = JSON.stringify({ status_code: 0, comments: [{ user: { nickname: '甲' }, text: '好', digg_count: 3 }] });
  const evaluateOk = async (ws, expr, opts) => { seen.push({ ws, expr, opts }); return { status: 200, text: body }; };
  const r = await fetchDouyinComments({ pageWs: 'ws://fake', awemeId: '7701657969537431282', evaluate: evaluateOk });
  assert.equal(r.commentsStatus, 'ok');
  assert.deepEqual(r.hotComments, [{ name: '甲', text: '好', likes: 3 }]);
  const expr = seen[0].expr;
  assert.ok(expr.includes('comment/list'));
  assert.ok(expr.includes('aweme_id=7701657969537431282'));
  assert.ok(expr.includes('cursor=0') && expr.includes('count=20') && expr.includes('item_type=0'));
  assert.ok(expr.includes("credentials: 'include'"));
  assert.equal(seen[0].opts.timeoutMs, 15000);
  assert.ok(!JSON.stringify(r).includes('http'));
  assert.ok(douyinCommentUrl('1').includes('aweme_id=1'));

  let attempts = 0; let sleeps = 0;
  const flaky = async () => { attempts += 1; if (attempts === 1) throw new Error('Failed to fetch'); return { status: 200, text: body }; };
  const recovered = await fetchDouyinComments({ pageWs: 'ws://fake', awemeId: '1', evaluate: flaky, sleep: async () => { sleeps += 1; } });
  assert.equal(recovered.commentsStatus, 'ok'); assert.equal(attempts, 2); assert.equal(sleeps, 1);

  let failCount = 0;
  const failing = async () => { failCount += 1; throw new Error('页面执行超时 ' + SECRET + ' https://www.douyin.com/x?signature=abc'); };
  const failed = await fetchDouyinComments({ pageWs: 'ws://fake', awemeId: '1', evaluate: failing, sleep: async () => {} });
  assert.equal(failed.commentsStatus, 'failed'); assert.equal(failed.commentsReason, 'browser_unavailable');
  assert.equal(failCount, 2); assert.deepEqual(failed.hotComments, []);
  const s = JSON.stringify(failed);
  for (const bad of [SECRET, 'signature=abc', 'https://www.douyin.com']) assert.ok(!s.includes(bad), `message leaked ${bad}: ${s}`);

  const noPage = await fetchDouyinComments({ pageWs: '', awemeId: '1', evaluate: evaluateOk });
  assert.equal(noPage.commentsStatus, 'unavailable'); assert.equal(noPage.commentsReason, 'browser_unavailable');
});

// ---------- resolver-level degradation ----------

const douyinAweme = {
  aweme_id: '7701657969537431282', item_title: '标题', desc: '文案',
  author: { nickname: '作者', sec_uid: 'sec' },
  statistics: { digg_count: 10, comment_count: 2, share_count: 3, collect_count: 4 },
  video_tag: [{ tag_name: '游戏' }], chapter_abstract: '摘要', chapter_list: [{ desc: '开场' }], music: { title: '曲', author: '手' },
  text_extra: [{ hashtag_name: '话题' }], create_time: 1700000000,
  video: {
    duration: 61000, width: 720, height: 1280,
    play_addr: { url_list: ['https://v.example.com/video.mp4?signature=' + SECRET] },
    bit_rate: [{ format: 'mp4', bit_rate: 2000, gear_name: 'normal_1080', play_addr: { url_list: ['https://v.example.com/video.mp4?signature=' + SECRET], width: 1080, height: 1920 } }],
    origin_cover: { url_list: ['https://p.example.com/cover.jpg?signature=' + SECRET] },
  },
};

test('resolveDouyin still resolves media when hot comments fail, and success attaches sorted comments with safe metadata only', async () => {
  const makeManager = () => ({ log: async () => {} });
  const acquirePage = async () => ({ source: 'test', port: 9222, page: { webSocketDebuggerUrl: 'ws://fake' } });
  const job = { id: 'job-1', inputUrl: 'https://www.douyin.com/video/7701657969537431282' };
  const commentsBody = JSON.stringify({ status_code: 0, comments: [
    { user: { nickname: '甲' }, text: '低', digg_count: 1 }, { user: { nickname: '乙' }, text: '高', digg_count: 9 },
  ] });

  const failEval = async (_ws, expr) => {
    if (expr.includes('aweme/detail')) return { status: 200, text: JSON.stringify({ status_code: 0, aweme_detail: douyinAweme }) };
    if (expr.includes('comment/list')) return { status: 412, text: '' };
    throw new Error('unexpected evaluate');
  };
  const degraded = await resolveDouyin(job, { config: { fetchHotComments: true }, manager: makeManager(), acquirePage, evaluate: failEval });
  assert.equal(degraded.kind, 'douyin');
  assert.ok(degraded.mediaUrls[0].includes('signature='), 'download URL still available in memory');
  assert.equal(degraded.metadata.metadataStatus, 'ok');
  assert.equal(degraded.metadata.commentsStatus, 'failed');
  assert.equal(degraded.metadata.commentsReason, 'risk_control');
  assert.deepEqual(degraded.metadata.hotComments, []);
  assert.equal(degraded.metadata.likes, 10); assert.equal(degraded.metadata.music, '曲 - 手');
  const safe = JSON.stringify(degraded.metadata);
  for (const bad of [SECRET, 'signature', 'https://', 'cookie', BUVID]) assert.ok(!safe.includes(bad), `douyin metadata leaked ${bad}`);

  const okEval = async (_ws, expr) => {
    if (expr.includes('aweme/detail')) return { status: 200, text: JSON.stringify({ status_code: 0, aweme_detail: douyinAweme }) };
    if (expr.includes('comment/list')) return { status: 200, text: commentsBody };
    throw new Error('unexpected evaluate');
  };
  const ok = await resolveDouyin(job, { config: { fetchHotComments: true }, manager: makeManager(), acquirePage, evaluate: okEval });
  assert.equal(ok.metadata.commentsStatus, 'ok');
  assert.deepEqual(ok.metadata.hotComments, [{ name: '乙', text: '高', likes: 9 }, { name: '甲', text: '低', likes: 1 }]);
});

const views = {
  bvid: 'BV1xx411c7mD', aid: 170001, cid: 222, title: '标题', desc: '简介', duration: 123,
  owner: { name: 'UP主', mid: 42 }, stat: { view: 1000, like: 200, reply: 30 }, tname: '科技', pubdate: 1700000000,
  pages: [{ cid: 222, page: 1 }, { cid: 223, page: 2 }],
  pic: 'http://i0.hdslb.com/cover.jpg?token=' + SECRET,
};
const play = { code: 0, data: { quality: 64, format: 'mp4', durl: [{ url: 'https://cdn.example/video.mp4?token=' + SECRET }] } };

function biliFetch({ failComments = false, comments = null } = {}) {
  return async (url) => {
    if (url.includes('/x/web-interface/view')) return jsonResponse({ code: 0, data: views });
    if (url.includes('/x/player/playurl')) return jsonResponse(play);
    if (url.includes('/x/frontend/finger/spi')) return jsonResponse({ code: 0, data: { b_3: BUVID } });
    if (url.includes('/x/web-interface/nav')) return jsonResponse({ code: -101, data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png` } } });
    if (url.includes('/x/v2/reply/wbi/main')) {
      if (failComments) return textResponse('blocked', 412);
      return jsonResponse(comments || { code: 0, data: { replies: [
        { member: { uname: 'A' }, content: { message: '低' }, like: 1 }, { member: { uname: 'B' }, content: { message: '高' }, like: 9 },
      ] } });
    }
    throw new Error('unexpected url ' + url);
  };
}

test('resolveBilibili still resolves media when anonymous hot comments fail, and success attaches sorted comments with no credentials in metadata', async () => {
  const manager = { log: async () => {} };
  const job = { id: 'job-2', inputUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2' };
  const degraded = await resolveBilibili(job, { config: { fetchHotComments: true }, manager, fetchImpl: biliFetch({ failComments: true }) });
  assert.equal(degraded.kind, 'bilibili');
  assert.equal(degraded.mediaUrls[0], 'https://cdn.example/video.mp4?token=' + SECRET);
  assert.equal(degraded.page, 2); assert.equal(degraded.cid, 223);
  assert.equal(degraded.metadata.page, 2); assert.equal(degraded.metadata.cid, 223); assert.equal(degraded.metadata.pages, 2);
  assert.equal(degraded.metadata.metadataStatus, 'ok');
  assert.equal(degraded.metadata.commentsStatus, 'failed');
  assert.equal(degraded.metadata.commentsReason, 'risk_control');
  assert.deepEqual(degraded.metadata.hotComments, []);
  assert.equal(degraded.metadata.play, 1000); assert.equal(degraded.metadata.like, 200); assert.equal(degraded.metadata.reply, 30);
  assert.equal(degraded.metadata.tname, '科技'); assert.equal(degraded.metadata.authorMid, 42);
  const safe = JSON.stringify(degraded.metadata);
  for (const bad of [SECRET, 'token=', 'w_rid', 'wts', 'buvid3', BUVID, 'cookie', 'https://', 'hdslb']) assert.ok(!safe.includes(bad), `bilibili metadata leaked ${bad}`);

  const ok = await resolveBilibili(job, { config: { fetchHotComments: true }, manager, fetchImpl: biliFetch() });
  assert.equal(ok.metadata.commentsStatus, 'ok');
  assert.deepEqual(ok.metadata.hotComments, [{ name: 'B', text: '高', likes: 9 }, { name: 'A', text: '低', likes: 1 }]);
});

test('hot comments are opt-in: default off skips every comment request and keeps only platform metadata', async () => {
  const manager = { log: async () => {} };
  const acquirePage = async () => ({ source: 'test', port: 9222, page: { webSocketDebuggerUrl: 'ws://fake' } });
  const douyinCalls = [];
  const evaluateOff = async (_ws, expr) => {
    douyinCalls.push(expr);
    if (expr.includes('aweme/detail')) return { status: 200, text: JSON.stringify({ status_code: 0, aweme_detail: douyinAweme }) };
    throw new Error('comment endpoint must not be requested when fetchHotComments is off');
  };
  const douyin = await resolveDouyin({ id: 'job-off-1', inputUrl: 'https://www.douyin.com/video/7701657969537431282' }, { manager, acquirePage, evaluate: evaluateOff });
  assert.equal(douyinCalls.length, 1);
  assert.ok(douyinCalls[0].includes('aweme/detail'));
  assert.equal(douyin.metadata.metadataStatus, 'ok');
  assert.equal(douyin.metadata.likes, 10);
  for (const key of ['hotComments', 'commentsStatus', 'commentsReason', 'commentsMessage']) {
    assert.equal(key in douyin.metadata, false, `douyin default-off metadata must not contain ${key}`);
  }

  const biliCalls = [];
  const fetchOff = async (url) => {
    biliCalls.push(url);
    if (url.includes('/x/web-interface/view')) return jsonResponse({ code: 0, data: views });
    if (url.includes('/x/player/playurl')) return jsonResponse(play);
    throw new Error('comment endpoint must not be requested when fetchHotComments is off');
  };
  const bili = await resolveBilibili(
    { id: 'job-off-2', inputUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2' },
    { config: { fetchHotComments: false }, manager, fetchImpl: fetchOff },
  );
  assert.equal(biliCalls.length, 2);
  assert.ok(biliCalls.every((url) => url.includes('/x/web-interface/view') || url.includes('/x/player/playurl')));
  assert.equal(bili.metadata.metadataStatus, 'ok');
  assert.equal(bili.metadata.play, 1000);
  for (const key of ['hotComments', 'commentsStatus', 'commentsReason', 'commentsMessage']) {
    assert.equal(key in bili.metadata, false, `bilibili default-off metadata must not contain ${key}`);
  }
  const text = coarseText({
    id: 'job-off-3', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-off-3',
    timeline: {
      video: { width: 1280, height: 720, duration: 10, fps: 30 },
      source: { kind: 'douyin', name: 'douyin.mp4', metadata: douyin.metadata },
      coarse: { cutCount: 0, sheetCount: 1, images: [{ imageIndex: 1, role: 'sheet', sheet: 1, file: 'sheets/sheet-1.png', width: 1280, height: 720 }] },
      fixedFrames: [], shots: [{ id: 'shot-1', cell: 1, sheet: 1, start: 0, end: 10, frameAt: 5, width: 640, height: 360 }], deepViews: [],
    },
  });
  assert.doesNotMatch(text, /元数据\/热评|hotComments|commentsStatus/);
});

test('buildSource carries S3.2 metadata; 0.13.0 slim coarseText leaves comment/status details in the artifact (not in model text)', () => {
  const job = {
    id: 'job-3', dir: 'C:/out/job-3', inputName: 'bilibili_BV1xx411c7mD.mp4', input: 'C:/out/job-3/source/bilibili_BV1xx411c7mD.mp4',
    sourceInfo: {
      kind: 'bilibili', input: 'https://www.bilibili.com/video/BV1xx411c7mD', url: 'https://www.bilibili.com/video/BV1xx411c7mD', pageUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
      id: 'BV1xx411c7mD', bvid: 'BV1xx411c7mD', title: '标题', author: 'UP主', bytes: 10, downloadedAt: '2026-12-25T00:00:00.000Z',
      metadata: { bvid: 'BV1xx411c7mD', play: 1000, like: 200, reply: 30, tname: '科技', metadataStatus: 'ok', hotComments: [], commentsStatus: 'failed', commentsReason: 'risk_control', commentsMessage: 'B站评论接口被风控拦截（HTTP 412）' },
    },
  };
  const src = buildSource(job);
  assert.equal(src.kind, 'bilibili');
  assert.equal(src.metadata.play, 1000); assert.equal(src.metadata.commentsStatus, 'failed'); assert.equal(src.metadata.commentsReason, 'risk_control');
  const timeline = {
    video: { width: 1280, height: 720, duration: 10, fps: 30 },
    source: { ...src, name: job.inputName },
    coarse: { cutCount: 0, sheetCount: 1, images: [{ imageIndex: 1, role: 'sheet', sheet: 1, file: 'sheets/sheet-1.png', width: 1280, height: 720 }] }, fixedFrames: [],
    shots: [{ id: 'shot-1', cell: 1, sheet: 1, start: 0, end: 10, frameAt: 5, width: 640, height: 360 }], deepViews: [],
  };
  const text = coarseText({ id: 'job-3', status: 'coarse_ready', stage: 'done', dir: job.dir, timeline });
  assert.match(text, /^粗看完成：jobId=job-3/);
  assert.match(text, /timeline\.json/);
  for (const detail of ['commentsStatus', 'hotComments', '元数据/热评', 'risk_control', 'shot-1', '图1 ']) {
    assert.equal(text.includes(detail), false, 'model-facing text must not include comment/shot detail: ' + detail);
  }
  const okTimeline = { ...timeline, source: { ...timeline.source, metadata: { ...src.metadata, hotComments: [{ name: 'A', text: '好', likes: 1 }], commentsStatus: 'ok', commentsReason: undefined, commentsMessage: undefined } } };
  const okText = coarseText({ id: 'job-3', status: 'coarse_ready', stage: 'done', dir: job.dir, timeline: okTimeline });
  assert.doesNotMatch(okText, /热评|commentsStatus|hotComments/);
  assert.match(okText, /timeline\.json/);
  const localTimeline = { ...timeline, source: { kind: 'local', name: 'local.mp4' } };
  assert.doesNotMatch(coarseText({ id: 'job-4', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-4', timeline: localTimeline }), /元数据\/热评/);
});
