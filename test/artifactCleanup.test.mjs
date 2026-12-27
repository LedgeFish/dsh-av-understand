import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { DEFAULTS, Config, readConfig } from '../src/config.js';
import { registerSettingsRoutes, API_PREFIX, RESTART_KEYS, CONFIG_KEYS } from '../src/settingsRoutes.js';
import {
  CLEANUP_INTERVAL_MS, CLEANUP_DAY_MS, assertSafeCleanupRoot, latestTaskActivityMs,
  performArtifactCleanup, createArtifactCleanupController,
} from '../src/artifactCleanup.js';

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);
const DAY = CLEANUP_DAY_MS;
const noBusy = { jobs: new Map(), running: false };
const idleAudio = { engine: { status: () => ({ state: 'ready', busy: false }) } };

async function makeRoot() { return mkdtemp(join(tmpdir(), 'avu-cleanup-')); }
async function writeMarker(file, updatedAt) {
  await writeFile(file, JSON.stringify(updatedAt == null ? {} : { updatedAt: new Date(updatedAt).toISOString() }), 'utf8');
}
/** @param {{timelineAt?: number|null, jobAt?: number|null, timelineMtime?: number, jobMtime?: number, omitTimeline?: boolean, omitJob?: boolean, extra?: string}} opts */
async function makeTask(root, name, opts = {}) {
  const dir = join(root, name);
  await mkdir(join(dir, 'video'), { recursive: true });
  await writeFile(join(dir, 'video', 'payload.bin'), 'x'.repeat(64), 'utf8');
  if (!opts.omitTimeline) {
    const f = join(dir, 'timeline.json');
    await writeMarker(f, Object.hasOwn(opts, 'timelineAt') ? opts.timelineAt : null);
    if (opts.timelineMtime) await utimes(f, new Date(opts.timelineMtime), new Date(opts.timelineMtime));
  }
  if (!opts.omitJob) {
    const f = join(dir, 'job.json');
    await writeMarker(f, Object.hasOwn(opts, 'jobAt') ? opts.jobAt : null);
    if (opts.jobMtime) await utimes(f, new Date(opts.jobMtime), new Date(opts.jobMtime));
  }
  if (opts.extra) await writeFile(join(dir, opts.extra), 'extra', 'utf8');
  return dir;
}

test('T3: cleanup defaults are enabled with a 3-day retention, customizable 1-365 and live', () => {
  assert.equal(DEFAULTS.artifactCleanupEnabled, true);
  assert.equal(DEFAULTS.artifactCleanupRetentionDays, 3);
  const defaults = readConfig(Config({}));
  assert.equal(defaults.artifactCleanupEnabled, true);
  assert.equal(defaults.artifactCleanupRetentionDays, 3);
  const custom = readConfig(Config({ artifactCleanupEnabled: false, artifactCleanupRetentionDays: 7 }));
  assert.equal(custom.artifactCleanupEnabled, false);
  assert.equal(custom.artifactCleanupRetentionDays, 7);
  assert.equal(readConfig(Config({ artifactCleanupRetentionDays: 1 })).artifactCleanupRetentionDays, 1);
  assert.equal(readConfig(Config({ artifactCleanupRetentionDays: 365 })).artifactCleanupRetentionDays, 365);
  assert.throws(() => Config({ artifactCleanupRetentionDays: 0 }));
  assert.throws(() => Config({ artifactCleanupRetentionDays: 366 }));
  for (const k of ['artifactCleanupEnabled', 'artifactCleanupRetentionDays']) {
    assert.ok(CONFIG_KEYS.has(k), k + ' is a schema key');
    assert.equal(RESTART_KEYS.includes(k), false, k + ' is live (no restart)');
  }
});

test('T3: unsafe cleanup roots (empty, filesystem root, home, ancestor of home) are refused', async () => {
  assert.throws(() => assertSafeCleanupRoot(''), /为空/);
  assert.throws(() => assertSafeCleanupRoot('   '), /为空/);
  assert.throws(() => assertSafeCleanupRoot(parse(process.cwd()).root), /磁盘根目录/);
  assert.throws(() => assertSafeCleanupRoot(homedir()), /用户主目录/);
  assert.throws(() => assertSafeCleanupRoot(dirname(homedir())), /用户主目录/);
  const root = await makeRoot();
  try { assert.equal(assertSafeCleanupRoot(root), resolve(root)); } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: latest task activity uses timeline.updatedAt else mtime and job.updatedAt else mtime, taking the newer of the two', async () => {
  const root = await makeRoot();
  try {
    const recent = NOW - 2 * DAY, old = NOW - 5 * DAY;
    const mixed = await makeTask(root, 'mixed', { timelineAt: recent, jobAt: old });
    assert.equal(await latestTaskActivityMs(mixed), recent);
    const reverse = await makeTask(root, 'reverse', { timelineAt: old, jobAt: recent });
    assert.equal(await latestTaskActivityMs(reverse), recent);
    const fallback = await makeTask(root, 'fallback', { jobAt: old, timelineMtime: old, jobMtime: old - DAY });
    const fallbackAt = await latestTaskActivityMs(fallback);
    assert.ok(fallbackAt < NOW - 4 * DAY, 'mtime fallback is old');
    const jobOnly = await makeTask(root, 'job-only', { omitTimeline: true, jobAt: recent });
    assert.equal(await latestTaskActivityMs(jobOnly), recent);
    const noMarkers = join(root, 'no-markers'); await mkdir(noMarkers);
    assert.equal(await latestTaskActivityMs(noMarkers), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: stale avu task dirs are deleted; younger, boundary, non-task and reserved dirs are untouched', async () => {
  const root = await makeRoot();
  try {
    const old = await makeTask(root, 'old-task', { timelineAt: NOW - 4 * DAY, jobAt: NOW - 4 * DAY });
    const boundary = await makeTask(root, 'boundary-task', { timelineAt: NOW - 3 * DAY, jobAt: NOW - 3 * DAY });
    const young = await makeTask(root, 'young-task', { timelineAt: NOW - 1 * DAY, jobAt: NOW - 1 * DAY });
    const jobOnly = await makeTask(root, 'job-only-old', { omitTimeline: true, jobAt: NOW - 10 * DAY });
    const nonTask = join(root, 'notes'); await mkdir(nonTask); await writeFile(join(nonTask, 'readme.txt'), 'leave me');
    const reserved = join(root, 'models'); await mkdir(reserved); await writeMarker(join(reserved, 'job.json'), NOW - 30 * DAY); await writeMarker(join(reserved, 'timeline.json'), NOW - 30 * DAY);
    await writeFile(join(root, '.gitkeep'), '', 'utf8');
    await writeFile(join(root, 'user-file.txt'), 'keep', 'utf8');
    const res = await performArtifactCleanup({ root, retentionDays: 3, now: NOW, manager: noBusy, audioRuntime: idleAudio });
    assert.equal(res.skipped, null);
    assert.deepEqual(res.removed.map((r) => r.name).sort(), ['job-only-old', 'old-task']);
    assert.equal(existsSync(old), false);
    assert.equal(existsSync(jobOnly), false);
    assert.equal(existsSync(boundary), true, 'exactly N days old is not older than N days');
    assert.equal(existsSync(young), true);
    assert.equal(existsSync(nonTask), true);
    assert.equal(existsSync(join(reserved, 'job.json')), true, 'models is reserved even if it contains a marker');
    assert.equal(existsSync(join(root, '.gitkeep')), true);
    assert.equal(existsSync(join(root, 'user-file.txt')), true);
    assert.ok(res.freedBytes > 0);
    assert.equal(res.failed.length, 0);
    assert.equal(res.candidates, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: retentionDays is honored (5-day-old task kept at 7 days, removed at 3 days)', async () => {
  const root = await makeRoot();
  try {
    const dir = await makeTask(root, 'five-days', { timelineAt: NOW - 5 * DAY, jobAt: NOW - 5 * DAY });
    const keep = await performArtifactCleanup({ root, retentionDays: 7, now: NOW, manager: noBusy, audioRuntime: idleAudio });
    assert.deepEqual(keep.removed, []);
    assert.equal(existsSync(dir), true);
    const del = await performArtifactCleanup({ root, retentionDays: 3, now: NOW, manager: noBusy, audioRuntime: idleAudio });
    assert.deepEqual(del.removed.map((r) => r.name), ['five-days']);
    assert.equal(existsSync(dir), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: a recent timeline update (e.g. inspect) resets the age even when job.json is old', async () => {
  const root = await makeRoot();
  try {
    const dir = await makeTask(root, 'inspected-old-job', { timelineAt: NOW - 1 * DAY, jobAt: NOW - 20 * DAY });
    const res = await performArtifactCleanup({ root, retentionDays: 3, now: NOW, manager: noBusy, audioRuntime: idleAudio });
    assert.deepEqual(res.removed, []);
    assert.equal(existsSync(dir), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: active jobs, busy ASR and running model downloads skip the whole round', async () => {
  const root = await makeRoot();
  try {
    const dir = await makeTask(root, 'old-task', { timelineAt: NOW - 6 * DAY, jobAt: NOW - 6 * DAY });
    const base = { root, retentionDays: 3, now: NOW, audioRuntime: idleAudio };
    const queued = await performArtifactCleanup({ ...base, manager: { jobs: new Map([['j1', { status: 'queued', dir }]]), running: false } });
    assert.equal(queued.skipped, 'active-job'); assert.equal(existsSync(dir), true);
    const running = await performArtifactCleanup({ ...base, manager: { jobs: new Map([['j2', { status: 'running', dir }]]), running: false } });
    assert.equal(running.skipped, 'active-job'); assert.equal(existsSync(dir), true);
    const managerRunning = await performArtifactCleanup({ ...base, manager: { jobs: new Map(), running: true } });
    assert.equal(managerRunning.skipped, 'active-job'); assert.equal(existsSync(dir), true);
    const audio = await performArtifactCleanup({ ...base, manager: noBusy, audioRuntime: { engine: { status: () => ({ state: 'ready', busy: true }) } } });
    assert.equal(audio.skipped, 'audio-busy'); assert.equal(existsSync(dir), true);
    const download = await performArtifactCleanup({ ...base, manager: noBusy, isModelDownloading: async () => true });
    assert.equal(download.skipped, 'model-download'); assert.equal(existsSync(dir), true);
    const doneJob = await performArtifactCleanup({ ...base, manager: { jobs: new Map([['done', { status: 'coarse_ready', dir }]]), running: false } });
    assert.equal(doneJob.skipped, null);
    assert.deepEqual(doneJob.removed.map((r) => r.name), ['old-task']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: a delete failure is recorded and cleanup continues with the next task', async () => {
  const root = await makeRoot();
  try {
    const good = await makeTask(root, 'good', { timelineAt: NOW - 6 * DAY, jobAt: NOW - 6 * DAY });
    const bad = await makeTask(root, 'bad', { timelineAt: NOW - 6 * DAY, jobAt: NOW - 6 * DAY });
    const logs = [];
    const removeImpl = async (dir, opts) => { if (dir.endsWith('bad')) throw new Error('simulated locked dir'); return rm(dir, opts); };
    const res = await performArtifactCleanup({ root, retentionDays: 3, now: NOW, manager: noBusy, audioRuntime: idleAudio, removeImpl, log: (m) => logs.push(m) });
    assert.deepEqual(res.removed.map((r) => r.name), ['good']);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].name, 'bad');
    assert.match(res.failed[0].error, /simulated locked dir/);
    assert.equal(existsSync(good), false);
    assert.equal(existsSync(bad), true);
    assert.match(logs.join('\n'), /delete failed: bad/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: symlinks/junctions pointing outside outputRoot are skipped and their targets survive', async (t) => {
  const root = await makeRoot(); const outside = await makeRoot();
  try {
    await makeTask(outside, 'outside-task', { timelineAt: NOW - 9 * DAY, jobAt: NOW - 9 * DAY });
    const link = join(root, 'linked-task');
    try { await (await import('node:fs/promises')).symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (e) { t.skip('symlink/junction creation not permitted here: ' + String(e?.code || e?.message)); return; }
    const res = await performArtifactCleanup({ root, retentionDays: 3, now: NOW, manager: noBusy, audioRuntime: idleAudio });
    assert.deepEqual(res.removed, []);
    assert.equal(existsSync(link), true);
    assert.equal(existsSync(join(outside, 'outside-task', 'timeline.json')), true, 'outside target must not be deleted');
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('T3: controller scans at startup, schedules hourly with unref, reuses one in-flight run, and stops cleanly', async () => {
  const root = await makeRoot();
  try {
    const old = await makeTask(root, 'old-task', { timelineAt: NOW - 6 * DAY, jobAt: NOW - 6 * DAY });
    const young = await makeTask(root, 'young-task', { timelineAt: NOW - 1 * DAY, jobAt: NOW - 1 * DAY });
    const config = { artifactCleanupEnabled: true, artifactCleanupRetentionDays: 3, outputRoot: root };
    const logs = []; let intervalFn = null; let intervalMs = null; let timer = null; let cleared = null;
    const fakeTimer = { id: 'timer-1', unref() { this.unrefCalled = true; } };
    const controller = createArtifactCleanupController({
      getConfig: () => config, manager: noBusy, audioRuntime: idleAudio, now: () => NOW,
      log: (m) => logs.push(String(m)),
      setIntervalImpl: (fn, ms) => { intervalFn = fn; intervalMs = ms; timer = fakeTimer; return fakeTimer; },
      clearIntervalImpl: (id) => { cleared = id; },
    });
    controller.start();
    assert.equal(intervalMs, CLEANUP_INTERVAL_MS);
    assert.equal(fakeTimer.unrefCalled, true);
    assert.equal(typeof intervalFn, 'function');
    const started = await controller.runNow('startup');
    assert.equal(started.skipped, null);
    assert.deepEqual(started.removed.map((r) => r.name), ['old-task']);
    assert.equal(existsSync(old), false);
    assert.equal(existsSync(young), true);
    assert.match(logs.join('\n'), /artifact cleanup \(startup\): .*removed=1/);
    config.artifactCleanupEnabled = false;
    const disabled = await controller.runNow('manual');
    assert.equal(disabled.skipped, 'disabled');
    assert.equal(disabled.enabled, false);
    assert.equal(existsSync(young), true);
    config.artifactCleanupEnabled = true; config.artifactCleanupRetentionDays = 30;
    intervalFn();
    const intervalResult = await controller.runNow('interval');
    assert.equal(intervalResult.reason, 'interval');
    assert.equal(existsSync(young), true, '30-day retention keeps the young task');
    controller.stop();
    assert.equal(cleared, fakeTimer);
    const afterStop = await controller.runNow('after-stop');
    assert.equal(afterStop.skipped, 'disposed');
    controller.start();
    assert.equal(cleared, fakeTimer, 'start after stop is ignored');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('T3: cleanup controller refuses unsafe roots and reports config errors without throwing', async () => {
  const logs = [];
  const controller = createArtifactCleanupController({
    getConfig: () => ({ artifactCleanupEnabled: true, artifactCleanupRetentionDays: 3, outputRoot: parse(process.cwd()).root }),
    manager: noBusy, audioRuntime: idleAudio, log: (m) => logs.push(String(m)), now: () => NOW,
  });
  const res = await controller.runNow('startup');
  assert.equal(res.skipped, 'error');
  assert.match(res.error, /磁盘根目录/);
  assert.match(logs.join('\n'), /refused/);
  const broken = createArtifactCleanupController({ getConfig: () => { throw new Error('bad config'); }, manager: noBusy, audioRuntime: idleAudio });
  const failed = await broken.runNow('manual');
  assert.equal(failed.skipped, 'config-error');
});

test('T3 route: GET/PUT config exposes cleanup settings as live values and saving them triggers the cleanup callback', async () => {
  const state = { raw: {}, updated: null, editCalls: 0 };
  const inherited = readConfig(Config({}));
  state.editor = { async edit(entry, fn) { state.editCalls += 1; const next = fn({ ...state.raw }, inherited); state.raw = next; state.updated = next; return readConfig(next); } };
  let route = null;
  const ctx = {
    fiber: { entry: { id: 'include:av-understand' } },
    get(name) { return name === 'configEditor' ? state.editor : null; },
    effect(fn) { return fn(); },
    webServer: { register(def) { route = def; return () => {}; } },
  };
  const calls = [];
  const api = registerSettingsRoutes(ctx, {
    getConfig: () => readConfig(state.raw),
    manager: { jobs: new Map() },
    audioRuntime: { engine: { status: () => ({ state: 'ready', busy: false }) } },
    version: '0.15.1', log: () => {},
    onConfigSaved: (keys, config) => { calls.push({ keys: [...keys], config }); },
  });
  assert.equal(typeof api?.isDownloading, 'function'); assert.equal(api.isDownloading(), false);
  const invoke = (method, path, body) => new Promise((resolvePromise, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = { method, url: API_PREFIX + path, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; } };
    const res = { statusCode: 200, headersSent: false, writableEnded: false, setHeader() {}, end(text) { let json = null; try { json = JSON.parse(text || ''); } catch { /* ignore */ } resolvePromise({ status: res.statusCode, text: text || '', json }); } };
    route.handler(req, res).catch(reject);
  });
  const got = await invoke('GET', '/config');
  assert.equal(got.json.config.artifactCleanupEnabled, true);
  assert.equal(got.json.config.artifactCleanupRetentionDays, 3);
  assert.ok(!got.json.restartKeys.includes('artifactCleanupEnabled'));
  assert.ok(!got.json.restartKeys.includes('artifactCleanupRetentionDays'));
  const put = await invoke('PUT', '/config', { artifactCleanupEnabled: false, artifactCleanupRetentionDays: 7 });
  assert.equal(put.status, 200);
  assert.equal(put.json.restart, false);
  assert.equal(state.editCalls, 1);
  assert.equal(state.updated.artifactCleanupEnabled, false);
  assert.equal(state.updated.artifactCleanupRetentionDays, 7);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].keys.sort(), ['artifactCleanupEnabled', 'artifactCleanupRetentionDays']);
  assert.equal(calls[0].config.artifactCleanupRetentionDays, 7);
});

test('T3 wiring: index.js creates the controller, starts it, stops it on unload, and passes the model-download busy check', async () => {
  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ createArtifactCleanupController \} from '\.\/src\/artifactCleanup\.js'/);
  assert.match(src, /isModelDownloading: settingsApi\?\.isDownloading/);
  assert.match(src, /cleanup\.start\(\)/);
  assert.match(src, /cleanup\.stop\(\)/);
  assert.match(src, /onConfigSaved: \(keys\) => \{[\s\S]{0,220}cleanup\.runNow\('config'\)/);
});
