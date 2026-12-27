import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EngineClient } from '../src/stt/host/engine.js';
import { nodeSpawnFn } from '../src/stt/host/process.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-worker-no-reply.mjs', import.meta.url));
const FIXTURE_DIR = dirname(FIXTURE);

function makeEngine(overrides = {}) {
  let spawned = 0;
  const engine = new EngineClient({
    spawn: (argv, options) => { spawned += 1; return nodeSpawnFn([process.execPath, FIXTURE], options); },
    workerPath: FIXTURE, cwd: FIXTURE_DIR, idleMs: 60_000, ...overrides,
  });
  return { engine, spawned: () => spawned };
}

async function waitBusy(engine, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const st = engine.status();
    if (st.state === 'ready' && st.busy) return;
    if (Date.now() >= deadline) throw new Error('engine did not become busy in time');
    await sleep(10);
  }
}

test('H-1: EngineClient timeoutMs rejects a no-reply worker, stops it, and respawns for the next request', async () => {
  const { engine, spawned } = makeEngine({ requestTimeoutMs: 60_000 });
  try {
    await engine.ensure();
    const t0 = Date.now();
    await assert.rejects(engine.request('/asr', { wavPath: 'x.wav', units: [] }, { timeoutMs: 120 }), (e) => e.code === 'engine/request-timeout');
    assert.ok(Date.now() - t0 < 3000, 'request must settle promptly, not wait for the hung worker');
    await sleep(50);
    assert.notEqual(engine.status().state, 'ready', 'timed-out worker must be recycled');
    assert.equal(engine.status().busy, undefined, 'no busy flag once stopped');
    await assert.rejects(engine.request('/asr', { wavPath: 'x.wav', units: [] }, { timeoutMs: 120 }), (e) => e.code === 'engine/request-timeout');
    assert.equal(spawned(), 2, 'next request must lazily start a fresh worker');
  } finally { await engine.stop(); }
});

test('H-1: EngineClient has a default request timeout (constructor option) and settles a hung /vad request', async () => {
  const { engine } = makeEngine({ requestTimeoutMs: 100 });
  try {
    await engine.ensure();
    const t0 = Date.now();
    await assert.rejects(engine.request('/vad', { wavPath: 'x.wav' }), (e) => e.code === 'engine/request-timeout');
    assert.ok(Date.now() - t0 < 2000);
    await sleep(50);
    assert.notEqual(engine.status().state, 'ready');
  } finally { await engine.stop(); }
});

test('H-1: EngineClient cancellation rejects /vad and /asr and recycles the worker (same as /diarize)', async () => {
  for (const path of ['/vad', '/asr']) {
    const { engine } = makeEngine({ requestTimeoutMs: 60_000 });
    try {
      const ac = new AbortController();
      const pending = engine.request(path, { wavPath: 'x.wav', units: [] }, { signal: ac.signal });
      await waitBusy(engine);
      ac.abort();
      await assert.rejects(pending, (e) => e.code === 'job/cancelled');
      await sleep(50);
      assert.notEqual(engine.status().state, 'ready', path + ' must stop the worker on cancellation');
      assert.equal(engine.status().busy, undefined);
    } finally { await engine.stop(); }
  }
});
