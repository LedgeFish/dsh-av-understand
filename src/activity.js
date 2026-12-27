// Activity scan wrapper for avu adaptive inspection (S3.3.1).
// Calls dsh-video-storyboard's public scanShots and keeps only the normalized per-frame scores.
// If scanShots is unavailable or fails, the adaptive request fails loudly (reason + retryable);
// it never silently falls back to uniform sampling.
import { performance } from 'node:perf_hooks';
import { loadStoryboard } from './runtime.js';

export const SCAN_FPS_CAP = 30;

/** Scan at the source fps, capped at 30 (the integral threshold's BASE_FPS reference). */
export function scanFpsFor(sourceFps) {
  const n = Number(sourceFps);
  if (!Number.isFinite(n) || n <= 0) return SCAN_FPS_CAP;
  return Math.min(SCAN_FPS_CAP, Math.max(1, n));
}

function summarize(values) {
  if (!values.length) return { p50: 0, p90: 0, p95: 0, max: 0, frames: 0 };
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))];
  return {
    p50: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), p95: +q(0.95).toFixed(2),
    max: +s[s.length - 1].toFixed(2), frames: s.length,
  };
}

/**
 * @param {object} o
 * @param {string} o.input local video path
 * @param {number} o.from window start (s)
 * @param {number} o.to window end (s)
 * @param {number|null} [o.sourceFps]
 * @param {object} [o.storyboard] injected storyboard module (tests); defaults to installed package
 * @param {string} [o.ffmpegPath]
 * @returns {Promise<{scores:Array<{t:number,score:number}>, summary:object, scanMs:number, scanFps:number}>}
 */
export async function scanActivity({ input, from, to, sourceFps, storyboard, ffmpegPath } = {}) {
  if (!input) throw new Error('自适应活动扫描缺少 input（本地视频路径）。');
  const f = Number(from);
  const hi = Number(to);
  if (!Number.isFinite(f) || !Number.isFinite(hi) || !(hi > f)) throw new Error('自适应活动扫描需要有效的 from < to。');
  const sb = storyboard || await loadStoryboard();
  if (!sb || typeof sb.scanShots !== 'function') {
    const e = new Error('自适应活动扫描不可用：内置视觉层的 scanShots helper 不存在。adaptive 不会静默回退到等间隔；请检查 avu 安装后重试，或临时改用 mode:"uniform"。');
    e.code = 'activity_scan_unavailable';
    e.retryable = true;
    throw e;
  }
  const scanFps = scanFpsFor(sourceFps);
  const started = performance.now();
  let res;
  try {
    res = await sb.scanShots({
      input, fps: scanFps, start: f, end: hi, threshold: 'auto',
      ...(ffmpegPath ? { ffmpegPath } : {}),
    });
  } catch (err) {
    const e = new Error(`自适应活动扫描失败（可重试）：${String(err?.message ?? err).slice(0, 300)}。adaptive 不会静默回退到等间隔；请稍后重试，或临时改用 mode:"uniform"。`);
    e.code = 'activity_scan_failed';
    e.retryable = true;
    e.cause = err;
    throw e;
  }
  const scanMs = Math.round(performance.now() - started);
  const raw = Array.isArray(res?.stats) ? res.stats : [];
  const scores = [];
  for (const s of raw) {
    const t = Number(s?.t);
    const score = Number(s?.score);
    if (!Number.isFinite(t) || !Number.isFinite(score)) continue;
    if (t < f - 1e-6 || t > hi + 1e-6) continue;
    scores.push({ t, score });
  }
  if (scores.length === 0) {
    const e = new Error(`自适应活动扫描未返回任何逐帧分数（窗口 ${f}-${hi}s，扫描 ${scanFps}fps，耗时 ${scanMs}ms，可能窗口过短或解码无帧）。adaptive 不会静默回退到等间隔；请重试或改用 mode:"uniform"。`);
    e.code = 'activity_scan_empty';
    e.retryable = true;
    throw e;
  }
  const rawSummary = typeof sb.scanSummary === 'function'
    ? sb.scanSummary(scores.map((s) => s.score))
    : summarize(scores.map((s) => s.score));
  const summary = {
    p50: Number(rawSummary.p50) || 0, p90: Number(rawSummary.p90) || 0,
    p95: Number(rawSummary.p95) || 0, max: Number(rawSummary.max) || 0,
    frames: scores.length, scanFps, scanMs,
  };
  return { scores, summary, scanMs, scanFps };
}
