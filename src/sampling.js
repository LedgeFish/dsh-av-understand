// S3.4 coarse sampling budget for dsh-av-understand (avu).
// The old "longer video -> fewer frames" scaling is replaced by a duration-tier table:
//   <=30s 10-30, <=3min 15-40, <=10min 24-40, <=20min 35-50, >20min 40-60.
// minFrames is a hard floor, maxFrames a hard ceiling. Coarse uses avu's own fixed 3x5
// grid (15 cells/sheet), so maxSheets also caps usable frames: maxFrames = min(tierMax, maxSheets*15 - c),
// where c=1 when a platform cover was normalized and is embedded in sheet-1 cell 1 (frameNo 0).
// integralSeconds is the same (default 6) for every tier: it no longer stretches with duration.

export const COARSE_GRID = Object.freeze({ cols: 3, rows: 5, cellsPerSheet: 15 });

export const COARSE_DURATION_TIERS = [
  { maxSec: 30, label: '<=30s', minFrames: 10, maxFrames: 30 },
  { maxSec: 180, label: '30s-3min', minFrames: 15, maxFrames: 40 },
  { maxSec: 600, label: '3-10min', minFrames: 24, maxFrames: 40 },
  { maxSec: 1200, label: '10-20min', minFrames: 35, maxFrames: 50 },
  { maxSec: Infinity, label: '>20min', minFrames: 40, maxFrames: 60 },
];

export const COARSE_FLOOR_DEFAULT_SEC = 5;

const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** coarseFloorSec: 0 = off; otherwise clamped to 2-30 (1 is treated as 2). */
export function coarseFloorSecOf(config = {}) {
  const raw = num(config.coarseFloorSec, COARSE_FLOOR_DEFAULT_SEC);
  if (raw === 0) return 0;
  return clamp(raw, 2, 30);
}

export function coarseTierForDuration(durationSec) {
  const d = Number(durationSec);
  return COARSE_DURATION_TIERS.find((t) => d <= t.maxSec) || COARSE_DURATION_TIERS[COARSE_DURATION_TIERS.length - 1];
}

export function coarseSamplingForDuration(durationSec, config = {}, options = {}) {
  const duration = Number(durationSec);
  const tier = coarseTierForDuration(duration);
  const maxSheets = clamp(Math.round(num(config.maxSheets, 4)), 1, 4);
  // 0.17.0: a platform cover that passed normalization is embedded in sheet-1 cell 1 and takes
  // one of the cells. c=0 keeps the old capacity/sampling exactly. The caller must decide c BEFORE
  // sampling; a later failure must not change this plan.
  const coverReserved = Number(options?.cover) === 1 ? 1 : 0;
  const cellCapacity = maxSheets * COARSE_GRID.cellsPerSheet;
  const capacity = cellCapacity - coverReserved;
  const maxFrames = Math.min(tier.maxFrames, capacity);
  return {
    tier: tier.label, durationSec: duration,
    minFrames: tier.minFrames, tierMaxFrames: tier.maxFrames, maxFrames,
    maxSheets, capacity, cellCapacity, coverReserved,
    capacityConflict: capacity < tier.minFrames,
    minSheetsNeeded: Math.ceil((tier.minFrames + coverReserved) / COARSE_GRID.cellsPerSheet),
    floorSec: coarseFloorSecOf(config),
    integralSeconds: clamp(Math.round(num(config.integralSeconds, 6)), 1, 30),
    budget: clamp(num(config.budget, 2400000), 160000, 4000000),
    maxCanvasSide: clamp(num(config.maxCanvasSide, 1900), 640, 1920),
    grid: COARSE_GRID,
  };
}
