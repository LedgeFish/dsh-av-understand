// S3.4 coarse (av_analyze) sampling planner — pure, no I/O.
// Input: storyboard cut times + integral marks + scan scores. Output: ordered coarse points.
//
// Order of play (confirmed 2026-12-26):
//   1) anchor units: consecutive boundaries (0, cuts, marks, duration) -> one midpoint each.
//      If anchors alone exceed maxFrames, merge the shortest adjacent units (same as storyboard).
//   2) floor: every ORIGINAL anchor unit longer than floorSec is split in half once; its old
//      midpoint is replaced by the two half midpoints (net +1 frame). Longest units go first.
//   3) min: if still below minFrames, keep splitting the current longest unit until minFrames.
//   4) fill: with slots left below maxFrames, add high-score scan frames (score >= cut threshold)
//      as extra points separated by at least one source frame. Only after min is satisfied.
// floor / min / fill never reduce anchors; min and max are hard bounds (subject to physical
// limits: an extremely short clip cannot be split below one source frame).

export const COARSE_MIN_LEN_SEC = 0.08; // same minimum boundary spacing as storyboard framesFromBounds
const EPS = 1e-9;
const round3 = (n) => +Number(n).toFixed(3);
const finiteNum = (v) => Number.isFinite(Number(v));

export function buildAnchorUnits({ duration, cuts = [], marks = [] } = {}) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || !(dur > 0)) throw new Error('planCoarse: duration 必须是正数。');
  const all = [];
  for (const t of [...(Array.isArray(cuts) ? cuts : []), ...(Array.isArray(marks) ? marks : [])]) {
    const v = Number(t);
    if (Number.isFinite(v) && v > 0 && v < dur) all.push(round3(v));
  }
  all.sort((a, b) => a - b);
  const bounds = [0];
  for (const t of all) {
    if (t - bounds[bounds.length - 1] >= COARSE_MIN_LEN_SEC - EPS) bounds.push(t);
  }
  bounds.push(dur);
  const units = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const start = bounds[i];
    const end = bounds[i + 1];
    if (!(end > start)) continue;
    units.push({ start, end, t: (start + end) / 2, source: 'anchor' });
  }
  if (units.length === 0) units.push({ start: 0, end: dur, t: dur / 2, source: 'anchor' });
  return units;
}

function mergeSmallest(units) {
  if (units.length <= 1) return false;
  let k = 0;
  for (let i = 1; i < units.length; i += 1) {
    if (units[i].end - units[i].start < units[k].end - units[k].start) k = i;
  }
  const left = k > 0 ? units[k - 1] : null;
  const right = k < units.length - 1 ? units[k + 1] : null;
  const pickLeft = left && (!right || (left.end - left.start) <= (right.end - right.start));
  if (pickLeft) {
    const end = units[k].end;
    units.splice(k - 1, 2, { start: left.start, end, t: (left.start + end) / 2, source: 'anchor' });
  } else if (right) {
    const start = units[k].start;
    units.splice(k, 2, { start, end: right.end, t: (start + right.end) / 2, source: 'anchor' });
  } else return false;
  return true;
}

function splitUnit(units, unit, source) {
  const i = units.indexOf(unit);
  if (i < 0) return null;
  const mid = (unit.start + unit.end) / 2;
  const left = { start: unit.start, end: mid, t: (unit.start + mid) / 2, source };
  const right = { start: mid, end: unit.end, t: (mid + unit.end) / 2, source };
  units.splice(i, 1, left, right);
  return [left, right];
}

function longestIndex(units) {
  let k = 0;
  for (let i = 1; i < units.length; i += 1) {
    if (units[i].end - units[i].start > units[k].end - units[k].start) k = i;
  }
  return k;
}

/**
 * @param {object} o
 * @param {number} o.duration
 * @param {number[]} [o.cuts]  storyboard real cut times (seconds)
 * @param {number[]} [o.marks] integral marks (seconds)
 * @param {number} o.minFrames  hard floor from the duration tier
 * @param {number} o.maxFrames  hard ceiling = min(tier max, maxSheets * 15)
 * @param {number} [o.floorSec=5] 0 = off; otherwise 2..30
 * @param {Array<{t:number,score:number}>} [o.scores] optional scan stats for high-score fill
 * @param {number|null} [o.threshold] cut-detection threshold from the same scan (for fill)
 * @param {number} [o.sourceFps=30]
 */
export function planCoarse({
  duration, cuts = [], marks = [], minFrames, maxFrames, floorSec = 5,
  scores = null, threshold = null, sourceFps = 30,
} = {}) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || !(dur > 0)) throw new Error('planCoarse: duration 必须是正数。');
  const rawCap = Number(maxFrames);
  if (!Number.isFinite(rawCap) || rawCap < 1) throw new Error('planCoarse: maxFrames 必须是正整数。');
  const cap = Math.floor(rawCap);
  const target = Math.min(cap, Math.max(1, Math.floor(Number(minFrames) || 0)));
  const fps = Number(sourceFps) > 0 ? Number(sourceFps) : 30;
  const fs = Number(floorSec) > 0 ? Number(floorSec) : 0;

  // 1) anchors
  const units = buildAnchorUnits({ duration: dur, cuts, marks });
  const anchorCount = units.length;
  let anchorMerged = 0;
  while (units.length > cap) { if (!mergeSmallest(units)) break; anchorMerged += 1; }

  // 2) floor: computed from the pre-split anchor units; longest first; one split per unit.
  let addedFloor = 0;
  let skippedFloor = 0;
  let longSegments = 0;
  if (fs > 0) {
    const eligible = units
      .map((u) => ({ u, len: u.end - u.start }))
      .filter((x) => x.len > fs + EPS)
      .sort((a, b) => (b.len - a.len) || (a.u.start - b.u.start));
    longSegments = eligible.length;
    for (const { u } of eligible) {
      if (units.length >= cap) { skippedFloor += 1; continue; }
      splitUnit(units, u, 'floor');
      addedFloor += 1;
    }
  }

  // 3) min: split whatever is currently longest until the hard floor is reached.
  let addedMin = 0;
  const minSplitSec = 1 / fps;
  while (units.length < target) {
    const k = longestIndex(units);
    if (units[k].end - units[k].start <= minSplitSec + EPS) break;
    splitUnit(units, units[k], 'min');
    addedMin += 1;
  }

  // 4) optional high-score fill: only slots left above minFrames. Threshold is the scan's
  //    own cut threshold (mc scale), never the adaptive abs-scale thresholds.
  let addedFill = 0;
  const hasThreshold = threshold !== null && threshold !== undefined && threshold !== '';
  const th = hasThreshold ? Number(threshold) : NaN;
  if (units.length < cap && Array.isArray(scores) && Number.isFinite(th)) {
    const stats = scores
      .filter((s) => s && finiteNum(s.t) && finiteNum(s.score) && Number(s.score) >= th
        && Number(s.t) >= 0 && Number(s.t) <= dur)
      .map((s) => ({ t: Number(s.t), score: Number(s.score) }))
      .sort((a, b) => (b.score - a.score) || (a.t - b.t));
    const gap = 1 / fps;
    for (const c of stats) {
      if (units.length >= cap) break;
      if (units.every((u) => Math.abs(u.t - c.t) >= gap - EPS)) {
        units.push({ start: Math.max(0, c.t - gap / 2), end: Math.min(dur, c.t + gap / 2), t: c.t, source: 'fill', score: c.score });
        addedFill += 1;
      }
    }
  }

  const points = units
    .map((u) => ({
      t: round3(u.t), start: round3(u.start), end: round3(u.end), source: u.source,
      ...(u.score !== undefined ? { score: +Number(u.score).toFixed(2) } : {}),
    }))
    .sort((a, b) => (a.t - b.t) || (a.start - b.start));
  const counts = { anchor: 0, floor: 0, min: 0, fill: 0 };
  for (const p of points) counts[p.source] = (counts[p.source] || 0) + 1;
  return {
    points, counts, anchorCount, anchorMerged,
    floor: { sec: fs, enabled: fs > 0, longSegments, added: addedFloor, skipped: skippedFloor },
    minSplit: { target, added: addedMin, reached: units.length >= target },
    fill: { added: addedFill, threshold: Number.isFinite(th) ? th : null },
    minGapSec: round3(1 / fps),
  };
}