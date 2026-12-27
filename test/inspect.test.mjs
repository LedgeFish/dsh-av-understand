import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planInspectSampling, runInspect, INSPECT_MAX_FRAMES_CEILING } from '../src/inspect.js';
import { sheetCellInfo } from '../src/sheets.js';

test('fps=1 samples about once per second across the whole requested range', () => {
  const p = planInspectSampling({ from: 24, to: 35, fps: 1, sourceFps: 30 });
  assert.equal(p.fps, 1);
  assert.equal(p.targetFrames, 11);
  assert.equal(p.cuts.length, 10);
  assert.equal(p.cuts[0].t, 25);
  assert.equal(p.cuts.at(-1).t, 34);
  for (let i = 1; i < p.cuts.length; i += 1) assert.ok(Math.abs((p.cuts[i].t - p.cuts[i - 1].t) - 1) < 1e-9);
});

test('fps=4 increases density and is capped by inspectMaxFrames', () => {
  const p = planInspectSampling({ from: 50, to: 60, fps: 4, sourceFps: 30, maxFrames: 12 });
  assert.equal(p.fps, 4);
  assert.equal(p.targetFrames, 12);
  assert.equal(p.cuts.length, 11);
  assert.ok(Math.abs(p.cuts[0].t - (50 + 10 / 12)) < 1e-9);
  assert.ok(Math.abs(p.cuts.at(-1).t - (50 + 10 * 11 / 12)) < 1e-9);
  for (let i = 1; i < p.cuts.length; i += 1) assert.ok(Math.abs((p.cuts[i].t - p.cuts[i - 1].t) - 10 / 12) < 1e-9);
});

test('short ranges keep at least four frames when possible but never exceed source frames', () => {
  assert.equal(planInspectSampling({ from: 10, to: 10.2, fps: 4, sourceFps: 30 }).targetFrames, 4);
  assert.equal(planInspectSampling({ from: 10, to: 10.1, fps: 4, sourceFps: 30 }).targetFrames, 3);
  assert.equal(planInspectSampling({ from: 10, to: 10.05, fps: 4, sourceFps: 30 }).targetFrames, 1);
  assert.equal(planInspectSampling({ from: 0, to: 1, fps: 4, sourceFps: 2 }).targetFrames, 2);
});

test('uniform fps defaults to 4 and is clamped to 0.25-8; frame cap has a safety ceiling', () => {
  assert.equal(planInspectSampling({ from: 0, to: 4, fps: undefined, sourceFps: 30 }).fps, 4);
  assert.equal(planInspectSampling({ from: 0, to: 4, fps: 9, sourceFps: 30 }).fps, 8);
  assert.equal(planInspectSampling({ from: 0, to: 4, fps: 6, sourceFps: 30 }).fps, 6);
  assert.equal(planInspectSampling({ from: 0, to: 4, fps: 0.01, sourceFps: 30 }).fps, 0.25);
  assert.equal(planInspectSampling({ from: 0, to: 20, fps: 4, sourceFps: 30, maxFrames: 999 }).targetFrames, INSPECT_MAX_FRAMES_CEILING);
});

test('sheetCellInfo reports actual uniform cell size instead of storyboard base size', () => {
  const sheet = {
    cellW: 147, cellH: 258,
    cells: [1, 2, 3, 4].map((i) => ({ i, cell: { w: 294, h: 516 } })),
  };
  const info = sheetCellInfo(sheet);
  assert.equal(info.cellW, 294);
  assert.equal(info.cellH, 516);
  assert.equal(info.cellUniform, true);
  assert.deepEqual(info.cells.map((c) => c.cell), [1, 2, 3, 4]);
});

test('sheetCellInfo lists each rendered size on a mixed-layout sheet', () => {
  const sheet = {
    cellW: 143, cellH: 254,
    cells: [
      { i: 1, cell: { w: 238, h: 423 } },
      { i: 2, cell: { w: 238, h: 423 } },
      { i: 3, cell: { w: 143, h: 254 } },
      { i: 4, cell: { w: 142, h: 254 } },
    ],
  };
  const info = sheetCellInfo(sheet);
  assert.equal(info.cellW, 238);
  assert.equal(info.cellH, 423);
  assert.equal(info.cellUniform, false);
  assert.deepEqual(info.cells, [
    { cell: 1, width: 238, height: 423 },
    { cell: 2, width: 238, height: 423 },
    { cell: 3, width: 143, height: 254 },
    { cell: 4, width: 142, height: 254 },
  ]);
});

const TEST_DURATION = 95.364;

function makeInspectJob(dir, { duration = TEST_DURATION, sourceFps = 30 } = {}) {
  const now = new Date().toISOString();
  return {
    id: 'job-inspect-test', input: 'unused.mp4', dir, status: 'coarse_ready', stage: 'done', updatedAt: now,
    video: { fps: sourceFps },
    timeline: { video: { duration, fps: sourceFps }, shots: [], frames: [], deepViews: [], updatedAt: now, status: 'coarse_ready' },
  };
}

function makeInspectManager() {
  return {
    logs: [], persisted: 0,
    async log(_job, message) { this.logs.push(message); },
    async writeTimeline(_job, timeline) { this.timeline = timeline; },
    async persist(_job) { this.persisted += 1; },
  };
}

// Mirrors the window arithmetic in dsh-video-storyboard/src/storyboard/pipeline.js:
// winStart = max(0, min(from, duration-0.2)), winDur = max(0.2, winEnd-winStart). The returned
// sheet has opts.maxFrames cells that partition that actual (possibly expanded) window.
function makeInspectStoryboard(calls, duration = TEST_DURATION) {
  return {
    async runStoryboard(opts) {
      calls.push(opts);
      const winStart = Math.max(0, Math.min(opts.from, duration - 0.2));
      const winEnd = Math.min(duration, opts.to);
      const winDur = Math.max(0.2, winEnd - winStart);
      const count = Math.max(1, opts.maxFrames);
      const cells = [];
      for (let k = 0; k < count; k += 1) {
        const start = winStart + (winDur * k) / count;
        const end = winStart + (winDur * (k + 1)) / count;
        cells.push({ i: k + 1, t_start: start, t_end: end, t_frame: (start + end) / 2, cell: { w: 64, h: 36 } });
      }
      return { sheets: [{ sheet: 1, width: 64 * count, height: 36, cellW: 64, cellH: 36, png: Buffer.from([137, 80, 78, 71]), cells }] };
    },
  };
}

test('runInspect explicitly rejects windows shorter than the 0.2s storyboard floor (interior and tail)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-inspect-short-'));
  try {
    const calls = [];
    const manager = makeInspectManager();
    const deps = { config: {}, manager, storyboard: makeInspectStoryboard(calls) };
    const rejected = [[1, 1.05], [0, 0.1], [0, 0.05], [95.264, 95.364], [95.2, 95.364], [95.214, 95.4]];
    for (const [from, to] of rejected) {
      const job = makeInspectJob(dir);
      await assert.rejects(
        () => runInspect(job, { from, to, fps: 4, question: '发生了什么', mode: 'uniform' }, deps),
        (e) => {
          assert.match(e.message, /精看时间窗口过短/);
          assert.match(e.message, /至少 0\.2s/);
          assert.match(e.message, /例如 \d+(\.\d+)?-\d+(\.\d+)?s/);
          return true;
        },
        `request ${from}-${to}s should be rejected`,
      );
      assert.equal(job.timeline.deepViews.length, 0, 'a rejected request must not append a deepView');
    }
    assert.equal(calls.length, 0, 'storyboard must not be called for rejected windows');
    assert.equal(manager.persisted, 0, 'a rejected request must not persist a timeline');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('runInspect appends frames-only deepViews without calling or storing any model answer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-inspect-ok-'));
  try {
    const calls = [];
    const manager = makeInspectManager();
    const deps = { config: { inspectMaxFrames: 12 }, manager, storyboard: makeInspectStoryboard(calls) };
    const cases = [
      { from: 1, to: 1.2, fps: 4, target: 4 },
      { from: 0, to: 0.2, fps: 4, target: 4 },
      { from: 24, to: 35, fps: 1, target: 11 },
      { from: 50, to: 60, fps: 4, target: 12 },
      { from: 95.164, to: 95.364, fps: 4, target: 4 },
      { from: 95.164, to: 95.4, fps: 4, target: 4 },
    ];
    for (const c of cases) {
      const job = makeInspectJob(dir);
      const hi = Math.min(c.to, TEST_DURATION);
      const { view } = await runInspect(job, { from: c.from, to: c.to, fps: c.fps, question: '画面是什么', mode: 'uniform' }, deps);
      assert.equal(view.range.from, c.from);
      assert.equal(view.range.to, +hi.toFixed(3));
      assert.equal(view.frames.length, c.target, `frame count for ${c.from}-${c.to}s fps=${c.fps}`);
      assert.equal(view.images.length, 1);
      assert.equal(view.images[0].imageIndex, 1);
      assert.equal(view.images[0].role, 'inspect-sheet');
      assert.ok(view.images[0].cellW > 0 && view.images[0].cellH > 0);
      assert.equal(view.images[0].cellUniform, true);
      assert.equal(view.images[0].cells.length, c.target);
      assert.equal('answer' in view, false, 'model answer is no longer generated by the plugin');
      assert.equal('model' in view, false);
      assert.equal('status' in view, false);
      for (const f of view.frames) {
        assert.equal(f.sheet, 1);
        assert.ok(f.start >= c.from - 1e-3, `${c.from}-${c.to}s: start ${f.start} < from`);
        assert.ok(f.end <= hi + 1e-3, `${c.from}-${c.to}s: end ${f.end} > to ${hi}`);
        assert.ok(f.frameAt >= c.from - 1e-3 && f.frameAt <= hi + 1e-3, `${c.from}-${c.to}s: frameAt ${f.frameAt} outside [from,to]`);
        assert.ok(f.end > f.start, 'frame interval must have positive length');
      }
      const opts = calls.at(-1);
      assert.equal(opts.from, c.from, 'inspect must pass the requested from to storyboard');
      assert.equal(opts.to, hi, 'inspect must pass min(to, duration) to storyboard');
      assert.equal(opts.maxFrames, c.target);
      assert.equal(opts.integral, false);
      assert.equal(opts.precomputed.cuts.length, c.target - 1);
      for (const cut of opts.precomputed.cuts) {
        assert.ok(cut.t > c.from && cut.t < hi, 'precomputed cuts must lie inside the requested range');
      }
      assert.equal(job.timeline.deepViews.length, 1, 'inspect appends one deepView');
      assert.equal(job.timeline.deepViews[0].question, '画面是什么');
      assert.ok(job.timeline.deepViews[0].timings.totalMs >= 0);
      assert.equal(job.timeline.status, 'deep_ready');
      assert.equal(job.status, 'deep_ready');
    }
    assert.deepEqual(calls.map((o) => o.maxFrames), [4, 4, 11, 12, 4, 4]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('inspect fps and maxFrames default from config and can be temporarily overridden by tool args', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-inspect-config-'));
  try {
    const calls = [];
    const manager = makeInspectManager();
    const config = { inspectFps: 0.5, inspectMaxFrames: 6 };
    const deps = { config, manager, storyboard: makeInspectStoryboard(calls) };
    let job = makeInspectJob(dir);
    let r = await runInspect(job, { from: 0, to: 10, question: '默认参数', mode: 'uniform' }, deps);
    assert.equal(r.view.fps, 0.5);
    assert.equal(r.view.frames.length, 5); // ceil(10 * 0.5) = 5, under the config cap 6
    assert.equal(calls.at(-1).maxFrames, 5);
    job = makeInspectJob(dir);
    r = await runInspect(job, { from: 0, to: 10, fps: 2, maxFrames: 8, question: '用户要求更密', mode: 'uniform' }, deps);
    assert.equal(r.view.fps, 2);
    assert.equal(r.view.frames.length, 8);
    assert.equal(r.view.requestedMaxFrames, 8);
    assert.equal(calls.at(-1).maxFrames, 8);
    job = makeInspectJob(dir);
    r = await runInspect(job, { from: 0, to: 20, fps: 99, maxFrames: 999, question: '安全阀', mode: 'uniform' }, deps);
    assert.equal(r.view.fps, 8);
    assert.equal(r.view.frames.length, INSPECT_MAX_FRAMES_CEILING);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('uniform runInspect defaults to 4 fps and uses from/to to limit the inspected seconds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-inspect-default-fps-'));
  try {
    const calls = [];
    const manager = makeInspectManager();
    const job = makeInspectJob(dir);
    const deps = { config: {}, manager, storyboard: makeInspectStoryboard(calls) };
    const r = await runInspect(job, { from: 10, to: 13, question: '默认 4fps 看 10–13 秒', mode: 'uniform' }, deps);
    assert.equal(r.view.fps, 4);
    assert.equal(r.view.requestedMaxFrames, 12);
    assert.equal(r.view.frames.length, 12);
    assert.equal(calls.at(-1).maxFrames, 12);
    assert.equal(calls.at(-1).from, 10);
    assert.equal(calls.at(-1).to, 13);
    assert.equal(calls.at(-1).fps, undefined, 'storyboard uses precomputed cuts, not an fps knob');
    for (const f of r.view.frames) {
      assert.ok(f.start >= 10 - 1e-3 && f.end <= 13 + 1e-3);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('maxInspectsPerJob caps successful inspections; maxInspects overrides temporarily with no rejected side effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-inspect-limit-'));
  try {
    const calls = [];
    const manager = makeInspectManager();
    const job = makeInspectJob(dir);
    const deps = { config: { maxInspectsPerJob: 1 }, manager, storyboard: makeInspectStoryboard(calls) };
    await runInspect(job, { from: 0, to: 1, question: '第一次', mode: 'uniform' }, deps);
    assert.equal(job.timeline.deepViews.length, 1);
    await assert.rejects(
      () => runInspect(job, { from: 2, to: 3, question: '第二次', mode: 'uniform' }, deps),
      /精看次数已达上限 1/,
    );
    assert.equal(job.timeline.deepViews.length, 1, 'rejected request must not append');
    assert.equal(calls.length, 1, 'rejected request must not call storyboard');
    await runInspect(job, { from: 2, to: 3, question: '用户明确要求不限次数', maxInspects: 0, mode: 'uniform' }, deps);
    assert.equal(job.timeline.deepViews.length, 2);
    await assert.rejects(() => runInspect(job, { from: 4, to: 5, question: '上限2', maxInspects: 2, mode: 'uniform' }, deps), /精看次数已达上限 2/);
    await runInspect(job, { from: 4, to: 5, question: '临时放宽到3', maxInspects: 3, mode: 'uniform' }, deps);
    assert.equal(job.timeline.deepViews.length, 3);
    for (const bad of ['abc', -1, 1.5]) {
      await assert.rejects(() => runInspect(job, { from: 6, to: 7, question: '非法覆盖', maxInspects: bad, mode: 'uniform' }, deps), /maxInspects 必须是 0（不限）或正整数/);
    }
    assert.equal(job.timeline.deepViews.length, 3);
    assert.equal(calls.length, 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// ============================== S3.3 / 0.6.0 adaptive, times, maxSheets ==============================
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { splitPoints } from '../src/inspectRender.js';

function fakeKit({ version = '0.9.0', missing = [], stats, scan } = {}) {
  const calls = { scan: 0, extract: 0, compose: 0, encode: 0, scanOpts: [], extractOpts: [] };
  const scoreSummary = (vals) => {
    const s = [...vals].sort((a, b) => a - b);
    const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
    return { p50: q(0.5), p90: q(0.9), p95: q(0.95), max: s.at(-1), frames: s.length };
  };
  return {
    version, missing, calls,
    storyboard: {
      fitCanvas: () => ({ width: 800, height: 450 }),
      scanSummary: scoreSummary,
      async scanShots(opts) {
        calls.scan += 1; calls.scanOpts.push(opts);
        if (scan) return scan(opts);
        return { stats: typeof stats === 'function' ? stats(opts) : stats };
      },
    },
    frames: {
      async extractFramesBatched(opts) {
        calls.extract += 1; calls.extractOpts.push(opts);
        const out = new Map();
        for (const j of opts.jobs) {
          const k = Math.max(0, Math.ceil(j.at * opts.fps - 1e-9));
          out.set(j.key, { buffer: Buffer.alloc(Math.max(1, j.cellW * j.cellH * 3)), t: k / opts.fps, via: 'local' });
        }
        return out;
      },
      async extractFrameWithFallback() { throw new Error('unexpected single-frame fallback'); },
    },
    sheet: {
      SEAM: 1,
      composePacked({ width, height }) { calls.compose += 1; return { buffer: Buffer.alloc(16), width, height }; },
      async encodePngBuffer(_b, w, h) { calls.encode += 1; return Buffer.from([0x89, 0x50, 0x4e, 0x47, w & 255, h & 255]); },
    },
  };
}

function scoreSeries(from, to, fn, step = 1 / 30) {
  const out = [];
  for (let k = 0; ; k += 1) {
    const t = from + k * step;
    if (t > to + 1e-9) break;
    out.push({ t: +t.toFixed(6), score: fn(t, k) });
  }
  return out;
}

test('adaptive default (no mode arg): static window uses 2s base grid, writes deepView/images, no scan fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-adaptive-static-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    const job = makeInspectJob(dir);
    const r = await runInspect(job, { from: 0, to: 3, question: '静态段' }, { config: {}, manager, kit });
    const v = r.view;
    assert.equal(v.mode, 'adaptive');
    assert.equal(v.fps, 4);
    assert.equal(v.requestedMaxFrames, 12);
    assert.equal(v.frames.length, 2);
    assert.deepEqual(v.frames.map((f) => f.frameAt), [0.767, 2.267]);
    assert.deepEqual(v.frames.map((f) => [f.cell, f.sheet]), [[1, 1], [2, 1]]);
    assert.deepEqual(v.frames.map((f) => [f.start, f.end]), [[0.625, 0.875], [2.125, 2.375]]);
    assert.deepEqual(v.sampling.counts, { base: 2, motion: 0, peak: 0, fill: 0 });
    assert.deepEqual(v.sampling.points.map((p) => [p.t, p.source]), [[0.75, 'base'], [2.25, 'base']]);
    assert.equal(v.sampling.params.motionFloor, 5);
    assert.equal(v.sampling.params.motionEquivSec, 0.75);
    assert.equal(v.sampling.params.peakAbs, 15);
    assert.equal(v.sampling.params.peakHalfWindowSec, 0.2);
    assert.equal(v.sampling.params.fillFloor, 10);
    assert.equal(v.sampling.params.staticEverySec, 2);
    assert.equal(v.sampling.minGap, 0.25);
    assert.equal(v.images.length, 1);
    assert.equal(v.images[0].image, 'video/inspect-1.png');
    assert.equal(v.sheetCount, 1);
    assert.equal(v.cellCount, 2);
    assert.ok(v.activity && v.activity.frames > 80 && v.activity.scanFps === 30);
    assert.equal(kit.calls.scan, 1);
    assert.equal(kit.calls.extract, 1);
    assert.equal(kit.calls.scanOpts[0].threshold, 'auto');
    assert.equal(kit.calls.scanOpts[0].fps, 30);
    assert.ok(existsSync(join(dir, 'video', 'inspect-1.png')));
    assert.equal(job.timeline.deepViews.length, 1);
    assert.equal(job.status, 'deep_ready');
    assert.equal(JSON.stringify(v).includes('answer'), false);
    assert.deepEqual(Object.keys(v.frames[0]).sort(), ['cell', 'end', 'frameAt', 'height', 'sheet', 'start', 'width']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('adaptive fast window: default fps=4/maxFrames=12 hits 5.83s and 7.50s peaks; fps=8/maxFrames=24 is denser in the action region', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-adaptive-fast-'));
  try {
    const stats = scoreSeries(4.5, 8.5, (t) => {
      if (Math.abs(t - 5.833333) < 1e-4) return 86.42;
      if (Math.abs(t - 7.5) < 1e-4) return 80.9;
      if (t >= 6.0 && t <= 7.4 && Math.abs((t / 0.13) - Math.round(t / 0.13)) < 0.08) return 12;
      return 1;
    });
    const manager = makeInspectManager();
    const kit1 = fakeKit({ stats });
    const job1 = makeInspectJob(dir);
    const a4 = await runInspect(job1, { from: 4.5, to: 8.5, question: '快动作' }, { config: {}, manager, kit: kit1 });
    const v4 = a4.view;
    assert.equal(v4.mode, 'adaptive');
    assert.ok(v4.frames.length <= 12 && v4.frames.length >= 5);
    for (const hit of [5.833, 7.5]) {
      assert.ok(v4.frames.some((f) => Math.abs(f.frameAt - hit) <= 0.05), `fps=4 plan must hit ${hit}s peak, got ${v4.frames.map((f) => f.frameAt).join(',')}`);
    }
    const fast4 = v4.frames.filter((f) => f.frameAt >= 6.0 && f.frameAt <= 7.6).length;
    const kit2 = fakeKit({ stats });
    const job2 = makeInspectJob(dir);
    const a8 = await runInspect(job2, { from: 4.5, to: 8.5, fps: 8, maxFrames: 24, question: '更密' }, { config: {}, manager, kit: kit2 });
    const v8 = a8.view;
    assert.equal(v8.fps, 8);
    assert.equal(v8.requestedMaxFrames, 24);
    assert.ok(v8.frames.length > v4.frames.length, 'fps=8/maxFrames=24 should return more frames');
    assert.ok(v8.frames.length <= 24, 'never exceeds maxFrames=24');
    const fast8 = v8.frames.filter((f) => f.frameAt >= 6.0 && f.frameAt <= 7.6).length;
    assert.ok(fast8 > fast4, `action region 6.0-7.6 should be denser: fps8=${fast8} vs fps4=${fast4}`);
    assert.ok(fast8 >= 7);
    for (const hit of [5.833, 7.5]) {
      assert.ok(v8.frames.some((f) => Math.abs(f.frameAt - hit) <= 0.05));
    }
    // fps=8 min gap 0.125s => adjacent planned points are never closer than that
    const pts = v8.sampling.points.map((p) => p.t);
    for (let i = 1; i < pts.length; i += 1) assert.ok(pts[i] - pts[i - 1] >= 0.125 - 1e-3);
    assert.equal(kit2.calls.extractOpts[0].jobs.length, v8.frames.length);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('adaptive maxFrames=1 is allowed and yields a single frame; config-driven maxSheets splits static points across sheets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-adaptive-one-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    const job = makeInspectJob(dir);
    const r = await runInspect(job, { from: 0, to: 3, question: '只要一帧', maxFrames: 1 }, { config: {}, manager, kit });
    assert.equal(r.view.frames.length, 1);
    assert.equal(r.view.frames[0].frameAt, 0.767);
    const job2 = makeInspectJob(dir);
    const r2 = await runInspect(job2, { from: 0, to: 3, question: '两张' }, { config: { inspectMaxSheets: 2, inspectMotionFloor: 5 }, manager, kit });
    assert.equal(r2.view.images.length, 2, 'config inspectMaxSheets=2 should be applied');
    assert.deepEqual(r2.view.frames.map((f) => [f.sheet, f.cell]), [[1, 1], [2, 1]]);
    assert.deepEqual(r2.view.images.map((im) => im.sheet), [1, 2]);
    assert.equal(r2.view.sampling.maxSheets, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('times: exact points are rendered without scanning, sorted ascending, frameAt source-aligned and mapped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-times-basic-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit({ scan: async () => { throw new Error('scanShots must not be called for times'); } });
    const job = makeInspectJob(dir);
    const raw = [7.5, 5.83, 6.13, 6.53];
    const r = await runInspect(job, { times: raw, question: '这些点发生了什么' }, { config: {}, manager, kit });
    const v = r.view;
    assert.equal(v.mode, 'times');
    assert.equal(kit.calls.scan, 0, 'times must not scan');
    assert.deepEqual(v.range, { from: 5.83, to: 7.5 });
    assert.deepEqual(v.times, raw, 'deepView.times holds the original request array');
    assert.deepEqual(v.frames.map((f) => f.frameAt), [5.833, 6.133, 6.533, 7.5]);
    assert.deepEqual(v.frames.map((f) => [f.sheet, f.cell]), [[1, 1], [1, 2], [1, 3], [1, 4]]);
    assert.deepEqual(v.frames.map((f) => f.start), [5.813, 6.113, 6.513, 7.483]);
    assert.deepEqual(v.frames.map((f) => f.end), [5.847, 6.147, 6.547, 7.517]);
    for (let i = 0; i < raw.length; i += 1) {
      const sorted = [...raw].sort((a, b) => a - b);
      assert.ok(Math.abs(v.frames[i].frameAt - sorted[i]) <= 1 / 30 + 1e-9);
      assert.ok(Math.abs(v.sampling.timesActual[i].requestedAt - sorted[i]) < 1e-9);
      assert.ok(Math.abs(v.sampling.timesActual[i].deltaSec - (v.frames[i].frameAt - sorted[i])) < 1e-9);
    }
    assert.equal(v.requestedMaxFrames, null);
    assert.equal(v.fps, null);
    assert.equal(v.images.length, 1);
    assert.equal(v.images[0].image, 'video/inspect-1.png');
    assert.equal(v.sampling.requestedCount, 4);
    assert.equal(v.sampling.normalizedCount, 4);
    assert.equal(v.sampling.dedupedCount, 0);
    assert.equal(job.timeline.deepViews.length, 1);
    assert.ok(existsSync(join(dir, 'video', 'inspect-1.png')));
    assert.equal(kit.calls.extract, 1);
    assert.equal(kit.calls.extractOpts[0].jobs.length, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('times dedupe: keeps the earlier point of pairs closer than 0.05s, keeps exactly 0.05s apart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-times-dedupe-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit();
    const job = makeInspectJob(dir);
    const r = await runInspect(job, { times: [5.06, 5.0, 5.03, 5.01, 4.999], question: '去重' }, { config: {}, manager, kit });
    const v = r.view;
    assert.equal(v.sampling.requestedCount, 5);
    assert.equal(v.sampling.dedupedCount, 3);
    assert.equal(v.sampling.normalizedCount, 2);
    assert.deepEqual(v.sampling.times, [4.999, 5.06]);
    assert.deepEqual(v.frames.map((f) => f.frameAt), [5, 5.067]);
    assert.equal(v.frames.length, 2);
    const job2 = makeInspectJob(dir);
    const r2 = await runInspect(job2, { times: [5.0, 5.05], question: '恰好 0.05' }, { config: {}, manager, kit });
    assert.deepEqual(r2.view.sampling.times, [5.0, 5.05]);
    assert.equal(r2.view.frames.length, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('times/material errors reject with Chinese messages and zero side effects (no deepView, image, scan, extract or persist)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-times-errors-'));
  try {
    const kit = fakeKit();
    const cases = [
      [{ times: [], question: 'q' }, /times 不能为空数组/],
      [{ times: Array.from({ length: 49 }, (_, i) => +(i * 0.1).toFixed(1)), question: 'q' }, /times 最多 48 个点，本次传入 49 个/],
      [{ times: [-0.1, 1], question: 'q' }, /必须 >= 0/],
      [{ times: [10], question: 'q' }, /超出可用范围.*要求 0 <= t < duration/],
      [{ times: [10.5], question: 'q' }, /超出可用范围/],
      [{ times: ['1'], question: 'q' }, /必须是有限数字/],
      [{ times: [1, null], question: 'q' }, /必须是有限数字/],
      [{ times: 'abc', question: 'q' }, /必须是数字数组/],
      [{ times: [1], from: 0, to: 1, question: 'q' }, /times 与 from\/to\/fps 不能同时传入/],
      [{ times: [1], from: 0, question: 'q' }, /不能同时传入/],
      [{ times: [1], to: 2, question: 'q' }, /不能同时传入/],
      [{ times: [1], fps: 4, question: 'q' }, /不能同时传入/],
      [{ times: [1], mode: 'uniform', question: 'q' }, /不能同时指定 mode:"uniform"/],
      [{ times: [1], question: '   ' }, /question 不能为空/],
      [{ from: 0, to: 1 }, /question 不能为空/],
    ];
    for (const [args, re] of cases) {
      const manager = makeInspectManager();
      const job = makeInspectJob(dir, { duration: 10 });
      await assert.rejects(() => runInspect(job, args, { config: {}, manager, kit }), (e) => {
        assert.match(e.message, re);
        return true;
      });
      assert.equal(job.timeline.deepViews.length, 0, `rejected ${JSON.stringify(args)} appended a deepView`);
      assert.equal(manager.persisted, 0);
      assert.equal(manager.logs.length, 0);
      assert.equal(kit.calls.scan + kit.calls.extract + kit.calls.compose + kit.calls.encode, 0, 'no rendering work on rejected input');
      assert.equal(existsSync(join(dir, 'video')), false, 'no image directory created by rejected input');
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('times 24 points + maxSheets 2 => 2 sheets of 12 with per-sheet cells from 1 and time-ordered 24 unique frames', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-times-24-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit();
    const job = makeInspectJob(dir);
    const times = Array.from({ length: 24 }, (_, i) => +(2.0 + i * 0.1).toFixed(1));
    const r = await runInspect(job, { times, question: '24 点两张', maxSheets: 2 }, { config: {}, manager, kit });
    const v = r.view;
    assert.equal(v.frames.length, 24);
    assert.equal(v.images.length, 2);
    assert.equal(v.images[0].imageIndex, 1);
    assert.equal(v.images[1].imageIndex, 2);
    assert.deepEqual(v.images.map((im) => im.sheet), [1, 2]);
    assert.deepEqual(v.images.map((im) => im.image), ['video/inspect-1.png', 'video/inspect-2.png']);
    assert.equal(v.images[0].cells.length, 12);
    assert.equal(v.images[1].cells.length, 12);
    assert.deepEqual(v.frames.slice(0, 12).map((f) => f.cell), Array.from({ length: 12 }, (_, i) => i + 1));
    assert.deepEqual(v.frames.slice(12).map((f) => f.cell), Array.from({ length: 12 }, (_, i) => i + 1));
    assert.deepEqual(v.frames.slice(0, 12).map((f) => f.sheet), new Array(12).fill(1));
    assert.deepEqual(v.frames.slice(12).map((f) => f.sheet), new Array(12).fill(2));
    assert.equal(new Set(v.frames.map((f) => `${f.sheet}:${f.cell}`)).size, 24);
    for (let i = 0; i < 24; i += 1) {
      assert.ok(Math.abs(v.frames[i].frameAt - times[i]) <= 1 / 30 + 1e-9, `frame ${i} alignment within 1/30s`);
      if (i > 0) assert.ok(v.frames[i].frameAt > v.frames[i - 1].frameAt, 'frameAt strictly ascending');
    }
    assert.equal(r.sheetBuffers.length, 2);
    assert.ok(existsSync(join(dir, 'video', 'inspect-1.png')));
    assert.ok(existsSync(join(dir, 'video', 'inspect-2.png')));
    assert.equal(existsSync(join(dir, 'video', 'inspect-3.png')), false);
    // no maxSheets argument => config default 1 sheet even for 24 points
    const job2 = makeInspectJob(dir);
    const r2 = await runInspect(job2, { times, question: '默认一张', maxInspects: 0 }, { config: {}, manager, kit });
    assert.equal(r2.view.mode, 'times');
    assert.equal(r2.view.images.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('times 48 points + maxSheets 3 + maxFrames 48 boundary succeeds; 48 points also succeeds with default maxFrames 12', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-times-48-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit();
    const job = makeInspectJob(dir);
    const times = Array.from({ length: 48 }, (_, i) => +(0.5 + i * 0.1).toFixed(1)).reverse();
    const r = await runInspect(job, { times, question: '48 点三张', maxSheets: 3, maxFrames: 48 }, { config: {}, manager, kit });
    const v = r.view;
    assert.equal(v.frames.length, 48);
    assert.equal(v.images.length, 3);
    assert.deepEqual(v.images.map((im) => im.sheet), [1, 2, 3]);
    assert.deepEqual(v.images.map((im) => im.cells.length), [16, 16, 16]);
    for (let s = 0; s < 3; s += 1) {
      assert.deepEqual(v.frames.slice(s * 16, (s + 1) * 16).map((f) => f.sheet), new Array(16).fill(s + 1));
      assert.deepEqual(v.frames.slice(s * 16, (s + 1) * 16).map((f) => f.cell), Array.from({ length: 16 }, (_, i) => i + 1));
    }
    assert.equal(new Set(v.frames.map((f) => `${f.sheet}:${f.cell}`)).size, 48);
    for (let i = 0; i < 48; i += 1) {
      const expected = +(0.5 + i * 0.1).toFixed(1);
      assert.ok(Math.abs(v.frames[i].frameAt - expected) <= 1 / 30 + 1e-9);
    }
    for (const n of [1, 2, 3]) assert.ok(existsSync(join(dir, 'video', `inspect-${n}.png`)));
    // default config inspectMaxFrames=12 / inspectMaxSheets=1 does NOT cap times
    const job2 = makeInspectJob(dir);
    const r2 = await runInspect(job2, { times, question: '48 点默认配置' }, { config: {}, manager, kit });
    assert.equal(r2.view.frames.length, 48);
    assert.equal(r2.view.images.length, 1);
    assert.equal(r2.view.sampling.maxSheets, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('maxSheets is validated (0/4/non-integer rejected, no side effects) and adaptive points are split as already-equalized', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-maxsheets-bad-'));
  try {
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    for (const bad of [0, 4, 1.5, -1, 'abc']) {
      const manager = makeInspectManager();
      const job = makeInspectJob(dir);
      await assert.rejects(
        () => runInspect(job, { from: 0, to: 3, question: '非法张数', maxSheets: bad }, { config: {}, manager, kit }),
        /maxSheets 必须是 1–3 的整数/,
      );
      assert.equal(job.timeline.deepViews.length, 0);
      assert.equal(manager.persisted, 0);
      assert.equal(kit.calls.scan + kit.calls.extract, 0);
      assert.equal(existsSync(join(dir, 'video')), false);
    }
    const manager = makeInspectManager();
    const job = makeInspectJob(dir);
    const r = await runInspect(job, { from: 0, to: 3, question: '参数覆盖不写回', maxSheets: 3, fps: 8, maxFrames: 24 }, { config: {}, manager, kit });
    assert.equal(r.view.sampling.maxSheets, 3);
    assert.equal(r.view.images.length, 2, 'only 2 adaptive points in a static window => at most 2 sheets');
    assert.deepEqual(r.view.frames.map((f) => [f.sheet, f.cell]), [[1, 1], [2, 1]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('range-mode validation happens before scanning/rendering: missing from/to, bad range and <0.2s window in adaptive create no side effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-adaptive-badrange-'));
  try {
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    const cases = [
      [{ from: 0, question: 'q' }, /缺少精看范围/],
      [{ to: 2, question: 'q' }, /缺少精看范围/],
      [{ from: -1, to: 2, question: 'q' }, /时间范围无效：要求 0 <= from < to/],
      [{ from: 2, to: 2, question: 'q' }, /时间范围无效/],
      [{ from: 'a', to: 2, question: 'q' }, /from\/to 必须是数字/],
      [{ from: 0, to: 120, question: 'q' }, /时间范围超出视频时长/],
      [{ from: 1, to: 1.05, question: 'q' }, /精看时间窗口过短.*至少 0\.2s/],
      [{ from: 0, to: 3, question: 'q', mode: 'bogus' }, /mode 必须是 "adaptive"/],
    ];
    for (const [args, re] of cases) {
      const manager = makeInspectManager();
      const job = makeInspectJob(dir);
      await assert.rejects(() => runInspect(job, args, { config: {}, manager, kit }), re);
      assert.equal(job.timeline.deepViews.length, 0);
      assert.equal(manager.persisted, 0);
      assert.equal(kit.calls.scan + kit.calls.extract, 0);
      assert.equal(existsSync(join(dir, 'video')), false);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('adaptive scan failure / missing helper errors are explicit, retryable where applicable, and have no side effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-adaptive-errors-'));
  try {
    // scan failure
    let manager = makeInspectManager();
    let job = makeInspectJob(dir);
    const failing = fakeKit({ scan: async () => { throw new Error('ffmpeg decode error'); } });
    await assert.rejects(
      () => runInspect(job, { from: 0, to: 3, question: '扫描失败' }, { config: {}, manager, kit: failing }),
      (e) => {
        assert.match(e.message, /自适应活动扫描失败（可重试）/);
        assert.match(e.message, /ffmpeg decode error/);
        assert.match(e.message, /不会静默回退到等间隔/);
        assert.equal(e.retryable, true);
        assert.equal(e.code, 'activity_scan_failed');
        return true;
      },
    );
    assert.equal(job.timeline.deepViews.length, 0);
    assert.equal(manager.persisted, 0);
    assert.equal(failing.calls.extract, 0, 'failed scan must not render anything');
    assert.equal(existsSync(join(dir, 'video')), false);
    // missing scanShots helper
    const noScan = fakeKit();
    noScan.storyboard.scanShots = undefined;
    job = makeInspectJob(dir);
    await assert.rejects(
      () => runInspect(job, { from: 0, to: 3, question: '缺 scanShots' }, { config: {}, manager, kit: noScan }),
      /自适应活动扫描不可用：内置视觉层的 scanShots helper 不存在/,
    );
    // S3.5: a different version label is provenance only, not a gate; valid helpers still work.
    const legacyLabel = fakeKit({ version: '0.8.0', stats: scoreSeries(0, 3, () => 1.5) });
    job = makeInspectJob(dir);
    const ok = await runInspect(job, { from: 0, to: 3, question: '旧版本标签不再拒绝' }, { config: {}, manager, kit: legacyLabel });
    assert.equal(legacyLabel.calls.scan, 1);
    assert.equal(job.timeline.deepViews.length, 1);
    assert.equal(manager.persisted, 1);
    assert.equal(ok.view.mode, 'adaptive');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('inspect count limit (3) rejects the 4th adaptive/times request with no new deepView, files, scan or extract', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-limit-times-'));
  try {
    const manager = makeInspectManager();
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    const job = makeInspectJob(dir);
    const deps = { config: { maxInspectsPerJob: 3 }, manager, kit };
    const calls = [];
    for (let i = 0; i < 3; i += 1) {
      calls.push(i % 2 === 0
        ? await runInspect(job, { from: 0, to: 3, question: `第${i + 1}次`, maxInspects: 3 }, deps)
        : await runInspect(job, { times: [1, 2], question: `第${i + 1}次`, maxInspects: 3 }, deps));
    }
    assert.equal(job.timeline.deepViews.length, 3);
    assert.equal(manager.persisted, 3);
    const scanBefore = kit.calls.scan;
    const extractBefore = kit.calls.extract;
    const logsBefore = manager.logs.length;
    for (const args of [
      { from: 1, to: 2, question: '第4次 adaptive' },
      { times: [1.5], question: '第4次 times' },
      { from: 1, to: 2, question: '第4次 非法参数也先被次数拒绝', mode: 'bogus' },
    ]) {
      await assert.rejects(() => runInspect(job, args, deps), /精看次数已达上限 3（maxInspectsPerJob）；本次未抽帧、未写入 deepView/);
    }
    assert.equal(job.timeline.deepViews.length, 3);
    assert.equal(manager.persisted, 3);
    assert.equal(kit.calls.scan, scanBefore);
    assert.equal(kit.calls.extract, extractBefore);
    assert.equal(manager.logs.length, logsBefore);
    assert.equal(existsSync(join(dir, 'video', 'inspect-4.png')), false);
    const names = ['inspect-1.png', 'inspect-2.png', 'inspect-3.png', 'inspect-4.png'];
    assert.deepEqual(names.map((n) => existsSync(join(dir, 'video', n))), [true, true, true, false]);
    // explicit maxInspects=0 still allows more
    const r = await runInspect(job, { times: [1.5], question: '用户明确不限次数', maxInspects: 0 }, deps);
    assert.equal(r.view.id, 'deep-004');
    assert.equal(job.timeline.deepViews.length, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('temporary overrides (mode/fps/maxFrames/maxSheets/maxInspects/times) never write back to config; default inspectMode=uniform selects the old path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-no-writeback-'));
  try {
    const config = {
      inspectMode: 'adaptive', inspectFps: 4, inspectMaxFrames: 12, inspectMaxSheets: 1, inspectStaticSec: 2,
      inspectMotionFloor: 5, inspectMotionEquivSec: 0.75, inspectPeakAbs: 15, inspectPeakHalfWindowSec: 0.2,
      inspectFillFloor: 10, inspectBudget: 1200000, inspectMaxCanvasSide: 1300, maxInspectsPerJob: 0,
    };
    const snapshot = JSON.stringify(config);
    const manager = makeInspectManager();
    const kit = fakeKit({ stats: scoreSeries(0, 3, () => 1.5) });
    let job = makeInspectJob(dir);
    await runInspect(job, { from: 0, to: 3, question: '覆盖', fps: 8, maxFrames: 24, maxSheets: 3, maxInspects: 0 }, { config, manager, kit });
    assert.equal(JSON.stringify(config), snapshot);
    job = makeInspectJob(dir);
    await runInspect(job, { times: [1, 2, 3], question: '覆盖', maxSheets: 2 }, { config, manager, kit });
    assert.equal(JSON.stringify(config), snapshot);
    const fakeCalls = [];
    const uniformJob = makeInspectJob(dir);
    const uniform = await runInspect(uniformJob, { from: 0, to: 3, question: '临时回滚', mode: 'uniform', fps: 2, maxFrames: 5, maxSheets: 2 }, { config, manager, storyboard: makeInspectStoryboard(fakeCalls) });
    assert.equal(uniform.view.mode, 'uniform');
    assert.equal(uniform.view.fps, 2);
    assert.equal(fakeCalls.at(-1).maxFrames, 5);
    assert.equal(fakeCalls.at(-1).maxSheets, 2);
    assert.equal(JSON.stringify(config), snapshot);
    // config default uniform: no mode arg selects old storyboard path
    const calls2 = [];
    const deps = { config: { inspectMode: 'uniform' }, manager, storyboard: makeInspectStoryboard(calls2) };
    const ujob = makeInspectJob(dir);
    const r = await runInspect(ujob, { from: 0, to: 3, question: '配置回滚' }, deps);
    assert.equal(r.view.mode, 'uniform');
    assert.equal(calls2.length, 1);
    assert.equal(r.view.frames.length, 12);
    assert.equal(r.view.fps, 4);
    assert.equal(r.view.requestedMaxFrames, 12);
    for (const f of r.view.frames) {
      assert.deepEqual(Object.keys(f).sort(), ['cell', 'end', 'frameAt', 'height', 'sheet', 'start', 'width']);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});