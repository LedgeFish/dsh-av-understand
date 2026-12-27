import test from 'node:test';
import assert from 'node:assert/strict';
import { planAdaptive, ADAPTIVE_DEFAULTS, BASE_FPS, REF_SCORE } from '../src/inspectPlan.js';

const series = (from, to, step, fn) => {
  const out = [];
  for (let i = 0; ; i += 1) {
    const t = +(from + i * step).toFixed(6);
    if (t > to + 1e-9) break;
    out.push({ t, score: fn(t, i) });
  }
  return out;
};
const flat = (from, to, score = 1, step = 0.1) => series(from, to, step, () => score);

test('S3.3.1 calibrated defaults: 2s static base, 5/0.75/15/0.2/10 thresholds, BASE_FPS 30', () => {
  assert.deepEqual(ADAPTIVE_DEFAULTS, {
    staticEverySec: 2.0, motionFloor: 5, motionEquivSec: 0.75, peakAbs: 15, peakHalfWindowSec: 0.2, fillFloor: 10,
  });
  assert.equal(BASE_FPS, 30);
  assert.equal(REF_SCORE, 4);
});

test('static window: default adaptive gives only the 2s base grid midpoints (2 frames for 3s)', () => {
  const p = planAdaptive({ scores: flat(0.1, 2.9, 1), from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.deepEqual(p.points.map((x) => [x.t, x.source]), [[0.75, 'base'], [2.25, 'base']]);
  assert.deepEqual(p.counts, { base: 2, motion: 0, peak: 0, fill: 0 });
  assert.equal(p.minGap, 0.25);
  assert.equal(p.integralThreshold, 90);
  // same for the other key static windows at default settings
  for (const [from, to] of [[10, 13], [9, 12], [6, 9]]) {
    const q = planAdaptive({ scores: flat(from + 0.1, to - 0.1, 1), from, to, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
    assert.equal(q.points.length, 2);
    assert.ok(q.points.every((x) => x.source === 'base'));
    assert.ok(Math.abs(q.points[0].t - (from + 0.75)) < 1e-9);
    assert.ok(Math.abs(q.points[1].t - (from + 2.25)) < 1e-9);
  }
});

test('inspectStaticSec changes base density: smaller = more static frames, larger = fewer', () => {
  const scores = flat(0.1, 9.9, 0);
  const d2 = planAdaptive({ scores, from: 0, to: 10, fpsCeiling: 4, maxFrames: 48 });
  assert.equal(d2.points.length, 5);
  assert.deepEqual(d2.points.map((x) => x.t), [1, 3, 5, 7, 9]);
  const d1 = planAdaptive({ scores, from: 0, to: 10, fpsCeiling: 4, maxFrames: 48, staticEverySec: 1 });
  assert.equal(d1.points.length, 10);
  assert.deepEqual(d1.points.map((x) => x.t), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5]);
  const d10 = planAdaptive({ scores, from: 0, to: 10, fpsCeiling: 4, maxFrames: 48, staticEverySec: 10 });
  assert.deepEqual(d10.points.map((x) => x.t), [5]);
});

test('base grid never violates minGap = 1/fpsCeiling (fps=0.25 on 3s => one midpoint)', () => {
  const p = planAdaptive({ scores: flat(0.1, 2.9, 1), from: 0, to: 3, fpsCeiling: 0.25, maxFrames: 12 });
  assert.equal(p.minGap, 4);
  assert.equal(p.nBase, 1);
  assert.deepEqual(p.points.map((x) => x.t), [1.5]);
});

test('sourceFps floor: minGap = max(1/fpsCeiling, 1/sourceFps)', () => {
  const p = planAdaptive({ scores: flat(0.1, 2.9, 1), from: 0, to: 3, fpsCeiling: 8, maxFrames: 12, sourceFps: 5 });
  assert.equal(p.minGap, 0.2);
  const q = planAdaptive({ scores: flat(0.1, 2.9, 1), from: 0, to: 3, fpsCeiling: 8, maxFrames: 12, sourceFps: 30 });
  assert.equal(q.minGap, 0.125);
});

test('motion integral: score above motionFloor accumulates; T = 4*30*motionEquivSec; below floor never triggers', () => {
  const scores = series(1 / 30, 3.0, 1 / 30, () => 10);
  const p = planAdaptive({ scores, from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  const motion = p.points.filter((x) => x.source === 'motion');
  assert.ok(motion.length >= 4, 'sustained score 10 should create motion points');
  for (const expected of [0.6, 1.2, 1.8, 2.4, 3.0]) {
    assert.ok(motion.some((x) => Math.abs(x.t - expected) < 1e-9), `missing motion point at ${expected}`);
  }
  assert.ok(p.counts.motion > 0 && p.counts.fill >= 0);
  // score == motionFloor contributes zero: a flat score of 5 is static noise, only base remains
  const q = planAdaptive({ scores: flat(1 / 30, 3.0, 5, 1 / 30), from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30, fillFloor: 10 });
  assert.deepEqual(q.counts, { base: 2, motion: 0, peak: 0, fill: 0 });
  // higher motionEquivSec needs more accumulation => fewer motion points
  const dense = planAdaptive({ scores, from: 0, to: 3, fpsCeiling: 4, maxFrames: 48, sourceFps: 30, motionEquivSec: 0.25 });
  const sparse = planAdaptive({ scores, from: 0, to: 3, fpsCeiling: 4, maxFrames: 48, sourceFps: 30, motionEquivSec: 2 });
  assert.ok(dense.counts.motion > sparse.counts.motion);
});

test('mandatory peaks: a single high-change frame >= peakAbs is kept exactly even when integral misses it', () => {
  const scores = flat(0.1, 2.9, 1).map((s) => (Math.abs(s.t - 1.5) < 1e-9 ? { ...s, score: 50 } : s));
  const p = planAdaptive({ scores, from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.deepEqual(p.points.map((x) => [x.t, x.source]), [[0.75, 'base'], [1.5, 'peak'], [2.25, 'base']]);
  assert.equal(p.points.find((x) => x.source === 'peak').score, 50);
  // below peakAbs (12 < 15) it is not a peak; with fillFloor 13 it is not fill either => base only
  const low = scores.map((s) => (Math.abs(s.t - 1.5) < 1e-9 ? { ...s, score: 12 } : s));
  const q = planAdaptive({ scores: low, from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30, fillFloor: 13 });
  assert.equal(q.counts.peak, 0);
  assert.equal(q.points.length, 2);
  // with default fillFloor 10, the 12-score frame enters as fill, not peak
  const r = planAdaptive({ scores: low, from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.equal(r.points.find((x) => Math.abs(x.t - 1.5) < 1e-9)?.source, 'fill');
  assert.equal(r.counts.peak, 0);
});

test('a flat high plateau yields exactly one peak (its first frame)', () => {
  const p = planAdaptive({ scores: flat(1 / 30, 1, 20, 1 / 30), from: 0, to: 1, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.equal(p.counts.peak, 1);
  assert.ok(Math.abs(p.points.find((x) => x.source === 'peak').t - 1 / 30) < 1e-5);
});

test('peak wins a minGap collision with base: base point gives way, peak is never dropped', () => {
  const scores = [...flat(0.1, 2.9, 1), { t: 2.26, score: 50 }];
  const p = planAdaptive({ scores, from: 0, to: 3, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.deepEqual(p.points.map((x) => [x.t, x.source]), [[0.75, 'base'], [2.26, 'peak']]);
  assert.equal(p.counts.base, 1);
  assert.equal(p.counts.peak, 1);
  assert.ok(!p.points.some((x) => Math.abs(x.t - 2.25) < 1e-9), 'colliding base 2.25 must yield to peak 2.26');
});

test('fill only uses score >= fillFloor, respects minGap and maxFrames, and never fires in a static window', () => {
  const scores = flat(0.1, 3.9, 12); // 12 >= fillFloor 10 but < peakAbs 15
  const p = planAdaptive({ scores, from: 0, to: 4, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  assert.equal(p.points.length, 12);
  assert.ok(p.counts.fill > 0);
  for (const x of p.points.filter((y) => y.source === 'fill')) assert.ok(x.score >= 10);
  for (let i = 1; i < p.points.length; i += 1) assert.ok(p.points[i].t - p.points[i - 1].t >= p.minGap - 1e-9);
  assert.ok(p.points.every((x) => x.t >= 0 && x.t <= 4));
  // fillFloor above every candidate => no fill at all
  const q = planAdaptive({ scores, from: 0, to: 4, fpsCeiling: 4, maxFrames: 12, sourceFps: 30, fillFloor: 13 });
  assert.equal(q.counts.fill, 0);
  assert.ok(q.points.length < 12);
});

test('over maxFrames: fill and base are trimmed first; peaks survive; maxFrames=1 keeps the highest peak', () => {
  const scores = flat(0.05, 0.95, 1, 0.05).map((s) => {
    if (Math.abs(s.t - 0.3) < 1e-9) return { ...s, score: 80 };
    if (Math.abs(s.t - 0.8) < 1e-9) return { ...s, score: 60 };
    return s;
  });
  const p2 = planAdaptive({ scores, from: 0, to: 1, fpsCeiling: 4, maxFrames: 2, sourceFps: 30 });
  assert.deepEqual(p2.points.map((x) => [x.t, x.source]), [[0.3, 'peak'], [0.8, 'peak']]);
  assert.equal(p2.counts.peak, 2);
  const p1 = planAdaptive({ scores, from: 0, to: 1, fpsCeiling: 4, maxFrames: 1, sourceFps: 30 });
  assert.deepEqual(p1.points.map((x) => [x.t, x.source]), [[0.3, 'peak']]);
  assert.equal(p1.points.length, 1);
  // plenty of fill candidates: cap holds and fill points are the first trimmed
  const many = flat(0.1, 3.9, 12);
  const capped = planAdaptive({ scores: many, from: 0, to: 4, fpsCeiling: 4, maxFrames: 6, sourceFps: 30 });
  assert.equal(capped.points.length, 6);
});

test('fpsCeiling is a fastest-density ceiling: fps=8 / maxFrames=24 samples more high-change frames than fps=4 / maxFrames=12', () => {
  // baseline 1, elevated 12 every 0.13s (fill candidates only: below peakAbs, above fillFloor)
  const scores = [];
  for (let i = 0; i < 120; i += 1) {
    const t = +(i / 30).toFixed(6);
    const phase = t % 0.13;
    const elevated = phase < 1 / 30 + 1e-9;
    scores.push({ t, score: elevated ? 12 : 1 });
  }
  const a4 = planAdaptive({ scores, from: 0, to: 4, fpsCeiling: 4, maxFrames: 12, sourceFps: 30 });
  const a8 = planAdaptive({ scores, from: 0, to: 4, fpsCeiling: 8, maxFrames: 24, sourceFps: 30 });
  assert.equal(a4.minGap, 0.25);
  assert.equal(a8.minGap, 0.125);
  assert.ok(a8.points.length > a4.points.length, `expected fps=8 denser (got ${a8.points.length} vs ${a4.points.length})`);
  assert.ok(a4.points.length <= 12 && a8.points.length <= 24);
  for (const plan of [a4, a8]) {
    for (let i = 1; i < plan.points.length; i += 1) assert.ok(plan.points[i].t - plan.points[i - 1].t >= plan.minGap - 1e-9);
  }
});

test('invalid planner inputs fail loudly; scores outside [from,to] are ignored', () => {
  assert.throws(() => planAdaptive({ scores: [], from: 0, to: 1 }), /没有可用的活动分数/);
  assert.throws(() => planAdaptive({ scores: flat(0, 1, 1), from: 1, to: 1 }), /有效的 from < to/);
  const p = planAdaptive({ scores: flat(0, 10, 1), from: 1, to: 4, fpsCeiling: 4, maxFrames: 12 });
  assert.ok(p.points.every((x) => x.t >= 1 && x.t <= 4));
});
