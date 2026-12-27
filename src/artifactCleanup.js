// T3 (0.15.0): remove old avu task artifacts under the current outputRoot.
// Scope is intentionally narrow: only top-level directories that contain job.json or timeline.json.
// Non-task folders, models, profile data, source files and symlinks are never touched; active work skips the round.
import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';
import { DEFAULTS, readConfig } from './config.js';

export const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export const CLEANUP_DAY_MS = 24 * 60 * 60 * 1000;
const TASK_MARKERS = ['timeline.json', 'job.json'];
// Top-level names that are never task directories even if a marker file happens to exist inside.
const RESERVED_ENTRIES = new Set(['models', 'results', 'node_modules', '.git', 'src', 'docs', 'test', 'tests', 'locale', '.avu-poc']);

const pathKey = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
function isInside(child, parent) { const rel = relative(pathKey(parent), pathKey(child)); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel); }

/** Refuse roots that are empty, a filesystem root, the home directory, or an ancestor of home. */
export function assertSafeCleanupRoot(root, { home = homedir() } = {}) {
  const raw = String(root ?? '').trim();
  if (!raw) throw new Error('产物输出目录为空，拒绝自动清理');
  const resolved = resolve(raw);
  if (resolved === parse(resolved).root) throw new Error('产物输出目录是磁盘根目录，拒绝自动清理');
  const homeResolved = home ? resolve(home) : '';
  if (homeResolved && (resolved === homeResolved || isInside(homeResolved, resolved))) throw new Error('产物输出目录是用户主目录或其上级，拒绝自动清理');
  return resolved;
}

function clampDays(value) { const n = Math.round(Number(value)); return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : 3; }

async function markerActivity(path) {
  const st = await lstat(path).catch(() => null);
  if (!st || !st.isFile()) return null;
  let at = st.mtimeMs;
  try { const data = JSON.parse(await readFile(path, 'utf8')); const parsed = Date.parse(String(data?.updatedAt ?? '')); if (Number.isFinite(parsed)) at = parsed; } catch { /* malformed/legacy marker: fall back to mtime */ }
  return at;
}

/** Latest of timeline.json (updatedAt or mtime) and job.json (updatedAt or mtime); null when neither marker is a regular file. */
export async function latestTaskActivityMs(dir) {
  let latest = null;
  for (const name of TASK_MARKERS) {
    const at = await markerActivity(join(dir, name));
    if (at != null) latest = latest == null ? at : Math.max(latest, at);
  }
  return latest;
}

async function isTaskDir(dir) {
  for (const name of TASK_MARKERS) {
    const st = await lstat(join(dir, name)).catch(() => null);
    if (st?.isFile()) return true;
  }
  return false;
}

async function dirBytes(dir) {
  let total = 0;
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = join(dir, e.name);
    const st = await lstat(p).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) total += await dirBytes(p);
    else if (st.isFile()) total += st.size;
  }
  return total;
}

/**
 * Scan and delete expired avu task directories. Whole-round skip when any task/transcription/model download is active.
 * @returns {Promise<{root:string,retentionDays:number,now:number,scanned:number,candidates:number,removed:any[],failed:any[],freedBytes:number,skipped:string|null,activeJobs?:number}>}
 */
export async function performArtifactCleanup({ root, retentionDays = 3, now = Date.now(), manager, audioRuntime, isModelDownloading, log = () => {}, removeImpl = rm, home = homedir() } = {}) {
  const nowMs = typeof now === 'function' ? Number(now()) : Number(now);
  const days = clampDays(retentionDays);
  const resolvedRoot = assertSafeCleanupRoot(root, { home });
  const result = { root: resolvedRoot, retentionDays: days, now: nowMs, scanned: 0, candidates: 0, removed: [], failed: [], freedBytes: 0, skipped: null };
  const jobs = [...(manager?.jobs?.values?.() ?? [])];
  const activeJobs = jobs.filter((j) => j && (j.status === 'queued' || j.status === 'running'));
  if (manager?.running === true || activeJobs.length > 0) { result.skipped = 'active-job'; result.activeJobs = activeJobs.length; return result; }
  let audioBusy = false;
  try { audioBusy = audioRuntime?.engine?.status?.()?.busy === true; } catch { /* no audio runtime */ }
  if (audioBusy) { result.skipped = 'audio-busy'; return result; }
  let downloading = false;
  try { downloading = Boolean(await isModelDownloading?.()); } catch { /* treat lookup failure as not busy */ }
  if (downloading) { result.skipped = 'model-download'; return result; }
  let entries;
  try { entries = await readdir(resolvedRoot, { withFileTypes: true }); }
  catch (e) { if (e?.code === 'ENOENT') return result; throw e; }
  const cutoff = nowMs - days * CLEANUP_DAY_MS;
  for (const e of entries) {
    if (!e.isDirectory() || RESERVED_ENTRIES.has(e.name)) continue;
    const dir = join(resolvedRoot, e.name);
    const st = await lstat(dir).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    if (!(await isTaskDir(dir))) continue;
    result.scanned += 1;
    const last = await latestTaskActivityMs(dir);
    if (last == null || !(last < cutoff)) continue;
    result.candidates += 1;
    const bytes = await dirBytes(dir);
    try {
      await removeImpl(dir, { recursive: true, force: false });
      result.removed.push({ name: e.name, bytes, lastActivityAt: new Date(last).toISOString() });
      result.freedBytes += bytes;
    } catch (err) {
      result.failed.push({ name: e.name, error: String(err?.message ?? err).slice(0, 300) });
      try { log?.(`artifact cleanup delete failed: ${e.name}: ${String(err?.message ?? err).slice(0, 200)}`); } catch { /* optional */ }
    }
  }
  return result;
}

/**
 * Owns the hourly timer and a non-overlapping run. start() also runs one scan immediately; stop() clears the timer.
 */
export function createArtifactCleanupController({ getConfig, manager, audioRuntime, isModelDownloading = () => false, log = () => {}, now = () => Date.now(), setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, intervalMs = CLEANUP_INTERVAL_MS, removeImpl = rm, home = homedir() } = {}) {
  let timer = null; let inFlight = null; let stopped = false;
  let rerunReason = null;
  /** @type {{ promise: Promise<any>, resolve: (v: any) => void } | null} */
  let queued = null;

  async function runOnce(reason) {
    let cfg;
    try { cfg = readConfig(getConfig() ?? {}); } catch (e) { log?.(`artifact cleanup skipped (${reason}): config error: ${String(e?.message ?? e).slice(0, 200)}`); return { enabled: false, skipped: 'config-error', reason }; }
    if (cfg.artifactCleanupEnabled !== true) { log?.(`artifact cleanup skipped (${reason}): disabled`); return { enabled: false, skipped: 'disabled', reason }; }
    let root;
    try { root = String(cfg.outputRoot || process.env.AVU_OUTPUT_ROOT || DEFAULTS.outputRoot); } catch { root = DEFAULTS.outputRoot; }
    try {
      const res = await performArtifactCleanup({ root, retentionDays: cfg.artifactCleanupRetentionDays, now, manager, audioRuntime, isModelDownloading, log, removeImpl, home });
      if (res.skipped) log?.(`artifact cleanup skipped (${reason}): ${res.skipped}`);
      else log?.(`artifact cleanup (${reason}): root=${res.root} removed=${res.removed.length} freed=${res.freedBytes} failed=${res.failed.length} scanned=${res.scanned}`);
      return { enabled: true, reason, ...res };
    } catch (e) {
      log?.(`artifact cleanup refused (${reason}): ${String(e?.message ?? e).slice(0, 300)}`);
      return { enabled: true, skipped: 'error', reason, error: String(e?.message ?? e).slice(0, 300) };
    }
  }

  function runNow(reason = 'manual') {
    if (stopped) return Promise.resolve({ skipped: 'disposed', reason });
    if (!inFlight) {
      let resolveFirst; let rejectFirst;
      const first = new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject; });
      inFlight = (async () => {
        let result;
        try {
          result = await runOnce(reason);
          resolveFirst(result);
          // L-1: a config save while a scan is in flight must not reuse the old retention snapshot.
          // Run exactly one follow-up scan after the current one; additional config saves coalesce into it.
          while (rerunReason) {
            const nextReason = rerunReason; rerunReason = null;
            const waiter = queued; queued = null;
            if (stopped) { result = { skipped: 'disposed', reason: nextReason }; waiter?.resolve(result); continue; }
            result = await runOnce(nextReason);
            waiter?.resolve(result);
          }
          if (queued) { const waiter = queued; queued = null; waiter.resolve({ skipped: stopped ? 'disposed' : 'error', reason: 'queued' }); }
          return result;
        } catch (e) {
          const failure = { enabled: true, skipped: 'error', reason, error: String(e?.message ?? e) };
          rejectFirst(e);
          if (queued) { const waiter = queued; queued = null; waiter.resolve({ ...failure, reason: 'queued' }); }
          return failure;
        } finally { inFlight = null; }
      })();
      return first;
    }
    // Only configuration-triggered calls request a fresh scan; ordinary joins/interval ticks still reuse the active run.
    if (reason === 'config') {
      rerunReason = reason;
      if (!queued) {
        let resolve; const promise = new Promise((res) => { resolve = res; });
        queued = { promise, resolve };
      }
      return queued.promise;
    }
    return inFlight;
  }
  function start() {
    if (stopped || timer != null) return;
    void runNow('startup');
    timer = setIntervalImpl(() => { void runNow('interval'); }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function stop() {
    stopped = true;
    if (timer != null) { try { clearIntervalImpl(timer); } catch { /* ignore */ } timer = null; }
  }
  return { start, stop, runNow };
}
