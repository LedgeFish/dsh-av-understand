// Adaptive inspection sampling planner for dsh-av-understand (avu), 0.6.0 / S3.3.
// Pure function over dsh-video-storyboard scanShots frames: [{ t, score }] (normalized 0-255).
// Four steps: static base grid -> motion integral -> mandatory peaks -> high-change fill.
// Every chosen point records its source: base / motion / peak / fill.
//
// Defaults below are the calibrated S3.3.1 constants (see docs/S3.3-开发记录.md for the data table).
export const BASE_FPS = 30;
export const REF_SCORE = 4;
export const ADAPTIVE_DEFAULTS = Object.freeze({
  staticEverySec: 2.0,
  motionFloor: 5,
  motionEquivSec: 0.75,
  peakAbs: 15,
  peakHalfWindowSec: 0.2,
  fillFloor: 10,
});
const PRIORITY = { fill: 0, base: 1, motion: 2, peak: 3 };
const EPS = 1e-9;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const pickNumber = (v, fallback, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** Nearest incoming score to time t (used only to annotate base points). */
function scoreNear(stats, t) {
  let best = null;
  for (const s of stats) {
    const d = Math.abs(s.t - t);
    if (best === null || d < best.d) best = { d, score: s.score };
  }
  return best ? +Number(best.score).toFixed(2) : null;
}

function minPairDistance(p, points) {
  let m = Infinity;
  for (const q of points) {
    if (q === p) continue;
    const d = Math.abs(q.t - p.t);
    if (d < m) m = d;
  }
  return m;
}

// Deterministic trim order when candidates exceed maxFrames: fill -> base (prefer dropping the
// base point squeezed into a high-change cluster) -> motion (lowest score) -> peak (lowest score).
function pickVictim(sel) {
  const byScoreThenLater = (a, b) => (a.score - b.score) || (b.t - a.t);
  const fills = sel.filter((p) => p.source === 'fill');
  if (fills.length) return [...fills].sort(byScoreThenLater)[0];
  const bases = sel.filter((p) => p.source === 'base');
  if (bases.length) {
    return [...bases].sort((a, b) => {
      const da = minPairDistance(a, sel);
      const db = minPairDistance(b, sel);
      if (Math.abs(da - db) > 1e-12) return da - db;
      const sa = a.score ?? 0;
      const sb = b.score ?? 0;
      if (sa !== sb) return sa - sb;
      return b.t - a.t;
    })[0];
  }
  const motions = sel.filter((p) => p.source === 'motion');
  if (motions.length) return [...motions].sort(byScoreThenLater)[0];
  const peaks = sel.filter((p) => p.source === 'peak');
  return [...peaks].sort(byScoreThenLater)[0];
}

/**
 * Plan inspect sample times for a window.
 * @param {object} o
 * @param {Array<{t:number,score:number}>} o.scores  scanShots normalized per-frame activity
 * @param {number} o.from  window start (s, inclusive)
 * @param {number} o.to    window end (s, inclusive)
 * @param {number} [o.fpsCeiling=4]  fastest sampling density: min gap = 1/fpsCeiling
 * @param {number} [o.maxFrames=12]  total frame cap (1..48)
 * @param {number|null} [o.sourceFps=null]  when below fpsCeiling, never plan two points in one source frame
 * @returns {{points:Array<{t:number,score:number|null,source:'base'|'motion'|'peak'|'fill'}>, counts:object, params:object, minGap:number, integralThreshold:number, nBase:number}}
 */
export function planAdaptive({
  scores, from, to, fpsCeiling = 4, maxFrames = 12, sourceFps = null,
  staticEverySec = ADAPTIVE_DEFAULTS.staticEverySec,
  motionFloor = ADAPTIVE_DEFAULTS.motionFloor,
  motionEquivSec = ADAPTIVE_DEFAULTS.motionEquivSec,
  peakAbs = ADAPTIVE_DEFAULTS.peakAbs,
  peakHalfWindowSec = ADAPTIVE_DEFAULTS.peakHalfWindowSec,
  fillFloor = ADAPTIVE_DEFAULTS.fillFloor,
} = {}) {
  const f = Number(from);
  const hi = Number(to);
  if (!finite(f) || !finite(hi) || !(hi > f)) throw new Error('planAdaptive: 需要有效的 from < to。');
  const fpsC = pickNumber(fpsCeiling, 4, 0.25, 8);
  const cap = Math.max(1, Math.min(48, Math.floor(Number(maxFrames) || 12)));
  const params = {
    staticEverySec: pickNumber(staticEverySec, ADAPTIVE_DEFAULTS.staticEverySec, 0.1, 60),
    motionFloor: pickNumber(motionFloor, ADAPTIVE_DEFAULTS.motionFloor, 0, 255),
    motionEquivSec: pickNumber(motionEquivSec, ADAPTIVE_DEFAULTS.motionEquivSec, 0.01, 60),
    peakAbs: pickNumber(peakAbs, ADAPTIVE_DEFAULTS.peakAbs, 0, 255),
    peakHalfWindowSec: pickNumber(peakHalfWindowSec, ADAPTIVE_DEFAULTS.peakHalfWindowSec, 0.01, 5),
    fillFloor: pickNumber(fillFloor, ADAPTIVE_DEFAULTS.fillFloor, 0, 255),
    fpsCeiling: fpsC,
    maxFrames: cap,
  };
  let minGap = 1 / fpsC;
  const srcFps = Number(sourceFps);
  if (Number.isFinite(srcFps) && srcFps > 0) minGap = Math.max(minGap, 1 / srcFps);
  const stats = (Array.isArray(scores) ? scores : [])
    .filter((s) => s && finite(Number(s.t)) && finite(Number(s.score)))
    .map((s) => ({ t: Number(s.t), score: Number(s.score) }))
    .filter((s) => s.t >= f - EPS && s.t <= hi + EPS)
    .sort((a, b) => a.t - b.t || 0);
  if (stats.length === 0) throw new Error('planAdaptive: 窗口内没有可用的活动分数（请检查 scanShots 是否返回 stats）。');
  const range = hi - f;

  // 1) Static base grid: evenly spaced midpoints, n = ceil(range / staticEverySec), but never
  // denser than the fastest allowed sampling gap.
  let nBase = Math.max(1, Math.ceil(range / params.staticEverySec - EPS));
  nBase = Math.min(nBase, Math.max(1, Math.floor((range + EPS) / minGap)));
  const base = [];
  for (let k = 0; k < nBase; k += 1) {
    const t = f + (range * (k + 0.5)) / nBase;
    base.push({ t, score: scoreNear(stats, t), source: 'base' });
  }

  // 2) Motion integral: acc += max(0, score - motionFloor); take the frame once acc reaches
  // T = REF_SCORE * BASE_FPS * motionEquivSec, provided it is at least minGap after the last motion point.
  const integralThreshold = REF_SCORE * BASE_FPS * params.motionEquivSec;
  const motion = [];
  let acc = 0;
  let lastMotionT = -Infinity;
  for (const s of stats) {
    acc += Math.max(0, s.score - params.motionFloor);
    if (acc >= integralThreshold - 1e-9 && s.score > params.motionFloor && s.t - lastMotionT >= minGap - EPS) {
      motion.push({ t: s.t, score: +s.score.toFixed(2), source: 'motion' });
      lastMotionT = s.t;
      acc = 0;
    }
  }

  // 3) Mandatory peaks: local maxima in +/- peakHalfWindowSec with score >= peakAbs; pick by
  // descending score, spacing accepted peaks by at least minGap.
  const peakCandidates = [];
  for (let i = 0; i < stats.length; i += 1) {
    const s = stats[i];
    if (s.score < params.peakAbs) continue;
    let isLocalMax = true;
    // Earlier equal score within the window wins (a flat plateau yields one peak, its first frame).
    for (let j = i - 1; j >= 0 && s.t - stats[j].t <= params.peakHalfWindowSec + EPS; j -= 1) {
      if (stats[j].score >= s.score) { isLocalMax = false; break; }
    }
    if (isLocalMax) {
      for (let j = i + 1; j < stats.length && stats[j].t - s.t <= params.peakHalfWindowSec + EPS; j += 1) {
        if (stats[j].score > s.score) { isLocalMax = false; break; }
      }
    }
    if (isLocalMax) peakCandidates.push({ t: s.t, score: +s.score.toFixed(2), source: 'peak' });
  }
  peakCandidates.sort((a, b) => (b.score - a.score) || (a.t - b.t));
  const peaks = [];
  for (const c of peakCandidates) {
    if (peaks.every((p) => Math.abs(p.t - c.t) >= minGap - EPS)) peaks.push(c);
  }

  // Merge & dedupe: higher-priority points (peak > motion > base) win a minGap collision.
  const merged = [...base, ...motion, ...peaks].sort((a, b) => (PRIORITY[b.source] - PRIORITY[a.source]) || (a.t - b.t));
  const selected = [];
  for (const c of merged) {
    if (selected.every((p) => Math.abs(p.t - c.t) >= minGap - EPS)) selected.push(c);
  }

  // 4) High-change fill: remaining slots go to the highest-scoring unused frames >= fillFloor,
  // spaced by minGap. A static window (all scores below fillFloor) gets no fill points.
  if (selected.length < cap) {
    const taken = new Set(selected.map((p) => p.t.toFixed(6)));
    const candidates = stats
      .filter((s) => s.score >= params.fillFloor && !taken.has(s.t.toFixed(6)))
      .sort((a, b) => (b.score - a.score) || (a.t - b.t));
    for (const s of candidates) {
      if (selected.length >= cap) break;
      if (selected.every((p) => Math.abs(p.t - s.t) >= minGap - EPS)) {
        selected.push({ t: s.t, score: +s.score.toFixed(2), source: 'fill' });
      }
    }
  }

  // Trim over-limit candidates: lowest-priority sources first; peaks/motion are preserved longest.
  while (selected.length > cap) {
    const victim = pickVictim(selected);
    selected.splice(selected.indexOf(victim), 1);
  }

  const points = selected.sort((a, b) => a.t - b.t);
  const counts = { base: 0, motion: 0, peak: 0, fill: 0 };
  for (const p of points) counts[p.source] += 1;
  return { points, counts, params, minGap, integralThreshold, nBase };
}

// Exported for unit tests / tooling.
export const _internals = { pickVictim, scoreNear };
