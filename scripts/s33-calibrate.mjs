// S3.3.1 calibration helper (dev-only): scans real local windows with storyboard scanShots,
// then prints activity summary + adaptive planner output under candidate thresholds.
// Usage: node scripts/s33-calibrate.mjs [--refresh] [--grid]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanActivity } from '../src/activity.js';
import { planAdaptive, ADAPTIVE_DEFAULTS } from '../src/inspectPlan.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const materials = join(root, '测试资料');
const cachePath = join(root, '.avu-poc', 's33', 'calib-cache.json');
const args = new Set(process.argv.slice(2));

const WINDOWS = [
  { id: 'S1', video: '电梯：双人声，唱歌.mp4', from: 0, to: 3, type: '静态唱歌' },
  { id: 'S2', video: '电梯：双人声，唱歌.mp4', from: 10, to: 13, type: '静态唱歌' },
  { id: 'S3', video: '游戏制作：英文.mp4', from: 9, to: 12, type: '静态/低变化' },
  { id: 'S4', video: '王甜心ppt：只有背景人声歌曲.mp4', from: 6, to: 9, type: 'PPT 静态页' },
  { id: 'S5', video: '猫屎：无人声.mp4', from: 20, to: 23, type: '极静画面' },
  { id: 'S6', video: '可怜豆包：单人声口播.mp4', from: 9, to: 12, type: '口播低变化' },
  { id: 'S7', video: '同年描述：无人声和人声bgm，有背景钢琴音.mp4', from: 3, to: 6, type: '静态+单次切镜' },
  { id: 'S8', video: '电子女友：有人声和鼓点bgm.mp4', from: 3, to: 6, type: '静态/低变化' },
  { id: 'F1', video: '游戏制作：英文.mp4', from: 4.5, to: 8.5, type: '快动作/操作' },
  { id: 'F2', video: '游戏制作：英文.mp4', from: 3, to: 6, type: '切镜+尖峰' },
  { id: 'F3', video: '猫屎：无人声.mp4', from: 3, to: 6, type: '稀疏尖峰' },
  { id: 'F4', video: '同年描述：无人声和人声bgm，有背景钢琴音.mp4', from: 9, to: 12, type: '连续变化+尖峰' },
  { id: 'F5', video: '戒烟mv：唱歌声.mp4', from: 3, to: 6, type: '快切/MV' },
  { id: 'F6', video: '宿舍唱歌：单人声和鼓点.mp4', from: 3, to: 6, type: '持续运动/表演' },
  { id: 'F7', video: '可怜豆包：单人声口播.mp4', from: 20, to: 23, type: '持续运动/表演' },
  { id: 'F8', video: '王甜心ppt：只有背景人声歌曲.mp4', from: 0, to: 3, type: 'PPT 换页尖峰' },
];

let cache = {};
if (!args.has('--refresh') && existsSync(cachePath)) cache = JSON.parse(await readFile(cachePath, 'utf8'));
const rows = [];
for (const w of WINDOWS) {
  const key = w.id;
  let scores = cache[key];
  if (!scores) {
    const r = await scanActivity({ input: join(materials, w.video), from: w.from, to: w.to, sourceFps: 30 });
    scores = r.scores;
    rows.push({ ...w, summary: r.summary, scores });
    console.log('scanned', w.id, JSON.stringify(r.summary));
  } else {
    rows.push({ ...w, summary: null, scores });
  }
}
if (args.has('--refresh') || !existsSync(cachePath)) {
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(Object.fromEntries(rows.map((r) => [r.id, r.scores]))), 'utf8');
}
// summaries recomputed from cached scores for stability
function summary(scores) {
  const s = scores.map((x) => x.score).sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return { p50: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), p95: +q(0.95).toFixed(2), max: +s[s.length - 1].toFixed(2), frames: s.length };
}
const fmt = (p) => p.points.map((x) => x.t.toFixed(3) + ':' + x.source + (x.source === 'base' ? '' : '(' + x.score + ')')).join(' ');
const table = [];
for (const r of rows) {
  const sm = summary(r.scores);
  const a4 = planAdaptive({ scores: r.scores, from: r.from, to: r.to, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  const a8 = planAdaptive({ scores: r.scores, from: r.from, to: r.to, fpsCeiling: 8, maxFrames: 24, sourceFps: 30 });
  table.push({ id: r.id, type: r.type, video: r.video, window: r.from + '-' + r.to, ...sm, a4count: a4.points.length, a4counts: a4.counts, a8count: a8.points.length, a8counts: a8.counts, a4: fmt(a4), a8: fmt(a8) });
}
if (args.has('--grid')) {
  console.log('--- grid over motionFloor x motionEquivSec x peakAbs x fillFloor (a4 frame counts, key checks) ---');
  for (const motionFloor of [3, 4, 5, 6, 7]) {
    for (const motionEquivSec of [0.5, 0.75, 1.0, 1.5]) {
      for (const peakAbs of [12, 15, 20, 25]) {
        for (const fillFloor of [8, 10, 12]) {
          const res = rows.map((r) => ({ r, p: planAdaptive({ scores: r.scores, from: r.from, to: r.to, fpsCeiling: 4, maxFrames: 12, sourceFps: 30, motionFloor, motionEquivSec, peakAbs, fillFloor }) }));
          const statics = res.filter((x) => x.r.id.startsWith('S') && x.r.id !== 'S7');
          const staticOk = statics.every((x) => x.p.points.length <= 4 && x.p.counts.peak === 0 && x.p.counts.fill === 0)
            && res.find((x) => x.r.id === 'S7').p.points.length <= 4;
          const f1 = res.find((x) => x.r.id === 'F1').p;
          const hit = (t) => f1.points.some((p) => Math.abs(p.t - t) <= 0.05);
          const f1ok = hit(5.83) && hit(7.5);
          const f6 = res.find((x) => x.r.id === 'F6').p.points.length;
          if (staticOk && f1ok) console.log(JSON.stringify({ motionFloor, motionEquivSec, peakAbs, fillFloor, f1count: f1.points.length, f6count: f6, f6ok: f6 >= 8, counts: res.map((x) => x.r.id + ':' + x.p.points.length).join(',') }));
        }
      }
    }
  }
}
console.log(JSON.stringify(table, null, 2));
await writeFile(join(root, '.avu-poc', 's33', 'calib-result.json'), JSON.stringify({ defaults: ADAPTIVE_DEFAULTS, table }, null, 2), 'utf8');
