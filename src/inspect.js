// Model-requested close inspection: extract larger/denser frames and return them.
// The plugin never calls a vision model; the calling model watches the returned sheets and answers.
// 0.6.0 / S3.3: adaptive default (activity scan -> pure planner -> precise renderer), uniform
// keeps the 0.5.0 storyboard path for rollback, times renders exact requested points.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { loadStoryboard, loadStoryboardKit, assertStoryboardKit } from './runtime.js';
import { sheetCellInfo } from './sheets.js';
import { DEFAULTS } from './config.js';
import { scanActivity } from './activity.js';
import { planAdaptive, ADAPTIVE_DEFAULTS, BASE_FPS } from './inspectPlan.js';
import { renderInspectPoints, INSPECT_MAX_SHEETS } from './inspectRender.js';

const round = (n, d = 3) => +Number(n).toFixed(d);

// dsh-video-storyboard clamps every sampling window to at least this long (and near the tail
// pulls winStart back to duration-0.2). Requests shorter than this would silently return frames
// outside the requested range, so av_inspect rejects them explicitly instead.
export const MIN_INSPECT_WINDOW_SEC = 0.2;
export const INSPECT_MAX_FRAMES_CEILING = 48;
export const INSPECT_FPS_MIN = 0.25;
export const INSPECT_FPS_MAX = 8;
export const INSPECT_MODES = ['adaptive', 'uniform'];
export const INSPECT_MAX_SHEETS_CEILING = INSPECT_MAX_SHEETS;
export const TIMES_MAX_POINTS = 48;
export const TIMES_MIN_GAP_SEC = 0.05;

// Turn a requested density into evenly spaced storyboard boundaries. dsh-video-storyboard's
// integralSeconds is a motion integral, not a time step, so the sampling grid is supplied as
// precomputed cuts instead: each [from,to] slice is equal in time and contributes one frame.
// This is the uniform (rollback) planner; it keeps the 0.5.0 semantics with fps now capped at 8.
export function planInspectSampling({ from, to, fps, sourceFps, maxFrames = 12, minFrames = 4 } = {}) {
  const range = Number(to) - Number(from);
  const fpsRaw = Number(fps);
  const safeFps = Number.isFinite(fpsRaw) && fpsRaw > 0
    ? Math.min(INSPECT_FPS_MAX, Math.max(INSPECT_FPS_MIN, fpsRaw))
    : DEFAULTS.inspectFps;
  const cap = Math.max(minFrames, Math.min(INSPECT_MAX_FRAMES_CEILING, Math.floor(Number(maxFrames) || 12)));
  const desired = Math.max(minFrames, Math.ceil(range * safeFps - 1e-9));
  let targetFrames = Math.min(cap, desired);
  const source = Number(sourceFps);
  // Never plan more samples than the source has frames in this window (important for very short
  // ranges); storyboard additionally needs a minimum slice length and may return fewer.
  if (Number.isFinite(source) && source > 0) {
    targetFrames = Math.min(targetFrames, Math.max(1, Math.floor(range * source + 1e-6)));
  }
  targetFrames = Math.max(1, Math.floor(targetFrames));
  const cuts = [];
  for (let k = 1; k < targetFrames; k += 1) {
    const t = from + (range * k) / targetFrames;
    if (t > from && t < to) cuts.push({ t });
  }
  return { fps: safeFps, targetFrames, cuts };
}

/** Effective per-job inspect limit: 0 = unlimited; av_inspect.maxInspects temporarily overrides config. */
export function effectiveInspectLimit(args, config) {
  if (args?.maxInspects !== undefined && args?.maxInspects !== null && args?.maxInspects !== '') {
    const n = Number(args.maxInspects);
    if (!Number.isInteger(n) || n < 0) throw new Error('maxInspects 必须是 0（不限）或正整数。');
    return n;
  }
  const n = Number(config?.maxInspectsPerJob);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

const provided = (v) => v !== undefined && v !== null && v !== '';

/** Resolve fps (0.25–8) from arg/config; invalid/absent falls back to config or default 4. */
export function resolveInspectFps(args, config) {
  const raw = provided(args?.fps) ? Number(args.fps) : Number(config?.inspectFps);
  const base = Number.isFinite(raw) && raw > 0 ? raw : DEFAULTS.inspectFps;
  return Math.min(INSPECT_FPS_MAX, Math.max(INSPECT_FPS_MIN, base));
}

/**
 * Parse times: 1–48 finite absolute seconds, each 0 <= t < duration; sorted ascending and
 * de-duplicated keeping the earlier time of any pair closer than 0.05s.
 */
export function normalizeInspectTimes(rawTimes, duration) {
  if (!Array.isArray(rawTimes)) throw new Error('times 必须是数字数组（绝对秒，1–48 个点）。');
  if (rawTimes.length === 0) throw new Error('times 不能为空数组：至少提供 1 个精确时间点（秒）。');
  if (rawTimes.length > TIMES_MAX_POINTS) throw new Error(`times 最多 ${TIMES_MAX_POINTS} 个点，本次传入 ${rawTimes.length} 个；请合并/减少时间点后重试。`);
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0) throw new Error(`无法校验 times：任务视频时长无效（duration=${duration}）。`);
  const parsed = [];
  for (let i = 0; i < rawTimes.length; i += 1) {
    const v = rawTimes[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`times[${i}] 必须是有限数字（单位：秒），收到 ${JSON.stringify(v)}。`);
    if (!(v >= 0)) throw new Error(`times[${i}]=${v} 无效：时间点必须 >= 0（秒），且小于视频时长 ${dur}s。`);
    if (!(v < dur)) throw new Error(`times[${i}]=${v} 超出可用范围：要求 0 <= t < duration（${dur}s）；请不要取等于或超过时长的点。`);
    parsed.push(v);
  }
  parsed.sort((a, b) => a - b);
  const kept = [];
  let dropped = 0;
  for (const t of parsed) {
    if (kept.length && t - kept[kept.length - 1] < TIMES_MIN_GAP_SEC - 1e-9) { dropped += 1; continue; }
    kept.push(t);
  }
  return { times: kept, dropped, requestedCount: rawTimes.length };
}

function numParam(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Resolve adaptive planner parameters from live config (clamped to the schema ranges). */
export function resolveAdaptiveParams(config = {}) {
  return {
    staticEverySec: numParam(config.inspectStaticSec, DEFAULTS.inspectStaticSec, 1, 10),
    motionFloor: numParam(config.inspectMotionFloor, DEFAULTS.inspectMotionFloor, 0, 255),
    motionEquivSec: numParam(config.inspectMotionEquivSec, DEFAULTS.inspectMotionEquivSec, 0.1, 5),
    peakAbs: numParam(config.inspectPeakAbs, DEFAULTS.inspectPeakAbs, 1, 100),
    peakHalfWindowSec: numParam(config.inspectPeakHalfWindowSec, DEFAULTS.inspectPeakHalfWindowSec, 0.05, 2),
    fillFloor: numParam(config.inspectFillFloor, DEFAULTS.inspectFillFloor, 0, 255),
  };
}

function resolveMaxFrames({ args, config, mode }) {
  const minFrames = mode === 'uniform' ? 4 : 1;
  const raw = provided(args?.maxFrames) ? Number(args.maxFrames) : Number(config?.inspectMaxFrames);
  const base = Number.isFinite(raw) && raw > 0 ? raw : DEFAULTS.inspectMaxFrames;
  return Math.min(INSPECT_MAX_FRAMES_CEILING, Math.max(minFrames, Math.floor(base)));
}

function resolveMaxSheets({ args, config }) {
  if (provided(args?.maxSheets)) {
    const n = Number(args.maxSheets);
    if (!Number.isInteger(n) || n < 1 || n > INSPECT_MAX_SHEETS_CEILING) {
      throw new Error(`maxSheets 必须是 1–${INSPECT_MAX_SHEETS_CEILING} 的整数（单次精看最多几张拼图）；收到 ${JSON.stringify(args.maxSheets)}。未抽帧、未写入 deepView。`);
    }
    return n;
  }
  const c = Number(config?.inspectMaxSheets);
  return Number.isInteger(c) && c >= 1 && c <= INSPECT_MAX_SHEETS_CEILING ? c : DEFAULTS.inspectMaxSheets;
}

function resolveMode(args, config) {
  const arg = args?.mode;
  if (provided(arg)) {
    if (!INSPECT_MODES.includes(arg)) throw new Error(`mode 必须是 "adaptive"（默认，按画面变化自适应）或 "uniform"（旧的固定等间隔回滚档）；收到 ${JSON.stringify(arg)}。`);
    return arg;
  }
  const c = config?.inspectMode;
  return INSPECT_MODES.includes(c) ? c : DEFAULTS.inspectMode;
}

// Legacy-compatible frame entries: exactly {cell,sheet,start,end,frameAt,width,height}.
const legacyFrame = (f) => ({
  cell: f.cell, sheet: f.sheet, start: f.start, end: f.end, frameAt: f.frameAt, width: f.width, height: f.height,
});

export async function runInspect(job, args = {}, { config = {}, manager, storyboard, kit } = {}) {
  if (!job.timeline) throw new Error('该任务还没有粗看结果，暂不能精看；请先等 av_analyze/av_status 返回 coarse_ready。');
  const deepViews = Array.isArray(job.timeline.deepViews) ? job.timeline.deepViews : [];
  // 1) Per-job inspect count limit first (same as 0.5.0): a rejected Nth request has no side effects.
  const limit = effectiveInspectLimit(args, config);
  if (limit > 0 && deepViews.length >= limit) {
    throw new Error(`精看次数已达上限 ${limit}（maxInspectsPerJob）；本次未抽帧、未写入 deepView。如用户明确要求更多次精看，可在 av_inspect 中临时传 maxInspects（0 = 不限，或更大的正整数）后重试。`);
  }
  const duration = Number(job.timeline.video?.duration) || 0;
  const sourceFps = Number(job.video?.fps ?? job.timeline.video?.fps) || 0;
  const question = String(args.question ?? '').trim();
  const hasTimes = args.times !== undefined && args.times !== null;
  const hasRange = args.from !== undefined || args.to !== undefined;
  const modeArgProvided = provided(args.mode);
  let mode = resolveMode(args, config);

  // 2) Pure input validation BEFORE any scan / render / disk write.
  if (hasTimes) {
    if (hasRange || provided(args.fps)) {
      throw new Error('times 与 from/to/fps 不能同时传入：times 已给出精确时间点，请只传 times（和 question，可选 maxSheets），不要同时传 from/to/fps。未抽帧、未写入 deepView。');
    }
    if (modeArgProvided && mode === 'uniform') {
      throw new Error('times 精确取点固定为 mode:"times"，不能同时指定 mode:"uniform"；如想固定等间隔回看某段，请改用 from/to。未抽帧、未写入 deepView。');
    }
    if (!question) throw new Error('question 不能为空：精看必须带明确的问题或关注点。');
    mode = 'times';
  } else {
    if (args.from === undefined || args.to === undefined) {
      throw new Error('缺少精看范围：请传 from/to（或改用 times 给出精确时间点）。未抽帧、未写入 deepView。');
    }
    const from = Number(args.from);
    const to = Number(args.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('from/to 必须是数字（单位：秒）。');
    if (!(from >= 0) || !(to > from)) throw new Error('时间范围无效：要求 0 <= from < to。');
    if (to > duration + 0.05) throw new Error(`时间范围超出视频时长 ${duration}s：${from}-${to}s。`);
    const hi = Math.min(to, duration);
    if (!question) throw new Error('question 不能为空：精看必须带明确的问题或关注点。');
    if (hi - from < MIN_INSPECT_WINDOW_SEC - 1e-6) {
      const req = `${round(from)}-${round(hi)}s（${round(hi - from)}s）`;
      if (duration < MIN_INSPECT_WINDOW_SEC - 1e-6) {
        throw new Error(`精看时间窗口过短：请求 ${req}，但视频仅 ${round(duration)}s，不足底层抽帧最小窗口 ${MIN_INSPECT_WINDOW_SEC}s，无法保证返回帧落在请求区间内。`);
      }
      const suggestedFrom = Math.max(0, Math.min(from, duration - MIN_INSPECT_WINDOW_SEC));
      throw new Error(`精看时间窗口过短：请求 ${req}，底层抽帧最小窗口为 ${MIN_INSPECT_WINDOW_SEC}s，更短区间会返回区间外的帧，因此已拒绝。请将区间放宽到至少 ${MIN_INSPECT_WINDOW_SEC}s（例如 ${round(suggestedFrom)}-${round(suggestedFrom + MIN_INSPECT_WINDOW_SEC)}s），或改用该窗口内的帧。`);
    }
  }
  const maxSheets = resolveMaxSheets({ args, config });
  const fps = mode === 'times' ? null : resolveInspectFps(args, config);
  const maxFrames = mode === 'times' ? null : resolveMaxFrames({ args, config, mode });

  const started = performance.now();
  const viewId = `deep-${String(deepViews.length + 1).padStart(3, '0')}`;
  // 0.11.0: inspect mosaics sit directly in <job>/video/ as inspect-1.png, inspect-2.png...
  // numbered continuously across all deepViews of this job (view images list is 1-based per sheet).
  const priorInspectSheets = (deepViews || []).reduce((n, v) => n + (Array.isArray(v.images) ? v.images.length : (Number(v.sheetCount) || 0)), 0);
  const inspectImage = (sheetNo) => `video/inspect-${priorInspectSheets + sheetNo}.png`;
  const absDir = join(job.dir, 'video');
  const now = new Date().toISOString();

  // ------------------------------------------------------------------ times: exact points, no scan
  if (mode === 'times') {
    const rawTimes = args.times;
    const norm = normalizeInspectTimes(rawTimes, duration);
    const times = norm.times;
    const half = 0.5 / (sourceFps > 0 ? sourceFps : 30);
    const points = times.map((t) => ({
      t, start: Math.max(0, t - half), end: Math.min(duration, t + half),
    }));
    const k = kit || await loadStoryboardKit();
    assertStoryboardKit(k);
    const rendered = await renderInspectPoints({ job, points, maxSheets, config, kit: k });
    const sheets = rendered.sheets;
    const frames = rendered.frames.map(legacyFrame);
    const images = [];
    for (const sheet of sheets) {
      const rel = inspectImage(sheet.sheet);
      const layout = sheetCellInfo({
        cellW: sheet.cellW, cellH: sheet.cellH,
        cells: sheet.cells.map((c) => ({ i: c.cell, cell: { w: c.width, h: c.height } })),
      });
      images.push({
        imageIndex: images.length + 1, role: 'inspect-sheet', sheet: sheet.sheet, image: rel,
        width: sheet.width, height: sheet.height,
        cellW: layout.cellW, cellH: layout.cellH, cellUniform: layout.cellUniform, cells: layout.cells,
      });
    }
    const timesActual = frames.map((f, i) => ({
      requestedAt: round(times[i]), frameAt: f.frameAt, deltaSec: round(f.frameAt - times[i]),
      cell: f.cell, sheet: f.sheet,
    }));
    const rangeFrom = round(Math.min(...times));
    const rangeTo = round(Math.max(...times));
    const view = {
      id: viewId, createdAt: now, range: { from: rangeFrom, to: rangeTo },
      question, fps: null, requestedMaxFrames: null,
      ...(limit > 0 ? { inspectLimit: limit } : {}),
      mode: 'times',
      times: Array.isArray(rawTimes) ? rawTimes.slice() : [],
      frames,
      images,
      sampling: {
        mode: 'times', requestedCount: norm.requestedCount, normalizedCount: times.length,
        dedupedCount: norm.dropped, dedupeGapSec: TIMES_MIN_GAP_SEC, sorted: true,
        times, timesActual, maxSheets, sheetCount: sheets.length, cellCount: frames.length,
      },
      sheetCount: sheets.length, cellCount: frames.length,
      sourceFps: sourceFps || null,
      timings: { totalMs: Math.round(performance.now() - started), renderMs: rendered.timings.extractEncodeMs },
    };
    return await commitInspect({ job, manager, view, sheets, frames, images, deepViews, limit, started, absDir, now, logLine: `inspect ${viewId}: mode=times ${frames.length} frame(s) in ${sheets.length} sheet(s) (${view.timings.totalMs}ms); no model call` });
  }

  // ------------------------------------------------------------------ range validation shared by adaptive/uniform
  const rawFrom = Number(args.from);
  const rawTo = Number(args.to);
  const hi = Math.min(rawTo, duration);
  const from = rawFrom;

  // ------------------------------------------------------------------ uniform: 0.5.0 rollback path
  if (mode === 'uniform') {
    const sampling = planInspectSampling({
      from, to: hi, fps, sourceFps: job.timeline.video?.fps ?? job.video?.fps ?? null, maxFrames, minFrames: 4,
    });
    const targetFrames = sampling.targetFrames;
    await manager.log(job, `inspect request: mode=uniform ${from}-${hi}s fps=${fps} targetFrames=${targetFrames} maxFrames=${maxFrames} maxSheets=${maxSheets} question=${question.slice(0, 120)}`);
    const sb = storyboard || await loadStoryboard();
    let result;
    try {
      result = await sb.runStoryboard({
        input: job.input, from, to: hi, transcript: 'off', ocr: false, audioStrip: false,
        strategy: config?.inspectStrategy || 'full', budget: Number(config?.inspectBudget) || 1200000,
        maxCanvasSide: Number(config?.inspectMaxCanvasSide) || 1300,
        maxFrames: targetFrames, maxSheets, minFrames: Math.min(4, targetFrames),
        uniformTier: 'auto', precomputed: { cuts: sampling.cuts }, integral: false,
        burn: 'index', pick: 'mid',
      });
    } catch (e) { throw new Error(`精看抽帧失败：${e?.message ?? e}`); }
    const sheets = Array.isArray(result.sheets) ? result.sheets : [];
    if (sheets.length === 0) throw new Error(`精看未产出拼图：${result.error || result.reason || '无可用帧'}`);
    const images = [];
    const sheetLayouts = new Map();
    for (const sheet of sheets) {
      const rel = inspectImage(sheet.sheet);
      const layout = sheetCellInfo(sheet);
      sheetLayouts.set(sheet.sheet, layout);
      images.push({
        imageIndex: images.length + 1, role: 'inspect-sheet', sheet: sheet.sheet, image: rel,
        width: sheet.width, height: sheet.height,
        cellW: layout.cellW, cellH: layout.cellH, cellUniform: layout.cellUniform, cells: layout.cells,
      });
    }
    const cells = [];
    for (const sheet of sheets) {
      const layout = sheetLayouts.get(sheet.sheet);
      for (const c of sheet.cells || []) cells.push({
        cell: c.i, sheet: sheet.sheet, start: round(c.t_start), end: round(c.t_end), frameAt: round(c.t_frame ?? c.t_start),
        width: Number(c.cell?.w) || layout?.cells.find((x) => x.cell === c.i)?.width || layout?.cellW || sheet.cellW,
        height: Number(c.cell?.h) || layout?.cells.find((x) => x.cell === c.i)?.height || layout?.cellH || sheet.cellH,
      });
    }
    cells.sort((a, b) => (a.sheet - b.sheet) || (a.cell - b.cell));
    const view = {
      id: viewId, createdAt: now, range: { from: round(from), to: round(hi) },
      question, fps, requestedMaxFrames: maxFrames,
      ...(limit > 0 ? { inspectLimit: limit } : {}),
      mode: 'uniform',
      frames: cells.map(legacyFrame),
      images,
      sampling: {
        mode: 'uniform', fps, maxFrames, maxSheets, targetFrames,
        cuts: sampling.cuts.length, minGap: round(1 / fps, 4),
      },
      sheetCount: sheets.length, cellCount: cells.length,
      timings: { totalMs: Math.round(performance.now() - started) },
    };
    return await commitInspect({ job, manager, view, sheets, frames: view.frames, images, deepViews, limit, started, absDir, now, logLine: `inspect ${viewId}: mode=uniform ${cells.length} frame(s) in ${sheets.length} sheet(s) (${view.timings.totalMs}ms); no model call` });
  }

  // ------------------------------------------------------------------ adaptive (default)
  const k = kit || await loadStoryboardKit();
  assertStoryboardKit(k);
  const params = resolveAdaptiveParams(config);
  const activity = await scanActivity({
    input: job.input, from, to: hi, sourceFps,
    storyboard: k.storyboard, ffmpegPath: config?.ffmpegPath || undefined,
  });
  const plan = planAdaptive({
    scores: activity.scores, from, to: hi, fpsCeiling: fps, maxFrames, sourceFps, ...params,
  });
  const points = plan.points.map((p) => ({
    ...p,
    start: Math.max(from, p.t - plan.minGap / 2),
    end: Math.min(hi, p.t + plan.minGap / 2),
  }));
  const rendered = await renderInspectPoints({ job, points, maxSheets, config, kit: k });
  const sheets = rendered.sheets;
  const frames = rendered.frames.map(legacyFrame);
  const images = [];
  for (const sheet of sheets) {
    const rel = inspectImage(sheet.sheet);
    const layout = sheetCellInfo({
      cellW: sheet.cellW, cellH: sheet.cellH,
      cells: sheet.cells.map((c) => ({ i: c.cell, cell: { w: c.width, h: c.height } })),
    });
    images.push({
      imageIndex: images.length + 1, role: 'inspect-sheet', sheet: sheet.sheet, image: rel,
      width: sheet.width, height: sheet.height,
      cellW: layout.cellW, cellH: layout.cellH, cellUniform: layout.cellUniform, cells: layout.cells,
    });
  }
  const activitySummary = {
    p50: activity.summary.p50, p90: activity.summary.p90, p95: activity.summary.p95,
    max: activity.summary.max, frames: activity.summary.frames,
    scanFps: activity.scanFps, scanMs: activity.scanMs,
  };
  const view = {
    id: viewId, createdAt: now, range: { from: round(from), to: round(hi) },
    question, fps, requestedMaxFrames: maxFrames,
    ...(limit > 0 ? { inspectLimit: limit } : {}),
    mode: 'adaptive',
    frames, images,
    sampling: {
      mode: 'adaptive',
      fpsCeiling: fps, maxFrames, maxSheets, minGap: round(plan.minGap, 4),
      params: {
        staticEverySec: plan.params.staticEverySec, motionFloor: plan.params.motionFloor,
        motionEquivSec: plan.params.motionEquivSec, peakAbs: plan.params.peakAbs,
        peakHalfWindowSec: plan.params.peakHalfWindowSec, fillFloor: plan.params.fillFloor,
        baseFps: BASE_FPS, integralThreshold: round(plan.integralThreshold, 3),
      },
      sourceFps: sourceFps || null,
      counts: plan.counts,
      points: plan.points.map((p) => ({ t: round(p.t, 4), source: p.source, score: p.score })),
      sheetCount: sheets.length, cellCount: frames.length,
    },
    activity: activitySummary,
    sheetCount: sheets.length, cellCount: frames.length,
    timings: {
      totalMs: Math.round(performance.now() - started),
      scanMs: activity.scanMs, renderMs: rendered.timings.extractEncodeMs,
    },
  };
  return await commitInspect({ job, manager, view, sheets, frames, images, deepViews, limit, started, absDir, now, logLine: `inspect ${viewId}: mode=adaptive ${frames.length} frame(s) in ${sheets.length} sheet(s) [base ${plan.counts.base}/motion ${plan.counts.motion}/peak ${plan.counts.peak}/fill ${plan.counts.fill}] scan=${activity.scanMs}ms (${view.timings.totalMs}ms); no model call` });
}

/** Write sheets + timeline + job AFTER all validation/rendering succeeded. */
async function commitInspect({ job, manager, view, sheets, frames, images, deepViews, limit, started, absDir, now, logLine }) {
  await mkdir(absDir, { recursive: true });
  for (const sheet of sheets) {
    await writeFile(join(job.dir, view.images[sheet.sheet - 1].image), sheet.png);
  }
  view.timings.totalMs = Math.round(performance.now() - started);
  view.createdAt = view.createdAt || now;
  deepViews.push(view);
  job.timeline.deepViews = deepViews;
  job.timeline.updatedAt = now;
  job.timeline.status = 'deep_ready';
  await manager.writeTimeline(job, job.timeline);
  job.status = 'deep_ready';
  job.stage = 'done';
  job.updatedAt = now;
  await manager.persist(job);
  await manager.log(job, logLine);
  return { view, sheetBuffers: sheets.map((s) => s.png), inspectLimit: limit };
}
