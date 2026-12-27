import test from 'node:test';
import assert from 'node:assert/strict';
import { planCoarse, buildAnchorUnits, COARSE_MIN_LEN_SEC } from '../src/coarsePlan.js';

// Real numbers from 测试产物/《一日一年》终稿720p_20261226-003647/timeline.json (S3.3).
const DUR = 169.088;
const CUTS = [0.2, 2.967, 5.133, 7.3, 9.4, 16.233, 21.267, 31.4, 40.033, 41.533, 61, 66.067, 71.133, 76.2, 82.267, 87.133, 95.4, 101.467, 112.6, 117.667, 123.733, 128.8, 134.867, 139.933, 145, 151.933, 158, 162.767, 164.033, 164.667, 168.033, 168.633];
const MARKS = [11.267, 33.367];

test('buildAnchorUnits: cuts + marks + 0/duration make one midpoint unit per anchor segment', () => {
  const u = buildAnchorUnits({ duration: 20, cuts: [2, 4], marks: [3] });
  assert.deepEqual(u.map((x) => [x.start, x.end, x.t, x.source]), [
    [0, 2, 1, 'anchor'], [2, 3, 2.5, 'anchor'], [3, 4, 3.5, 'anchor'], [4, 20, 12, 'anchor'],
  ]);
  assert.equal(COARSE_MIN_LEN_SEC, 0.08);
  // a boundary closer than 0.08s to the previous accepted one is skipped (storyboard minLen)
  const near = buildAnchorUnits({ duration: 10, cuts: [1, 1.05, 2], marks: [] });
  assert.deepEqual(near.map((x) => x.start), [0, 1, 2]);
  // out of-range / non-finite values are ignored
  assert.equal(buildAnchorUnits({ duration: 10, cuts: [-1, 11, NaN, 5], marks: [] }).length, 2);
});

test('floor: a >floorSec anchor segment is halved once and the old midpoint is replaced (net +1)', () => {
  const p = planCoarse({ duration: 20, cuts: [2, 4], marks: [], minFrames: 4, maxFrames: 10, floorSec: 5, sourceFps: 30 });
  assert.deepEqual(p.points.map((x) => x.t), [1, 3, 8, 16]);
  assert.deepEqual(p.points.map((x) => x.source), ['anchor', 'anchor', 'floor', 'floor']);
  assert.equal(p.counts.floor, 2);
  assert.equal(p.points.some((x) => x.t === 12), false, 'old midpoint 12 is replaced');
  assert.deepEqual(p.points.filter((x) => x.source === 'floor').map((x) => [x.start, x.end]), [[4, 12], [12, 20]]);
  assert.deepEqual(p.floor, { sec: 5, enabled: true, longSegments: 1, added: 1, skipped: 0 });
});

test('floor is not recursive: a halved segment that is still >floorSec is not halved again in the floor pass', () => {
  const p = planCoarse({ duration: 100, cuts: [], marks: [], minFrames: 2, maxFrames: 10, floorSec: 5 });
  assert.equal(p.points.length, 2);
  assert.deepEqual(p.points.map((x) => x.t), [25, 75]);
  assert.equal(p.counts.floor, 2);
  assert.equal(p.minSplit.added, 0, 'already at minFrames; stops after one floor split');
});

test('floor: longest gaps first, capped by maxFrames; skipped long gaps are reported', () => {
  const p = planCoarse({ duration: 100, cuts: [20, 30], marks: [], minFrames: 1, maxFrames: 5, floorSec: 5 });
  assert.deepEqual(p.points.map((x) => x.t), [5, 15, 25, 47.5, 82.5]);
  assert.equal(p.counts.anchor, 1);
  assert.equal(p.counts.floor, 4);
  assert.deepEqual(p.floor, { sec: 5, enabled: true, longSegments: 3, added: 2, skipped: 1 });
  assert.ok(p.points.length <= 5);
});

test('floorSec=0 turns the time floor off; min splitting alone still reaches minFrames', () => {
  const off = planCoarse({ duration: 45, cuts: [], marks: [], minFrames: 1, maxFrames: 10, floorSec: 0 });
  assert.equal(off.points.length, 1);
  assert.equal(off.floor.enabled, false);
  assert.equal(off.points[0].t, 22.5);
  const p = planCoarse({ duration: 45, cuts: [], marks: [], minFrames: 6, maxFrames: 10, floorSec: 0 });
  assert.equal(p.points.length, 6);
  assert.equal(p.minSplit.added, 5);
  assert.equal(p.counts.anchor, 0);
  assert.equal(p.counts.min, 6);
  assert.equal(p.points[0].start, 0);
  assert.equal(p.points.at(-1).end, 45);
  for (let i = 1; i < p.points.length; i += 1) assert.equal(p.points[i].start, p.points[i - 1].end, 'units stay contiguous');
});

test('min uses floor first and then splits the current longest unit until minFrames is reached', () => {
  const p = planCoarse({ duration: 100, cuts: [], marks: [], minFrames: 8, maxFrames: 20, floorSec: 5 });
  assert.equal(p.points.length, 8);
  assert.equal(p.floor.added, 1);
  assert.equal(p.counts.floor, 0);
  assert.equal(p.counts.min, 8);
  assert.equal(p.minSplit.reached, true);
  // after 8 equal-ish units every segment is <= 25s (100/4); not the old 50s halves
  assert.ok(Math.max(...p.points.map((x) => x.end - x.start)) <= 25 + 1e-9);
});

test('fill only uses slots above minFrames, requires score >= threshold, and spaces points by >= 1/sourceFps', () => {
  const scores = [
    { t: 1.05, score: 100 }, { t: 1, score: 90 }, { t: 2, score: 85 }, { t: 3, score: 70 },
    { t: 4, score: 80 }, { t: 6, score: 500 },
  ];
  const p = planCoarse({ duration: 10, cuts: [], marks: [], minFrames: 1, maxFrames: 5, floorSec: 0, scores, threshold: 80, sourceFps: 10 });
  assert.equal(p.points.length, 5);
  assert.equal(p.counts.fill, 4);
  assert.equal(p.counts.anchor, 1);
  const fills = p.points.filter((x) => x.source === 'fill').map((x) => x.t);
  assert.deepEqual(fills, [1.05, 2, 4, 6]);
  assert.equal(fills.includes(3), false, 'score below threshold is not used');
  assert.equal(fills.includes(1), false, 'too close (0.05s < 0.1s gap) to an accepted fill');
  for (const f of fills) { assert.ok(f >= 0 && f <= 10); }
  // min first: minFrames=3 consumes slots before any fill
  const q = planCoarse({ duration: 10, cuts: [], marks: [], minFrames: 3, maxFrames: 4, floorSec: 0, scores, threshold: 80, sourceFps: 10 });
  assert.equal(q.points.length, 4);
  assert.equal(q.counts.fill, 1);
  assert.equal(q.minSplit.added, 2);
  // no threshold / no scores -> no fill
  const r = planCoarse({ duration: 10, cuts: [], marks: [], minFrames: 1, maxFrames: 5, floorSec: 0, scores });
  assert.equal(r.counts.fill, 0);
  assert.equal(r.points.length, 1);
});

test('anchors above maxFrames merge shortest adjacent units (same as storyboard) and keep max hard', () => {
  const cuts = Array.from({ length: 9 }, (_, i) => +(0.1 * (i + 1)).toFixed(1));
  const p = planCoarse({ duration: 1, cuts, marks: [], minFrames: 5, maxFrames: 5, floorSec: 0, sourceFps: 30 });
  assert.equal(p.anchorCount, 10);
  assert.equal(p.anchorMerged, 5);
  assert.equal(p.points.length, 5);
  assert.equal(p.counts.anchor, 5);
  assert.equal(p.points[0].start, 0);
  assert.equal(p.points.at(-1).end, 1);
});

test('one-year regression: 35 anchors, 19 long gaps, top-5 floor -> 40 frames; flower 41.533-61 -> 46.400/56.133', () => {
  const p = planCoarse({ duration: DUR, cuts: CUTS, marks: MARKS, minFrames: 15, maxFrames: 40, floorSec: 5, sourceFps: 30 });
  assert.equal(p.anchorCount, 35);
  assert.equal(p.anchorMerged, 0);
  assert.equal(p.points.length, 40);
  assert.deepEqual(p.counts, { anchor: 30, floor: 10, min: 0, fill: 0 });
  assert.deepEqual(p.floor, { sec: 5, enabled: true, longSegments: 19, added: 5, skipped: 14 });
  assert.equal(p.minSplit.added, 0);
  assert.equal(p.fill.added, 0);
  const flower = p.points.filter((x) => x.t >= 41.5 && x.t <= 61.1);
  assert.deepEqual(flower.map((x) => [x.t, x.start, x.end, x.source]), [
    [46.4, 41.533, 51.267, 'floor'], [56.133, 51.267, 61, 'floor'],
  ]);
  const picked = p.points.filter((x) => x.source === 'floor' && x.t % 1 !== 0).map((x) => x.t);
  assert.ok(picked.includes(46.4) && picked.includes(56.133));
  assert.ok(picked.includes(23.8) && picked.includes(104.25) && picked.includes(146.733));
  for (let i = 1; i < p.points.length; i += 1) assert.ok(p.points[i].t >= p.points[i - 1].t, 'time ordered');
  assert.equal(new Set(p.points.map((x) => x.t)).size, p.points.length, 'no duplicate sample times');
});

test('planCoarse does not mutate its inputs and rejects invalid duration / maxFrames', () => {
  const cuts = [1, 2]; const marks = [1.5];
  const before = JSON.stringify([cuts, marks]);
  planCoarse({ duration: 10, cuts, marks, minFrames: 1, maxFrames: 5, floorSec: 5 });
  assert.equal(JSON.stringify([cuts, marks]), before);
  assert.throws(() => planCoarse({ duration: 0, cuts: [], marks: [], minFrames: 1, maxFrames: 5 }), /duration/);
  assert.throws(() => planCoarse({ duration: 10, cuts: [], marks: [], minFrames: 1, maxFrames: 0 }), /maxFrames/);
});