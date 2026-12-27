// S3.2 dev-only anonymous connectivity check for Bilibili public endpoints.
// Uses a fresh item from the public popular endpoint (not any user-provided/old sample link),
// calls the plugin's own metadata + anonymous buvid/WBI hot-comment functions, and prints a
// credential-free summary. It never touches the DSH profile or reloads the plugin.
// Run: node scripts/s32-live-check.mjs
import { bilibiliMetadata } from '../src/links.js';
import { fetchBilibiliComments } from '../src/comments.js';
import { BROWSER_UA } from '../src/links.js';

const headers = { 'user-agent': BROWSER_UA, referer: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com' };
const t0 = Date.now();
const popRes = await fetch('https://api.bilibili.com/x/web-interface/popular?ps=5&pn=1', { headers, signal: AbortSignal.timeout(15000) });
const pop = await popRes.json();
if (pop.code !== 0 || !Array.isArray(pop.data?.list) || !pop.data.list.length) {
  console.log(JSON.stringify({ ok: false, stage: 'popular', code: pop.code ?? popRes.status }));
  process.exit(1);
}
const pick = pop.data.list[0];
const viewRes = await fetch('https://api.bilibili.com/x/web-interface/view?aid=' + encodeURIComponent(String(pick.aid)), { headers, signal: AbortSignal.timeout(15000) });
const view = await viewRes.json();
if (view.code !== 0 || !view.data) {
  console.log(JSON.stringify({ ok: false, stage: 'view', code: view.code ?? viewRes.status }));
  process.exit(1);
}
const meta = bilibiliMetadata(view.data, { cid: view.data.cid, page: 1 });
const comments = await fetchBilibiliComments({ aid: Number(view.data.aid) });
const out = {
  ok: true,
  checkedAt: new Date().toISOString(),
  elapsedMs: Date.now() - t0,
  source: 'public popular[0] -> view -> anonymous reply/wbi/main',
  video: { bvid: meta.bvid, aid: meta.aid, title: meta.title, tname: meta.tname, play: meta.play, like: meta.like, reply: meta.reply, authorMid: meta.authorMid },
  comments: {
    commentsStatus: comments.commentsStatus,
    commentsReason: comments.commentsReason ?? null,
    count: comments.hotComments?.length ?? 0,
    sortedDesc: (comments.hotComments || []).every((c, i, a) => i === 0 || a[i - 1].likes >= c.likes),
    top: (comments.hotComments || []).slice(0, 3).map((c) => ({ likes: c.likes, nameLength: c.name.length, textLength: c.text.length })),
  },
};
const s = JSON.stringify(out);
for (const bad of ['w_rid', 'wts=', 'buvid3=', 'SESSDATA', 'bili_jct', 'http://', 'https://']) {
  if (s.includes(bad)) throw new Error('live-check output leaked forbidden token: ' + bad);
}
console.log(JSON.stringify(out, null, 2));
