import test from 'node:test';
import assert from 'node:assert/strict';
import { scanActivity, scanFpsFor } from '../src/activity.js';

test('scanActivity calls public scanShots with window, threshold auto and capped scan fps; filters and summarizes scores', async () => {
  const calls = [];
  const stats = [];
  for (let i = 0; i <= 40; i += 1) stats.push({ t: +(1 + i / 30).toFixed(4), score: i });
  const storyboard = {
    async scanShots(opts) { calls.push(opts); return { stats, cuts: [] }; },
    scanSummary(vals) {
      const s = [...vals].sort((x, y) => x - y);
      return { p50: s[Math.floor(s.length * 0.5)], p90: s[Math.floor(s.length * 0.9)], p95: s[Math.floor(s.length * 0.95)], max: s.at(-1), frames: s.length };
    },
  };
  const r = await scanActivity({ input: 'D:/clip.mp4', from: 1, to: 2.3, sourceFps: 60, storyboard });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, 'D:/clip.mp4');
  assert.equal(calls[0].fps, 30, 'source fps above 30 is capped to 30');
  assert.equal(calls[0].start, 1);
  assert.equal(calls[0].end, 2.3);
  assert.equal(calls[0].threshold, 'auto');
  assert.ok(r.scores.length > 30);
  assert.ok(r.scores.every((s) => s.t >= 1 && s.t <= 2.3));
  assert.equal(r.scanFps, 30);
  assert.ok(r.summary.frames === r.scores.length);
  assert.ok(r.summary.p50 < r.summary.p90 && r.summary.p90 <= r.summary.p95 && r.summary.p95 <= r.summary.max);
  assert.ok(Number.isFinite(r.scanMs) && r.scanMs >= 0);
  // normal 30fps or lower uses the source fps
  assert.equal(scanFpsFor(30), 30);
  assert.equal(scanFpsFor(25), 25);
  assert.equal(scanFpsFor(60), 30);
  assert.equal(scanFpsFor(undefined), 30);
});

test('missing scanShots fails adaptive explicitly (reason + retryable), never silently falling back', async () => {
  await assert.rejects(
    () => scanActivity({ input: 'x.mp4', from: 0, to: 1, sourceFps: 30, storyboard: { runStoryboard() {} } }),
    (e) => {
      assert.match(e.message, /scanShots/);
      assert.match(e.message, /内置视觉层的 scanShots helper 不存在/);
      assert.match(e.message, /不会静默回退到等间隔/);
      assert.match(e.message, /重试/);
      assert.equal(e.code, 'activity_scan_unavailable');
      assert.equal(e.retryable, true);
      return true;
    },
  );
});

test('scanShots failure propagates as a retryable Chinese error with the cause, no fallback', async () => {
  const storyboard = { async scanShots() { throw new Error('ffmpeg exited 1: bad input'); } };
  await assert.rejects(
    () => scanActivity({ input: 'x.mp4', from: 0, to: 1, sourceFps: 30, storyboard }),
    (e) => {
      assert.match(e.message, /自适应活动扫描失败（可重试）/);
      assert.match(e.message, /ffmpeg exited 1: bad input/);
      assert.match(e.message, /不会静默回退到等间隔/);
      assert.equal(e.code, 'activity_scan_failed');
      assert.equal(e.retryable, true);
      return true;
    },
  );
});

test('an empty score list fails loudly instead of degrading to an empty plan or uniform sampling', async () => {
  const storyboard = {
    async scanShots() { return { stats: [{ t: 5, score: 1 }, { t: 6, score: 1 }] }; },
  };
  await assert.rejects(
    () => scanActivity({ input: 'x.mp4', from: 0, to: 1, sourceFps: 30, storyboard }),
    (e) => {
      assert.match(e.message, /未返回任何逐帧分数/);
      assert.match(e.message, /不会静默回退到等间隔/);
      assert.equal(e.code, 'activity_scan_empty');
      assert.equal(e.retryable, true);
      return true;
    },
  );
});
