// P1 (0.16.0): dynamic auto-wait budget and cooperative waiting for av_analyze / av_status.
//
// Benchmark source (2026-12-28, current workspace `测试产物`): 21 jobs with job.json/run.log;
// parse time = job.createdAt -> first `stage=done` in run.log (not later av_inspect updates).
// Video/links with a successful terminal status: 18 jobs at 0.16.0, plus 3 real runs in 0.16.1 (10–20min sample,
// >20min without/with audio). Buckets store n, min/median/mean/max parse seconds, observed 2x max and the chosen
// budget. See docs/0.16.0-P1-动态等待与清洁transcript-20261228.md and docs/0.16.1-长视频策略与P1收尾-20261228.md.
// The table is intentionally rounded up and has a floor: small n and cold starts/network downloads make
// 2x max a lower bound, not a guarantee. Any budget <= WAIT_AUTO_MAX_MS and < TOOL_WAIT_TIMEOUT_MS - margin.
export const WAIT_FACTOR = 2;
export const WAIT_FLOOR_MS = 60_000;
export const WAIT_UNKNOWN_MS = 300_000;
export const WAIT_AUTO_MAX_MS = 780_000;
export const WAIT_FIXED_MAX_MS = 840_000;
export const TOOL_WAIT_TIMEOUT_MS = 960_000;
export const WAIT_MARGIN_MS = TOOL_WAIT_TIMEOUT_MS - WAIT_FIXED_MAX_MS;
// 0.16.1: videos longer than 20min are stopped at this deadline (measured from job execution start).
// The tool waits a little longer than the stop deadline so it can return the stopped result/warning.
export const LONG_VIDEO_MIN_SEC = 1200;
export const LONG_VIDEO_STOP_MS = 600_000;
export const LONG_VIDEO_WARNING = '视频时长大于20min，解析可能不完全。';

// Buckets follow the coarse duration tiers. waitMs = max(floor, ceil(2 * parseMaxSec to a sensible step)),
// except buckets with no samples, which use a conservative fallback (10 min) within the hard cap.
export const WAIT_TABLE = Object.freeze([
  Object.freeze({ bucket: '<=30s', maxDurationSec: 30, samples: 11, parseMinSec: 1.1, parseMedianSec: 2.9, parseMeanSec: 2.4, parseMaxSec: 3.2, twiceMaxMs: 6_400, waitMs: 60_000, fallback: false }),
  Object.freeze({ bucket: '30s-3min', maxDurationSec: 180, samples: 5, parseMinSec: 4.2, parseMedianSec: 14.4, parseMeanSec: 11.1, parseMaxSec: 16.5, twiceMaxMs: 33_000, waitMs: 60_000, fallback: false }),
  Object.freeze({ bucket: '3-10min', maxDurationSec: 600, samples: 2, parseMinSec: 48.6, parseMedianSec: 52.9, parseMeanSec: 52.9, parseMaxSec: 57.1, twiceMaxMs: 114_200, waitMs: 120_000, fallback: false }),
  // 0.16.1: one 829.488s sample parsed in 370.8s (download+4K scan+render+audio); 2x=741.6s -> 780s.
  Object.freeze({ bucket: '10-20min', maxDurationSec: 1200, samples: 1, parseMinSec: 370.8, parseMedianSec: 370.8, parseMeanSec: 370.8, parseMaxSec: 370.8, twiceMaxMs: 741_600, waitMs: 780_000, fallback: false }),
  // 0.16.1: two real 1314.971s runs completed under the 600s stop (145.5s video-only, 209.7s with audio).
  // The budget is governed by the 600s hard stop, not 2x max: tool wait 660s = stop + 60s finalization.
  Object.freeze({ bucket: '>20min', maxDurationSec: Infinity, samples: 2, parseMinSec: 145.5, parseMedianSec: 177.6, parseMeanSec: 177.6, parseMaxSec: 209.7, twiceMaxMs: 419_400, waitMs: 660_000, fallback: false }),
]);

export const TERMINAL_JOB_STATUSES = Object.freeze(['coarse_ready', 'deep_ready', 'audio_ready', 'failed']);
export function isTerminalJob(job) { return TERMINAL_JOB_STATUSES.includes(job?.status); }

/** Duration known before terminal: video probe duration, audio-only media duration, or final job duration. */
export function durationForWait(job) {
  const raw = job?.video?.duration ?? job?.mediaDuration ?? job?.duration;
  const d = Number(raw);
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** Pure budget lookup by media duration in seconds. Unknown/nonpositive => safe fallback (5 min). */
export function waitBudgetForDuration(durationSec) {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) {
    return { ms: WAIT_UNKNOWN_MS, bucket: 'unknown', samples: 0, fallback: true, factor: WAIT_FACTOR };
  }
  const row = WAIT_TABLE.find((r) => d <= r.maxDurationSec) || WAIT_TABLE[WAIT_TABLE.length - 1];
  return { ms: row.waitMs, bucket: row.bucket, samples: row.samples, fallback: row.fallback, factor: WAIT_FACTOR };
}

export function waitBudgetForJob(job) { return waitBudgetForDuration(durationForWait(job)); }

/**
 * Resolve the wait plan for one waiting call.
 * - overrideMs (av_status optional waitMs): explicit per-call cap, 0 => immediate, range 0..840000.
 * - config.waitMode === 'fixed': legacy/opt-in fixed cap from config.waitMs (1000..840000).
 * - otherwise auto: dynamic duration table. Legacy waitMs alone NEVER caps/changes auto mode.
 * Deterministic and pure; tests cover old profile {waitMs:15000} with waitMode absent => auto.
 */
export function resolveWaitPlan(job, config = {}, { overrideMs } = {}) {
  if (overrideMs !== undefined && overrideMs !== null) {
    const n = Number(overrideMs);
    if (!Number.isFinite(n) || n < 0 || n > WAIT_FIXED_MAX_MS) throw new Error(`waitMs 必须是 0–${WAIT_FIXED_MAX_MS} 的毫秒数`);
    return { ms: Math.trunc(n), mode: 'override', bucket: 'override', samples: 0, fallback: false, factor: null };
  }
  if (config?.waitMode === 'fixed') {
    const raw = Number(config?.waitMs);
    const ms = Math.min(WAIT_FIXED_MAX_MS, Math.max(1000, Number.isFinite(raw) && raw > 0 ? raw : 150_000));
    return { ms, mode: 'fixed', bucket: 'fixed', samples: 0, fallback: false, factor: null };
  }
  return { ...waitBudgetForJob(job), mode: 'auto' };
}

/**
 * Cooperative wait for a job to become terminal, honoring a per-tick budget plan and AbortSignal.
 * Budget is measured from the start of this wait (queue time included). When the media duration becomes
 * known, getPlan() can return a different budget; the already elapsed time is compared with the new budget.
 * On signal abort it settles immediately (the caller/DSH policy decides the final tool result); it never
 * cancels the background job.
 *
 * @returns {Promise<{settled:boolean,timedOut:boolean,aborted:boolean,waitedMs:number,plan:any,error?:Error}>}
 */
export function waitSettled(job, { signal, getPlan, tickMs = 120, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  return new Promise((resolve) => {
    const started = now();
    let timer = null;
    let done = false;
    let lastPlan = null;
    const finish = (extra) => {
      if (done) return;
      done = true;
      if (timer != null) { try { clearTimer(timer); } catch { /* ignore */ } }
      try { signal?.removeEventListener?.('abort', onAbort); } catch { /* ignore */ }
      resolve({ settled: false, timedOut: false, aborted: false, waitedMs: Math.max(0, now() - started), plan: lastPlan, ...extra });
    };
    const onAbort = () => finish({ settled: isTerminalJob(job), timedOut: false, aborted: true });
    const tick = () => {
      if (done) return;
      if (isTerminalJob(job)) { finish({ settled: true }); return; }
      let plan;
      try { plan = getPlan(); } catch (e) { finish({ error: e }); return; }
      lastPlan = plan;
      const ms = Number(plan?.ms);
      const elapsed = Math.max(0, now() - started);
      if (!Number.isFinite(ms) || ms <= 0 || elapsed >= ms) { finish({ timedOut: true }); return; }
      timer = setTimer(tick, Math.max(1, Math.min(tickMs, ms - elapsed)));
    };
    if (signal?.aborted) { finish({ settled: isTerminalJob(job), aborted: true }); return; }
    try { signal?.addEventListener?.('abort', onAbort, { once: true }); } catch { /* ignore */ }
    tick();
  });
}
