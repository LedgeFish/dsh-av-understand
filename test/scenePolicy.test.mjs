import test from 'node:test';
import assert from 'node:assert/strict';
import { LIQUID_MIN_RATIO, liquidDecision, clusterCuts, lnnRecallNonBurst, normalizeLnnPolicy, LNN_POLICIES, CUT_CLUSTER_GAP_SEC, CLUSTER_BURST_MIN_CUTS } from '../src/storyboard/shadow.js';
import { DEFAULTS } from '../src/config.js';

test('0.17.0 scene: default 0.4 gate is unchanged; ratio/off/force are explicit and default config is ratio', () => {
  assert.equal(LIQUID_MIN_RATIO, 0.4);
  assert.equal(DEFAULTS.lnnPolicy, 'ratio');
  assert.deepEqual([...LNN_POLICIES], ['ratio', 'off', 'force']);
  assert.equal(normalizeLnnPolicy(undefined), 'ratio');
  assert.equal(normalizeLnnPolicy('bogus'), 'ratio');
  const fallback = liquidDecision({ ok: true, cutsHsv: 262, cutsLiquid: 89, error: null });
  assert.equal(fallback.accept, false);
  assert.match(fallback.reason, /不到 hsv 262 刀的 40%/);
  assert.equal(liquidDecision({ cutsHsv: 262, cutsLiquid: 89, policy: 'ratio' }).accept, false);
  assert.equal(liquidDecision({ cutsHsv: 262, cutsLiquid: 93 }).accept, false);
  assert.equal(liquidDecision({ cutsHsv: 213, cutsLiquid: 4 }).accept, false, '29min motion-graphics historical out-of-domain guard');
  assert.equal(liquidDecision({ cutsHsv: 12, cutsLiquid: 12 }).accept, true);
  assert.equal(liquidDecision({ cutsHsv: 0, cutsLiquid: 0 }).accept, false);
  assert.equal(liquidDecision({ ok: false, cutsHsv: 10, cutsLiquid: 10, error: 'boom' }).accept, false);
});

test('0.17.0 scene: off never takes over; force is an explicit opt-in with a warning (including the 89/262 and 4/213 cases)', () => {
  const off = liquidDecision({ cutsHsv: 12, cutsLiquid: 12, policy: 'off' });
  assert.equal(off.accept, false);
  assert.match(off.reason, /lnnPolicy=off/);
  const force = liquidDecision({ cutsHsv: 262, cutsLiquid: 89, policy: 'force' });
  assert.equal(force.accept, true);
  assert.match(force.warning, /lnnPolicy=force.*跳过 40% 兜底.*可能漏切/);
  const outOfDomain = liquidDecision({ cutsHsv: 213, cutsLiquid: 4, policy: 'force' });
  assert.equal(outOfDomain.accept, true, 'explicit force bypasses the ratio gate but is clearly warned');
  assert.match(outOfDomain.warning, /可能漏切/);
  assert.equal(liquidDecision({ cutsHsv: 262, cutsLiquid: 0, policy: 'force' }).accept, false, 'force still refuses zero model cuts');
  assert.equal(liquidDecision({ ok: false, cutsHsv: 262, cutsLiquid: 89, policy: 'force' }).accept, false);
});

test('0.17.0 scene diagnostics: <=0.5s clustering rounds to source frames; non-burst LNN recall excludes dense HSV clusters', () => {
  assert.equal(CUT_CLUSTER_GAP_SEC, 0.5);
  assert.equal(CLUSTER_BURST_MIN_CUTS, 4);
  const clusters = clusterCuts([0.067, 0.1, 0.133, 0.8, 0.799], { fps: 30 });
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].count, 3);
  assert.equal(clusters[1].count, 2);
  assert.ok(Math.abs(clusters[0].start - 0.067) < 1e-3, 'frame-rounded start 2/30');
  // HSV: dense burst at 0..0.3 (4 cuts), then 1, 2, 3. LNN matches 1 and 2 but not 3.
  const recall = lnnRecallNonBurst([0, 0.1, 0.2, 0.3, 1, 2, 3], [0.05, 1.0, 2.0], { fps: 30 });
  assert.equal(recall.burstClusters, 1);
  assert.equal(recall.nonBurstClusters, 3);
  assert.equal(recall.matched, 2);
  assert.equal(recall.recall, 0.667);
  assert.equal(lnnRecallNonBurst([], [], { fps: 30 }).recall, null);
});
