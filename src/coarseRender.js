// S3.4 coarse renderer: avu's own fixed 3x5 uniform grid (15 cells/sheet).
// avu decides the points; dsh-video-storyboard 0.9.0 only gives low-level helpers
// (extractFramesBatched / composePacked / encodePngBuffer / fitCanvas). We never call
// runStoryboard's layout (fillGaps rewrites sample times). Burned numbers are frameNo
// (platform cover=0 if present; sampled frames=1..N continuous across sheets), NOT the sheet cell index.
import { performance } from 'node:perf_hooks';
import { assertStoryboardKit } from './runtime.js';
import { COARSE_GRID } from './sampling.js';

const round = (n, d = 3) => +Number(n).toFixed(d);

/**
 * @param {object} o
 * @param {object} o.job  needs input, video {duration,width,height,fps}
 * @param {Array<{t:number,start:number,end:number,source:string}>} o.points ordered coarse points
 * @param {number} [o.maxSheets=4]
 * @param {{budget?:number,maxCanvasSide?:number,ffmpegPath?:string}} [o.config]
 * @param {object} o.kit { storyboard, frames, sheet, version, missing } from loadStoryboardKit()
 */
export async function renderCoarsePoints({ job, points, maxSheets = 4, config = {}, kit, grid = COARSE_GRID } = {}) {
  assertStoryboardKit(kit);
  const list = Array.isArray(points) ? points : [];
  if (list.length === 0) throw new Error('粗看精确渲染失败：没有可渲染的采样点。');
  const cols = grid.cols;
  const rows = grid.rows;
  const perSheet = grid.cellsPerSheet;
  const capacity = Math.max(1, Math.floor(Number(maxSheets) || 1)) * perSheet;
  if (list.length > capacity) throw new Error(`粗看精确渲染失败：${list.length} 个采样点超过 ${maxSheets} 张 × ${perSheet} 格 = ${capacity} 格的容量。`);
  const input = job?.input;
  if (!input) throw new Error('粗看精确渲染失败：任务缺少 input（本地视频路径）。');
  const meta = job.video || {};
  const sourceFps = Number(meta.fps);
  if (!Number.isFinite(sourceFps) || sourceFps <= 0) throw new Error(`粗看精确渲染失败：无法得到有效的源帧率（fps=${meta.fps}）。`);
  const duration = Number(meta.duration) || 0;
  const width = Number(meta.width) || 0;
  const height = Number(meta.height) || 0;
  const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  const budget = Number(config?.budget) || 2400000;
  const maxSide = Number(config?.maxCanvasSide) || 1900;
  const ffmpegPath = config?.ffmpegPath || undefined;
  const ffOpt = ffmpegPath ? { ffmpegPath } : {};
  const seam = Number(kit.sheet.SEAM ?? 1);
  const { fitCanvas } = kit.storyboard;

  // One skeleton for every sheet: same 3x5 grid, same cell size. A short last sheet keeps
  // the empty slots (grey dash padding), never enlarges the remaining row.
  const canvas = fitCanvas(aspect * (cols / rows), { maxSide, budget });
  const cw = Math.max(2, Math.floor((canvas.width - (cols - 1) * seam) / cols));
  const ch = Math.max(2, Math.floor((canvas.height - (rows - 1) * seam) / rows));
  const sheetW = canvas.width;
  const sheetH = canvas.height;
  const sheetCount = Math.ceil(list.length / perSheet);

  const lastFrameIndex = duration > 0 ? Math.max(0, Math.ceil(duration * sourceFps - 1e-6) - 1) : null;
  const clampAt = (t) => {
    let at = Math.max(0, Number(t));
    if (lastFrameIndex !== null) at = Math.min(at, lastFrameIndex / sourceFps);
    return at;
  };
  const started = performance.now();
  const plans = [];
  for (let si = 0; si < sheetCount; si += 1) {
    const slice = list.slice(si * perSheet, (si + 1) * perSheet);
    const rects = [];
    const jobs = [];
    const keys = [];
    for (let slot = 0; slot < perSheet; slot += 1) {
      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const rect = { px: col * (cw + seam), py: row * (ch + seam), pw: cw + seam, ph: ch + seam };
      if (slot < slice.length) {
        const frameNo = 1 + si * perSheet + slot;
        const at = clampAt(slice[slot].t);
        rect.index = frameNo;
        rect.via = 'frame';
        const key = `s${si + 1}:c${slot + 1}`;
        jobs.push({ at, cellW: cw, cellH: ch, key });
        keys.push(key);
      } else keys.push(null);
      rects.push(rect);
    }
    plans.push({ sheet: si + 1, slice, rects, jobs, keys });
  }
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
    throw new Error(`粗看精确取帧失败（内置视觉层 frames helper）：${String(e?.message ?? e).slice(0, 300)}`);
  }
  for (const j of allJobs) {
    if (!got || !got.has(j.key)) throw new Error(`粗看精确取帧不完整：缺少 ${j.key}（at=${j.at}s）；已拒绝返回缺格拼图。`);
  }

  const sheets = [];
  const frames = [];
  for (const p of plans) {
    const composeFrames = p.keys.map((key) => (key ? { buffer: got.get(key).buffer, w: cw, h: ch } : null));
    let composed;
    try {
      composed = kit.sheet.composePacked({
        frames: composeFrames, rects: p.rects, width: sheetW, height: sheetH, burn: 'index', seam,
      });
    } catch (e) {
      throw new Error(`粗看精确拼图失败（内置视觉层 composePacked）：${String(e?.message ?? e).slice(0, 300)}`);
    }
    let png;
    try {
      png = await kit.sheet.encodePngBuffer(composed.buffer, composed.width, composed.height, ffOpt);
    } catch (e) {
      throw new Error(`粗看拼图 PNG 编码失败（ffmpeg）：${String(e?.message ?? e).slice(0, 300)}`);
    }
    const cells = [];
    for (let slot = 0; slot < p.slice.length; slot += 1) {
      const pt = p.slice[slot];
      const frameNo = 1 + (p.sheet - 1) * perSheet + slot;
      const at = clampAt(pt.t);
      const actual = round(Math.ceil(at * sourceFps - 1e-9) / sourceFps);
      const start = pt.start !== undefined ? round(pt.start) : round(Math.max(0, pt.t - 0.5 / sourceFps));
      const end = pt.end !== undefined ? round(pt.end) : round(Math.min(duration, pt.t + 0.5 / sourceFps));
      const cell = slot + 1;
      cells.push({ cell, sheet: p.sheet, frameNo, start, end, frameAt: actual, width: cw, height: ch, source: pt.source });
      frames.push({ cell, sheet: p.sheet, frameNo, start, end, frameAt: actual, requestedAt: round(pt.t), source: pt.source, width: cw, height: ch });
    }
    sheets.push({
      sheet: p.sheet, width: composed.width, height: composed.height, cellW: cw, cellH: ch,
      cols, rows, filled: p.slice.length, cells, png,
    });
  }
  if (sheets.length !== sheetCount || frames.length !== list.length) {
    throw new Error(`粗看精确渲染数量不符：期望 ${list.length} 帧 / ${sheetCount} 张，实际 ${frames.length} 帧 / ${sheets.length} 张。`);
  }
  return {
    sheets, frames, sheetCount, cellCount: frames.length,
    grid: { cols, rows, cellsPerSheet: perSheet, cellW: cw, cellH: ch, sheetW, sheetH },
    timings: { extractEncodeMs: Math.round(performance.now() - started) },
  };
}