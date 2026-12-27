// Precise inspection renderer for avu (S3.3.2 / 0.6.0).
// avu decides the exact sample times; dsh-video-storyboard 0.9.0 only supplies low-level
// helpers: extractFramesBatched / extractFrameWithFallback (frames) and composePacked /
// encodePngBuffer (sheet). runStoryboard / fillGaps is NOT used here, so planned times are
// never re-averaged or rewritten. Missing helpers or a wrong package version fail loudly.
import { performance } from 'node:perf_hooks';
import { assertStoryboardKit } from './runtime.js';

export const INSPECT_MAX_SHEETS = 3;
const round = (n, d = 3) => +Number(n).toFixed(d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Split time-ordered points as evenly as possible across min(maxSheets, points.length) sheets. */
export function splitPoints(points, maxSheets = 1) {
  const list = Array.isArray(points) ? points : [];
  if (list.length === 0) return [];
  const want = Math.max(1, Math.min(INSPECT_MAX_SHEETS, Math.floor(Number(maxSheets) || 1)));
  const sheetCount = Math.min(want, list.length);
  const base = Math.floor(list.length / sheetCount);
  const extra = list.length % sheetCount;
  const groups = [];
  let idx = 0;
  for (let s = 0; s < sheetCount; s += 1) {
    const take = base + (s < extra ? 1 : 0);
    groups.push(list.slice(idx, idx + take));
    idx += take;
  }
  return groups;
}

/**
 * Equal-size grid for n cells on a canvas of the video's aspect: prefer square-ish rows/cols
 * (so each cell keeps the video's aspect and is not cropped) and few empty padded slots.
 */
export function chooseSheetGrid(n, aspect = 16 / 9) {
  const count = Math.max(1, Math.floor(Number(n) || 1));
  const a = clamp(Number(aspect) || 16 / 9, 0.2, 5);
  let best = null;
  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    const empty = cols * rows - count;
    const cellAspect = a * rows / cols;
    const distortion = Math.abs(cellAspect / a - 1);
    const cost = distortion + (empty / count) * 2;
    if (!best || cost < best.cost - 1e-12) best = { cols, rows, cost, empty, cellAspect };
  }
  return { cols: best.cols, rows: best.rows, empty: best.empty, cellAspect: round(best.cellAspect, 3) };
}

/**
 * Render planned points to PNG sheets using the storyboard low-level helpers.
 * @param {object} o
 * @param {object} o.job job with input, video/timeline metadata
 * @param {Array<{t:number,start?:number,end?:number,source?:string,score?:number|null}>} o.points time-ordered sample points
 * @param {number} [o.maxSheets=1]
 * @param {object} [o.config]
 * @param {object} o.kit { storyboard, frames, sheet, version, missing } from loadStoryboardKit()
 * @returns {Promise<{sheets:Array, frames:Array, sheetCount:number, cellCount:number, timings:object}>}
 */
export async function renderInspectPoints({ job, points, maxSheets = 1, config = {}, kit } = {}) {
  // Version/helper gate: fail loudly, never fall back to the rewritten storyboard pipeline.
  assertStoryboardKit(kit);
  const list = Array.isArray(points) ? points : [];
  if (list.length === 0) throw new Error('精看精确渲染失败：没有可渲染的采样点。');
  const input = job?.input;
  if (!input) throw new Error('精看精确渲染失败：任务缺少 input（本地视频路径）。');
  const meta = job.video || job.timeline?.video || {};
  const sourceFps = Number(meta.fps ?? job.timeline?.video?.fps);
  if (!Number.isFinite(sourceFps) || sourceFps <= 0) throw new Error(`精看精确渲染失败：无法得到有效的源帧率（fps=${meta.fps}），不能保证 frameAt 对齐。`);
  const duration = Number(job.timeline?.video?.duration ?? meta.duration) || 0;
  const width = Number(meta.width) || 0;
  const height = Number(meta.height) || 0;
  const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  const budget = Number(config?.inspectBudget) || 1200000;
  const maxSide = Number(config?.inspectMaxCanvasSide) || 1300;
  const ffmpegPath = config?.ffmpegPath || undefined;
  const ffOpt = ffmpegPath ? { ffmpegPath } : {};
  const seam = Number(kit.sheet.SEAM ?? 1);
  const { fitCanvas } = kit.storyboard;
  const groups = splitPoints(list, maxSheets);

  // Never target past the last real source frame (a point within the final frame period is
  // clamped to that frame's start; error stays <= 1/sourceFps and is recorded in frameAt).
  const lastFrameIndex = duration > 0 ? Math.max(0, Math.ceil(duration * sourceFps - 1e-6) - 1) : null;
  const clampAt = (t) => {
    let at = Math.max(0, Number(t));
    if (lastFrameIndex !== null) at = Math.min(at, lastFrameIndex / sourceFps);
    return at;
  };

  const started = performance.now();
  const plans = groups.map((group, si) => {
    const grid = chooseSheetGrid(group.length, aspect);
    // The canvas aspect follows the chosen grid (cols/rows) so each equal cell keeps the
    // source video's aspect and shows the whole frame instead of a center-cropped portrait strip.
    const canvas = fitCanvas(aspect * (grid.cols / grid.rows), { maxSide, budget });
    const cw = Math.max(2, Math.floor((canvas.width - (grid.cols - 1) * seam) / grid.cols));
    const ch = Math.max(2, Math.floor((canvas.height - (grid.rows - 1) * seam) / grid.rows));
    const sheetW = grid.cols * (cw + seam) - seam;
    const sheetH = grid.rows * (ch + seam) - seam;
    const rects = [];
    const jobs = [];
    const framePlan = [];
    for (let i = 0; i < group.length; i += 1) {
      const col = i % grid.cols;
      const row = Math.floor(i / grid.cols);
      rects.push({ px: col * (cw + seam), py: row * (ch + seam), pw: cw + seam, ph: ch + seam, index: i + 1 });
      const key = `s${si + 1}:c${i + 1}`;
      jobs.push({ at: clampAt(group[i].t), cellW: cw, cellH: ch, key });
      framePlan.push({ key, cell: i + 1, sheet: si + 1, point: group[i], cw, ch, requestedAt: clampAt(group[i].t) });
    }
    return { sheet: si + 1, grid, cw, ch, sheetW, sheetH, rects, jobs, framePlan };
  });

  const allJobs = plans.flatMap((p) => p.jobs);
  let got;
  try {
    got = await kit.frames.extractFramesBatched({
      input, jobs: allJobs, fps: sourceFps, ...ffOpt,
      srcW: width, srcH: height,
      fallback: (j) => kit.frames.extractFrameWithFallback({
        input, at: j.at, dur: 0, cellW: j.cellW, cellH: j.cellH, pick: 'mid', ...ffOpt,
      }),
    });
  } catch (e) {
    throw new Error(`精看精确取帧失败（内置视觉层 frames helper）：${String(e?.message ?? e).slice(0, 300)}`);
  }
  for (const j of allJobs) {
    if (!got || !got.has(j.key)) throw new Error(`精看精确取帧不完整：缺少 ${j.key}（at=${j.at}s）；已拒绝返回缺格拼图。`);
  }

  const sheets = [];
  const frames = [];
  for (const p of plans) {
    const composeFrames = p.framePlan.map((fp) => {
      const shot = got.get(fp.key);
      return { buffer: shot.buffer, w: fp.cw, h: fp.ch };
    });
    let composed;
    try {
      composed = kit.sheet.composePacked({
        frames: composeFrames, rects: p.rects, width: p.sheetW, height: p.sheetH, burn: 'index', seam,
      });
    } catch (e) {
      throw new Error(`精看精确拼图失败（内置视觉层 composePacked）：${String(e?.message ?? e).slice(0, 300)}`);
    }
    let png;
    try {
      png = await kit.sheet.encodePngBuffer(composed.buffer, composed.width, composed.height, ffOpt);
    } catch (e) {
      throw new Error(`精看拼图 PNG 编码失败（ffmpeg）：${String(e?.message ?? e).slice(0, 300)}`);
    }
    const cells = [];
    for (const fp of p.framePlan) {
      const shot = got.get(fp.key);
      // Compute the source-frame-aligned time from the planned seek: the helper's sparse
      // single-frame fallback reports the seek position (e.g. 0.750s) while ffmpeg -ss takes
      // the first frame >= T (0.767s @30fps). Both paths use ceil(T*fps)/fps semantics.
      const at = fp.requestedAt;
      const actual = round(Math.ceil(at * sourceFps - 1e-9) / sourceFps);
      const pt = fp.point;
      const start = pt.start !== undefined ? round(pt.start) : round(Math.max(0, pt.t - 0.5 / sourceFps));
      const end = pt.end !== undefined ? round(pt.end) : round(pt.t + 0.5 / sourceFps);
      cells.push({ cell: fp.cell, sheet: p.sheet, start, end, frameAt: actual, width: fp.cw, height: fp.ch });
      frames.push({
        cell: fp.cell, sheet: p.sheet, start, end, frameAt: actual,
        width: fp.cw, height: fp.ch,
        ...(pt.source ? { source: pt.source, requestedAt: round(pt.t) } : { requestedAt: round(pt.t) }),
      });
    }
    sheets.push({
      sheet: p.sheet, width: composed.width, height: composed.height, cellW: p.cw, cellH: p.ch,
      cols: p.grid.cols, rows: p.grid.rows, png, cells,
    });
  }
  if (sheets.length !== groups.length || frames.length !== list.length) {
    throw new Error(`精看精确渲染数量不符：期望 ${list.length} 帧 / ${groups.length} 张，实际 ${frames.length} 帧 / ${sheets.length} 张。`);
  }
  return {
    sheets, frames, sheetCount: sheets.length, cellCount: frames.length,
    timings: { extractEncodeMs: Math.round(performance.now() - started) },
  };
}
