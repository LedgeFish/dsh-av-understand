// S3.4 coarse renderer: avu's own fixed 3x5 uniform grid (15 cells/sheet).
// avu decides the points; dsh-video-storyboard 0.9.0 only gives low-level helpers
// (extractFramesBatched / composePacked / encodePngBuffer / fitCanvas). We never call
// runStoryboard's layout (fillGaps rewrites sample times). Burned numbers are frameNo
// (platform cover=0 if present; sampled frames=1..N continuous across sheets), NOT the sheet cell index.
// 0.17.0: an optional normalized platform cover is embedded in sheet-1 cell 1 (frameNo 0). The cover
// is NOT a video frame: frames[]/cellCount still contain only the N sampled video frames, while
// sheets[0].cells/filled include the cover cell. Without a cover the placement is byte-for-byte the old path.
import { performance } from 'node:perf_hooks';
import { assertStoryboardKit } from './runtime.js';
import { COARSE_GRID } from './sampling.js';

const round = (n, d = 3) => +Number(n).toFixed(d);

/** Shared canvas/cell geometry for coarse rendering and pre-sampling cover normalization. */
export function coarseRenderGeometry({ job, config = {}, kit, grid = COARSE_GRID } = {}) {
  const cols = grid.cols;
  const rows = grid.rows;
  const perSheet = grid.cellsPerSheet;
  const meta = job?.video || {};
  const width = Number(meta.width) || 0;
  const height = Number(meta.height) || 0;
  const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  const budget = Number(config?.budget) || 2400000;
  const maxSide = Number(config?.maxCanvasSide) || 1900;
  const seam = Number(kit?.sheet?.SEAM ?? 1);
  const { fitCanvas } = kit?.storyboard || {};
  if (typeof fitCanvas !== 'function') throw new Error('粗看几何失败：内置视觉层缺少 fitCanvas。');
  // One skeleton for every sheet: same 3x5 grid, same cell size. A short last sheet keeps
  // the empty slots (grey dash padding), never enlarges the remaining row.
  const canvas = fitCanvas(aspect * (cols / rows), { maxSide, budget });
  const cellW = Math.max(2, Math.floor((canvas.width - (cols - 1) * seam) / cols));
  const cellH = Math.max(2, Math.floor((canvas.height - (rows - 1) * seam) / rows));
  return { cols, rows, perSheet, seam, budget, maxSide, width, height, aspect, canvas, cellW, cellH, sheetW: canvas.width, sheetH: canvas.height, grid };
}

/**
 * @param {object} o
 * @param {object} o.job  needs input, video {duration,width,height,fps}
 * @param {Array<{t:number,start:number,end:number,source:string}>} o.points ordered coarse points
 * @param {number} [o.maxSheets=4]
 * @param {{budget?:number,maxCanvasSide?:number,ffmpegPath?:string}} [o.config]
 * @param {object} o.kit { storyboard, frames, sheet, version, missing } from loadStoryboardKit()
 * @param {{buffer:Buffer,w?:number,h?:number}|null} [o.cover] normalized cover cell (raw RGB, cellW*cellH*3)
 */
export async function renderCoarsePoints({ job, points, maxSheets = 4, config = {}, kit, grid = COARSE_GRID, cover = null } = {}) {
  assertStoryboardKit(kit);
  const list = Array.isArray(points) ? points : [];
  if (list.length === 0) throw new Error('粗看精确渲染失败：没有可渲染的采样点。');
  const cols = grid.cols;
  const rows = grid.rows;
  const perSheet = grid.cellsPerSheet;
  const coverFlag = Boolean(cover && cover.buffer && cover.buffer.length);
  const capacity = Math.max(1, Math.floor(Number(maxSheets) || 1)) * perSheet - (coverFlag ? 1 : 0);
  if (list.length > capacity) {
    throw new Error(`粗看精确渲染失败：${list.length} 个采样点超过 ${maxSheets} 张 × ${perSheet} 格${coverFlag ? '（预留 1 格平台封面）' : ''} = ${capacity} 格视频采样容量。`);
  }
  const input = job?.input;
  if (!input) throw new Error('粗看精确渲染失败：任务缺少 input（本地视频路径）。');
  const meta = job.video || {};
  const sourceFps = Number(meta.fps);
  if (!Number.isFinite(sourceFps) || sourceFps <= 0) throw new Error(`粗看精确渲染失败：无法得到有效的源帧率（fps=${meta.fps}）。`);
  const duration = Number(meta.duration) || 0;
  const ffmpegPath = config?.ffmpegPath || undefined;
  const ffOpt = ffmpegPath ? { ffmpegPath } : {};
  const geom = coarseRenderGeometry({ job, config, kit, grid });
  const { cellW: cw, cellH: ch, seam, sheetW, sheetH } = geom;
  if (coverFlag && cover.buffer.length < cw * ch * 3) {
    throw new Error(`粗看精确渲染失败：平台封面缓冲不足（${cover.buffer.length} < ${cw * ch * 3}）；拒绝生成缺格/错位拼图。`);
  }
  const sheetCount = Math.ceil((list.length + (coverFlag ? 1 : 0)) / perSheet);

  const lastFrameIndex = duration > 0 ? Math.max(0, Math.ceil(duration * sourceFps - 1e-6) - 1) : null;
  const clampAt = (t) => {
    let at = Math.max(0, Number(t));
    if (lastFrameIndex !== null) at = Math.min(at, lastFrameIndex / sourceFps);
    return at;
  };
  const started = performance.now();
  const plans = [];
  let cursor = 0;
  for (let si = 0; si < sheetCount; si += 1) {
    const slotStart = si === 0 && coverFlag ? 1 : 0;
    const take = perSheet - slotStart;
    const firstIndex = cursor;
    const slice = list.slice(firstIndex, firstIndex + take);
    cursor += slice.length;
    const rects = [];
    const jobs = [];
    const keys = [];
    for (let slot = 0; slot < perSheet; slot += 1) {
      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const rect = { px: col * (cw + seam), py: row * (ch + seam), pw: cw + seam, ph: ch + seam };
      if (si === 0 && coverFlag && slot === 0) {
        rect.index = 0;
        rect.via = 'cover';
        keys.push(null);
      } else if (slot >= slotStart && slot < slotStart + slice.length) {
        const local = slot - slotStart;
        const frameNo = 1 + firstIndex + local;
        const at = clampAt(slice[local].t);
        rect.index = frameNo;
        rect.via = 'frame';
        const key = `s${si + 1}:c${slot + 1}`;
        jobs.push({ at, cellW: cw, cellH: ch, key });
        keys.push(key);
      } else keys.push(null);
      rects.push(rect);
    }
    plans.push({ sheet: si + 1, slice, rects, jobs, keys, slotStart, firstIndex });
  }
  if (cursor !== list.length) throw new Error(`粗看精确渲染失败：采样点排布没有消费完（${cursor}/${list.length}）。`);
  const allJobs = plans.flatMap((p) => p.jobs);
  let got = new Map();
  if (allJobs.length) {
    try {
      got = await kit.frames.extractFramesBatched({
        input, jobs: allJobs, fps: sourceFps, ...ffOpt,
        srcW: geom.width, srcH: geom.height,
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
  }

  const sheets = [];
  const frames = [];
  for (const p of plans) {
    const hasCoverHere = p.sheet === 1 && coverFlag;
    const composeFrames = p.keys.map((key, slot) => {
      if (hasCoverHere && slot === 0) return { buffer: cover.buffer, w: cw, h: ch };
      return key ? { buffer: got.get(key).buffer, w: cw, h: ch } : null;
    });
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
    if (hasCoverHere) cells.push({ cell: 1, sheet: 1, frameNo: 0, source: 'cover', width: cw, height: ch });
    for (let k = 0; k < p.slice.length; k += 1) {
      const pt = p.slice[k];
      const slot = p.slotStart + k;
      const frameNo = 1 + p.firstIndex + k;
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
      cols, rows, filled: p.slice.length + (hasCoverHere ? 1 : 0), cells, png,
    });
  }
  if (sheets.length !== sheetCount || frames.length !== list.length) {
    throw new Error(`粗看精确渲染数量不符：期望 ${list.length} 帧 / ${sheetCount} 张，实际 ${frames.length} 帧 / ${sheets.length} 张。`);
  }
  return {
    sheets, frames, sheetCount, cellCount: frames.length, coverEmbedded: coverFlag,
    grid: { cols, rows, cellsPerSheet: perSheet, cellW: cw, cellH: ch, sheetW, sheetH },
    timings: { extractEncodeMs: Math.round(performance.now() - started) },
  };
}
