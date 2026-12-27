// S3.3.3 development self-test (real ffmpeg/storyboard, real artifacts). Dev-only, not shipped.
// Usage: node scripts/s33-live-check.mjs [outputRootName]
// Creates 测试产物/S3.3开发自测-<stamp>/ with one folder per video job (real coarse timeline + real
// inspect PNGs + timeline.json/job.json/logs) and self-test-result.json, prints a concise summary.
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobManager, stamp, safeName } from '../src/jobs.js';
import { runCoarse } from '../src/analyze.js';
import { runInspect } from '../src/inspect.js';
import { readConfig, DEFAULTS } from '../src/config.js';
import { loadStoryboardKit } from '../src/runtime.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const projectRoot = join(here, '..', '..');
const materials = join(projectRoot, '测试资料');
const outRoot = join(projectRoot, '测试产物', `S3.3开发自测-${stamp()}`);
await mkdir(outRoot, { recursive: true });
const config = readConfig({
  ...DEFAULTS,
  maxInspectsPerJob: 0, inspectMode: 'adaptive', inspectFps: 4, inspectMaxFrames: 12, inspectMaxSheets: 1,
  inspectStaticSec: 2, inspectMotionFloor: 5, inspectMotionEquivSec: 0.75, inspectPeakAbs: 15,
  inspectPeakHalfWindowSec: 0.2, inspectFillFloor: 10, inspectBudget: 1200000, inspectMaxCanvasSide: 1300,
});
const configLimit = { ...config, maxInspectsPerJob: 3 };
const configSnapshot = JSON.stringify(config);
const manager = new JobManager({ outputRoot: outRoot, logger: () => {} });
await manager.init();
const kit = await loadStoryboardKit();
if (kit.version !== '0.9.0' || kit.missing.length) throw new Error(`storyboard helper check failed: ${kit.version} ${kit.missing.join(',')}`);
const results = [];
let seq = 0;

async function newJob(video, tag) {
  seq += 1;
  const input = join(materials, video);
  const leaf = `${String(seq).padStart(2, '0')}_${tag}_${safeName(basename(video, extname(video))).slice(0, 24)}`;
  const dir = join(outRoot, leaf);
  await mkdir(join(dir, 'logs'), { recursive: true });
  const now = new Date().toISOString();
  const job = {
    id: `avu-s33-${stamp()}-${String(seq).padStart(2, '0')}`, input, inputRaw: input, inputName: basename(video),
    inputKind: 'local', dir, status: 'queued', stage: 'queued', createdAt: now, updatedAt: now, attempt: 1, sequence: seq,
  };
  manager.jobs.set(job.id, job);
  await manager.persist(job);
  await runCoarse(job, { config, manager });
  return job;
}

const slimFrames = (view) => view.frames.map((f) => ({ sheet: f.sheet, cell: f.cell, frameAt: f.frameAt, start: f.start, end: f.end }));

async function inspectCase(job, name, args, cfg) {
  const before = job.timeline.deepViews.length;
  try {
    const r = await runInspect(job, { question: `S3.3 自测：${name}`, ...args }, { config: cfg || config, manager, kit });
    const v = r.view;
    const rec = {
      ok: true, name, jobId: job.id, jobDir: job.dir, viewId: v.id, mode: v.mode,
      args, fps: v.fps, requestedMaxFrames: v.requestedMaxFrames,
      range: v.range, frameCount: v.frames.length, sheetCount: v.sheetCount, cellCount: v.cellCount,
      images: v.images.map((im) => ({ image: im.image, width: im.width, height: im.height, cellW: im.cellW, cellH: im.cellH, cells: im.cells.length })),
      frames: slimFrames(v),
      sampling: v.sampling ? {
        mode: v.sampling.mode, fpsCeiling: v.sampling.fpsCeiling, maxFrames: v.sampling.maxFrames, maxSheets: v.sampling.maxSheets,
        minGap: v.sampling.minGap, params: v.sampling.params, counts: v.sampling.counts, points: v.sampling.points,
        requestedCount: v.sampling.requestedCount, normalizedCount: v.sampling.normalizedCount, dedupedCount: v.sampling.dedupedCount,
        timesActual: v.sampling.timesActual, targetFrames: v.sampling.targetFrames,
      } : null,
      activity: v.activity || null,
      timings: v.timings, deepViews: job.timeline.deepViews.length,
      fileExists: v.images.every((im) => existsSync(join(job.dir, im.image))),
    };
    results.push(rec);
    console.log(JSON.stringify({ ok: true, name, jobId: job.id, viewId: v.id, mode: v.mode, frames: v.frames.length, sheets: v.sheetCount, frameAt: v.frames.map((f) => f.frameAt), counts: v.sampling?.counts, scanMs: v.timings?.scanMs, renderMs: v.timings?.renderMs, totalMs: v.timings?.totalMs }));
    return r;
  } catch (e) {
    const rec = { ok: false, name, jobId: job.id, jobDir: job.dir, args, error: String(e?.message ?? e), deepViewsBefore: before, deepViewsAfter: job.timeline.deepViews.length };
    results.push(rec);
    console.log(JSON.stringify({ ok: false, name, error: rec.error.slice(0, 160), deepViewsBefore: before, deepViewsAfter: job.timeline.deepViews.length }));
    return { error: e };
  }
}

// ---------------- 电梯：uniform regression + adaptive static ----------------
const dianti = await newJob('电梯：双人声，唱歌.mp4', '电梯');
await inspectCase(dianti, 'uniform_0-3s_4fps_12', { from: 0, to: 3, fps: 4, maxFrames: 12, mode: 'uniform' });
await inspectCase(dianti, 'uniform_20-20.5s_4fps', { from: 20, to: 20.5, fps: 4, mode: 'uniform' });
await inspectCase(dianti, 'adaptive_0-3s_default', { from: 0, to: 3 });
await inspectCase(dianti, 'adaptive_10-13s_default', { from: 10, to: 13 });

// ---------------- 游戏制作：adaptive action/static + times + multi-sheet ----------------
const youxi = await newJob('游戏制作：英文.mp4', '游戏制作');
await inspectCase(youxi, 'adaptive_4.5-8.5s_fps4_12', { from: 4.5, to: 8.5 });
await inspectCase(youxi, 'adaptive_4.5-8.5s_fps8_24', { from: 4.5, to: 8.5, fps: 8, maxFrames: 24 });
await inspectCase(youxi, 'times_4pts', { times: [5.83, 6.13, 6.53, 7.5] });
const t24 = Array.from({ length: 24 }, (_, i) => +(5.0 + i * 0.1).toFixed(1));
await inspectCase(youxi, 'times_24pts_maxSheets2', { times: t24, maxSheets: 2 });
const t48 = Array.from({ length: 48 }, (_, i) => +(5.0 + i * 0.1).toFixed(1));
await inspectCase(youxi, 'times_48pts_maxSheets3', { times: t48, maxSheets: 3, maxFrames: 48 });
await inspectCase(youxi, 'adaptive_9-12s_default', { from: 9, to: 12 });

// ---------------- extra static samples (PPT + 口播) ----------------
const ppt = await newJob('王甜心ppt：只有背景人声歌曲.mp4', 'PPT');
await inspectCase(ppt, 'adaptive_6-9s_ppt_default', { from: 6, to: 9 });
const doubao = await newJob('可怜豆包：单人声口播.mp4', '口播');
await inspectCase(doubao, 'adaptive_9-12s_koubo_default', { from: 9, to: 12 });

// ---------------- error paths with side-effect accounting ----------------
async function listInspect(job) {
  const p = join(job.dir, 'inspect');
  if (!existsSync(p)) return [];
  const out = [];
  for (const d of await readdir(p)) for (const f of await readdir(join(p, d))) out.push(`${d}/${f}`);
  return out.sort();
}
const lastView = youxi.timeline.deepViews.at(-1);
// wait: youxi now has 6 deepViews; use dedicated limit job below
const limitJob = await newJob('电梯：双人声，唱歌.mp4', '次数上限');
const limitCfg = configLimit;
for (let i = 0; i < 3; i += 1) await inspectCase(limitJob, `limit_success_${i + 1}`, { times: [1, 2], maxInspects: 3 }, limitCfg);
const filesBeforeLimit = await listInspect(limitJob);
const viewsBeforeLimit = limitJob.timeline.deepViews.length;
await inspectCase(limitJob, 'limit_4th_rejected', { times: [1.5], maxInspects: 3 }, limitCfg);
const filesAfterLimit = await listInspect(limitJob);
results.push({ ok: true, name: 'limit_no_side_effect_check', viewsBefore: viewsBeforeLimit, viewsAfter: limitJob.timeline.deepViews.length, filesBefore: filesBeforeLimit.length, filesAfter: filesAfterLimit.length, newFiles: filesAfterLimit.filter((f) => !filesBeforeLimit.includes(f)) });

const beforeErrors = { views: youxi.timeline.deepViews.length, files: await listInspect(youxi), timelineRaw: JSON.stringify(youxi.timeline) };
for (const [name, args] of [
  ['err_times_empty', { times: [] }],
  ['err_times_49', { times: Array.from({ length: 49 }, (_, i) => +(5 + i * 0.1).toFixed(1)) }],
  ['err_times_negative', { times: [-0.5, 1] }],
  ['err_times_at_duration', { times: [youxi.timeline.video.duration] }],
  ['err_times_plus_from', { times: [5], from: 0, to: 5 }],
  ['err_times_plus_fps', { times: [5], fps: 4 }],
  ['err_maxSheets_0', { times: [5], maxSheets: 0 }],
  ['err_maxSheets_4', { times: [5], maxSheets: 4 }],
  ['err_window_lt_0.2', { from: 1, to: 1.05 }],
  ['err_from_gt_to', { from: 5, to: 3 }],
  ['err_question_empty', { times: [5], question: '   ' }],
]) {
  if (args.question === '   ') args.question = '   ';
  await inspectCase(youxi, name, args);
}
const afterErrors = { views: youxi.timeline.deepViews.length, files: await listInspect(youxi) };
results.push({ ok: true, name: 'error_no_side_effect_check', viewsBefore: beforeErrors.views, viewsAfter: afterErrors.views, filesBefore: beforeErrors.files.length, filesAfter: afterErrors.files.length, newFiles: afterErrors.files.filter((f) => !beforeErrors.files.includes(f)), timelineUnchanged: beforeErrors.timelineRaw === JSON.stringify(youxi.timeline) });
results.push({ ok: configSnapshot === JSON.stringify(config), name: 'config_not_written_back' });

// ---------------- summary ----------------
const summary = {
  generatedAt: new Date().toISOString(), outRoot, config, kitVersion: kit.version,
  jobs: [...manager.jobs.values()].map((j) => ({ id: j.id, dir: j.dir, input: j.inputName, status: j.status, duration: j.timeline?.video?.duration, coarseImages: j.timeline?.coarse?.images?.length, deepViews: j.timeline?.deepViews?.length, schemaVersion: j.timeline?.schemaVersion })),
  results,
};
await writeFile(join(outRoot, 'self-test-result.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log('OUT_ROOT=' + outRoot);
console.log('SUMMARY=' + JSON.stringify({ total: results.length, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).map((r) => r.name) }));
