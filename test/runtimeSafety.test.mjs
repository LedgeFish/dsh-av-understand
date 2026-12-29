import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn as nodeSpawn } from 'node:child_process';
import { probeMedia, decodeToWav } from '../src/stt/host/ffmpeg.js';
import { launchOwnBrowser } from '../src/browser.js';
import { JobManager } from '../src/jobs.js';
import { performArtifactCleanup, createArtifactCleanupController } from '../src/artifactCleanup.js';
import { runAudioOnly, runCoarse } from '../src/analyze.js';

function hangingSpawn() {
  const state = { kills: 0 };
  const spawn = () => ({ stdout: undefined, stderr: undefined, done: new Promise(() => {}), terminate() { state.kills += 1; } });
  return { spawn, state };
}

test('H-1: ffmpeg probe/decode time out or abort, kill the child, and remove partial output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-fftimeout-'));
  try {
    const input = join(dir, 'in.mp4'); const out = join(dir, 'audio.wav');
    await writeFile(input, 'x');
    const probe = hangingSpawn();
    const t0 = Date.now();
    await assert.rejects(probeMedia('ffmpeg', input, probe.spawn, { timeoutMs: 40 }), (e) => e.code === 'env/ffmpeg-timeout');
    assert.equal(probe.state.kills, 1, 'probe timeout must kill its child');
    assert.ok(Date.now() - t0 < 1500, 'probe timeout must settle promptly');
    const probeAbort = hangingSpawn(); const ac = new AbortController();
    const pending = probeMedia('ffmpeg', input, probeAbort.spawn, { signal: ac.signal, timeoutMs: 5000 });
    setTimeout(() => ac.abort(), 25);
    await assert.rejects(pending, (e) => e.code === 'job/cancelled');
    assert.equal(probeAbort.state.kills, 1, 'probe abort must kill its child');
    const decode = hangingSpawn();
    await assert.rejects(decodeToWav('ffmpeg', input, out, { spawn: decode.spawn, timeoutMs: 40 }), (e) => e.code === 'env/decode-timeout');
    assert.equal(decode.state.kills, 1, 'decode timeout must kill its child');
    assert.equal(await stat(out).then(() => true, () => false), false, 'partial wav must be removed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('H-2: browser spawn ENOENT rejects with browser_unavailable and does not raise an uncaught error', async () => {
  const missing = join(tmpdir(), `avu-definitely-missing-browser-${process.pid}-${Date.now()}.exe`);
  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  try {
    await assert.rejects(launchOwnBrowser({ browserPath: missing }, {
      spawn: nodeSpawn, find: () => missing, readPort: () => 0, alive: async () => false,
      sleep: () => sleep(10), mkdir: async () => {}, launchTimeoutMs: 2000,
    }), (e) => e.code === 'browser_unavailable' && /启动失败/.test(e.message));
    await sleep(80);
    assert.equal(uncaught, null, 'async ChildProcess error must be handled, not crash the process');
  } finally { process.off('uncaughtException', onUncaught); }
});

test('H-2: browser launch timeout kills the detached child and rejects', async () => {
  let kills = 0; let unrefs = 0; let errorHandler = null;
  const child = { exitCode: null, signalCode: null, on(ev, fn) { if (ev === 'error') errorHandler = fn; }, unref() { unrefs += 1; }, kill() { kills += 1; } };
  let ticks = 0; const now = () => { ticks += 1; return ticks * 100; };
  await assert.rejects(launchOwnBrowser({ browserPath: 'fake-browser' }, {
    spawn: () => child, find: () => 'fake-browser', readPort: () => 0, alive: async () => false,
    sleep: async () => {}, mkdir: async () => {}, now, launchTimeoutMs: 50,
  }), (e) => e.code === 'browser_unavailable' && /超时/.test(e.message));
  assert.equal(kills, 1, 'timeout must kill the spawned browser');
  assert.equal(unrefs, 1);
  assert.equal(typeof errorHandler, 'function', 'error listener must be attached');
});

test('M-1: JobManager persist failure rolls back job/controller/dir and does not block cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-jobz-'));
  try {
    const out = join(root, 'out'); const input = join(root, 'sample.mp4'); await writeFile(input, 'x');
    const manager = new JobManager({ outputRoot: out }); await manager.init();
    manager.persist = async () => { throw new Error('simulated disk full at initial persist'); };
    await assert.rejects(manager.submit(input), /simulated disk full/);
    assert.equal(manager.jobs.size, 0, 'no zombie job may remain');
    assert.equal(manager.queue.length, 0);
    assert.equal(manager.controllers.size, 0);
    assert.equal(manager.running, false);
    assert.deepEqual(await readdir(out), [], 'the just-created job folder must be removed');
    const res = await performArtifactCleanup({ root: out, retentionDays: 3, manager, audioRuntime: null, isModelDownloading: async () => false });
    assert.equal(res.skipped, null, 'cleanup must not be blocked by a failed submit');
    assert.equal(res.removed.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('H-1: a timed-out job fails, releases the serial queue, and does not block cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-jobtimeout-'));
  try {
    const out = join(root, 'out'); const input = join(root, 'sample.mp4'); await writeFile(input, 'x');
    const manager = new JobManager({ outputRoot: out }); await manager.init();
    let calls = 0;
    manager.onJob = async (job) => {
      calls += 1;
      if (calls === 1) { const e = new Error('local engine request timed out'); e.code = 'engine/request-timeout'; throw e; }
      await manager.setStage(job, 'done');
    };
    const first = await manager.submit(input); const second = await manager.submit(input);
    for (let i = 0; i < 500 && (first.status !== 'failed' || second.status !== 'coarse_ready' || manager.running); i += 1) await sleep(10);
    assert.equal(first.status, 'failed');
    assert.match(first.reason, /timed out/);
    assert.equal(second.status, 'coarse_ready', 'the next queued job must continue');
    assert.equal(calls, 2);
    assert.equal(manager.running, false);
    const res = await performArtifactCleanup({ root: out, retentionDays: 3, manager, audioRuntime: null, isModelDownloading: async () => false });
    assert.equal(res.skipped, null, 'a failed timed-out job must not block cleanup');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('H-1 / maps: JobManager passes a signal to onJob, clears controllers, and prunes old terminal jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-jobprune-'));
  try {
    const out = join(root, 'out'); const input = join(root, 'sample.mp4'); await writeFile(input, 'x');
    const manager = new JobManager({ outputRoot: out, maxFinishedJobs: 2 }); await manager.init();
    const signals = [];
    manager.onJob = async (job, { signal } = {}) => { signals.push(signal); await manager.setStage(job, 'done'); };
    for (let i = 0; i < 4; i += 1) await manager.submit(input);
    for (let i = 0; i < 500 && (manager.running || manager.queue.length > 0); i += 1) await sleep(10);
    assert.equal(signals.length, 4);
    assert.ok(signals.every((s) => s instanceof AbortSignal), 'each job gets an AbortSignal');
    assert.ok(manager.jobs.size <= 2, 'terminal jobs are bounded');
    assert.equal(manager.controllers.size, 0, 'per-job controllers are cleaned up');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('L-1: a config save during an in-flight cleanup reruns after it with the new retention', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-clrace-'));
  try {
    const iso = (d) => new Date(Date.now() - d * 86400000).toISOString();
    for (const [name, days] of [['eight-days', 8], ['five-days', 5]]) {
      const d = join(root, name); await mkdir(d); await writeFile(join(d, 'timeline.json'), JSON.stringify({ updatedAt: iso(days) }));
    }
    const cfg = { artifactCleanupEnabled: true, outputRoot: root, artifactCleanupRetentionDays: 7 };
    const logs = [];
    const ctrl = createArtifactCleanupController({
      getConfig: () => cfg, manager: { jobs: new Map(), running: false }, audioRuntime: null,
      isModelDownloading: async () => false, log: (m) => logs.push(String(m)),
      removeImpl: async (...args) => { await sleep(120); return rm(...args); },
    });
    try {
      const p1 = ctrl.runNow('startup');
      await sleep(30);
      cfg.artifactCleanupRetentionDays = 3;
      const p2 = ctrl.runNow('config');
      assert.notEqual(p1, p2, 'config save must schedule a fresh scan instead of reusing the old promise');
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.deepEqual(r1.removed.map((x) => x.name), ['eight-days']);
      assert.deepEqual(r2.removed.map((x) => x.name), ['five-days']);
      assert.equal(r2.reason, 'config');
      assert.deepEqual(await readdir(root), []);
      assert.ok(logs.some((l) => /cleanup \(config\)/.test(l)));
    } finally { ctrl.stop(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('H-1: analysis entry honors an aborted signal before stage work', async () => {
  const ac = new AbortController(); ac.abort(new Error('cancelled by test'));
  let staged = false;
  const manager = { setStage: async () => { staged = true; }, log: async () => {} };
  await assert.rejects(runCoarse({ id: 'j', input: 'x', dir: 'x' }, { ctx: {}, config: {}, manager, audio: null, signal: ac.signal }), /cancelled by test/);
  assert.equal(staged, false);
});

test('H-1: audio-only transcription receives the job signal and marks audio failure; both transcribe call sites forward it', async () => {
  const ac = new AbortController(); let seen = null;
  const transcribe = async (args) => { seen = args.signal; throw Object.assign(new Error('cancelled'), { code: 'job/cancelled' }); };
  const job = { id: 'j', input: 'x', dir: 'd', inputName: 'x' };
  const manager = { log: async () => {}, setStage: async () => {}, writeTimeline: async () => {} };
  await assert.rejects(runAudioOnly(job, { config: {}, manager, audioRuntime: {}, media: { durationSeconds: 1, container: 'wav', audioCodec: 'pcm_s16le' }, cloudSecrets: null, signal: ac.signal, transcribe }), (e) => e.code === 'job/cancelled');
  assert.equal(seen, ac.signal);
  assert.equal(job.failedStage, 'audio');
  const src = await readFile(new URL('../src/analyze.js', import.meta.url), 'utf8');
  assert.equal((src.match(/cloudSecrets, signal(?:, platformMeta)?, onLog/g) || []).length, 2, 'audio-only and video audio transcribe calls must forward signal');
  assert.match(src, /probeMedia\(ffmpeg, job\.input, \{ signal, timeoutMs: AUDIO_TIMEOUTS\.probeMs \}\)/);
});
