import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSettingsRoutes, API_PREFIX, CONFIG_KEYS, RESTART_KEYS, AUDIO_MODELS, mergeConfig } from '../src/settingsRoutes.js';
import { VISUAL_MODELS, visualModelDir } from '../src/visualModels.js';
import { AUDIO_ENGINES } from '../src/audio.js';
import { Config, readConfig } from '../src/config.js';
import { catalogEntry } from '../src/stt/shared/models.js';

function makeState(overrides = {}) {
  const state = {
    raw: { ...(overrides.raw || {}) },
    updated: null,
    editCalls: 0,
    manager: { jobs: new Map() },
    audioRuntime: { engine: { status: () => ({ state: 'ready', busy: overrides.busy === true }) } },
    fetch: null,
    visualModels: null,
  };
  const inherited = readConfig(Config({}));
  state.editor = {
    async edit(entry, fn) {
      state.editCalls += 1;
      state.lastEntry = entry;
      const next = fn({ ...state.raw }, inherited);
      state.raw = next; state.updated = next;
      return readConfig(next);
    },
  };
  return state;
}

function setup(state) {
  let route = null;
  const ctx = {
    fiber: { entry: { id: 'include:av-understand' } },
    get(name) { return name === 'configEditor' ? state.editor : null; },
    effect(fn) { const d = fn(); return d; },
    webServer: { register(def) { route = def; return () => {}; } },
  };
  registerSettingsRoutes(ctx, { getConfig: () => readConfig(state.raw), manager: state.manager, audioRuntime: state.audioRuntime, version: '0.9.0', log: () => {}, fetch: state.fetch || undefined, visualModels: state.visualModels || undefined });
  assert.ok(route, 'route registered');
  return route;
}

function invoke(route, method, path, body) {
  return new Promise((resolve, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const req = { method, url: API_PREFIX + path, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; } };
    const res = {
      statusCode: 200, headersSent: false, writableEnded: false,
      setHeader() {},
      end(text) {
        res.writableEnded = true;
        let json = null; try { json = JSON.parse(text || ''); } catch { /* not json */ }
        resolve({ status: res.statusCode, text: text || '', json });
      },
    };
    route.handler(req, res).catch(reject);
  });
}

test('S4.2 metadata: routes, config keys, model catalog coverage, mergeConfig semantics', () => {
  const schemaKeys = Object.keys(Config.dict);
  assert.deepEqual([...CONFIG_KEYS].sort(), [...schemaKeys].sort());
  for (const k of RESTART_KEYS) assert.ok(CONFIG_KEYS.has(k), k + ' is a schema key');
  assert.equal(AUDIO_MODELS.length, 4);
  for (const m of AUDIO_MODELS) {
    assert.doesNotThrow(() => catalogEntry(m.kind, m.id), m.kind + '/' + m.id + ' must be in the vendored catalog');
    for (const e of m.engines) assert.ok(AUDIO_ENGINES.includes(e));
  }
  assert.equal(AUDIO_MODELS.filter((m) => m.required === true).length, 1);
  assert.equal(AUDIO_MODELS.find((m) => m.required).kind, 'vad');
  assert.equal(VISUAL_MODELS.length, 2);
  assert.deepEqual(VISUAL_MODELS.map((m) => m.id), ['lnn', 'trnn']);
  for (const m of VISUAL_MODELS) {
    assert.equal(m.kind, 'visual');
    assert.ok(m.label && m.purpose);
    assert.ok(m.sizeBytes > 0);
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
    assert.match(m.url, /^https:\/\/raw\.githubusercontent\.com\/SAOS-3624\/dsh-video-storyboard\/[0-9a-f]{40}\/src\/storyboard\//);
    assert.ok(m.url.endsWith('/' + m.file));
    assert.equal(Object.hasOwn(m, 'installed'), false);
  }
  const merged = mergeConfig({ a: 1, nested: { x: 1, y: 2 }, gone: 1 }, { nested: { z: 3 } }, { gone: null, nested: { y: null, w: 4 }, a: 5 });
  assert.deepEqual(merged, { a: 5, nested: { z: 3, x: 1, w: 4 } });
});

test('S4.2 config API: GET returns effective values/defaults; PUT saves through configEditor and validates', async () => {
  const state = makeState(); const route = setup(state);
  const tmpRoots = await mkdtemp(join(tmpdir(), 'avu-cfg-roots-'));
  assert.equal(route.kind, 'prefix'); assert.equal(route.path, API_PREFIX);
  const got = await invoke(route, 'GET', '/config');
  assert.equal(got.status, 200);
  const pkgVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(got.json.version, pkgVersion, 'version is read from package.json at request time');
  assert.equal(got.json.config.audioEngine, 'sensevoice');
  assert.equal(got.json.defaults.audioEngine, 'sensevoice');
  assert.deepEqual(got.json.engines, ['sensevoice', 'paraformer']);
  assert.ok(got.json.restartKeys.includes('audioDataRoot'));
  assert.ok(!got.json.restartKeys.includes('audioEngine'));
  // volatile field: saved, no restart flagged, effective on the next GET
  const put1 = await invoke(route, 'PUT', '/config', { audioEngine: 'paraformer', audioMaxThreads: 8 });
  assert.equal(put1.status, 200); assert.equal(put1.json.ok, true); assert.equal(put1.json.restart, false);
  assert.equal(state.editCalls, 1); assert.equal(state.lastEntry.id, 'include:av-understand');
  assert.equal(state.updated.audioEngine, 'paraformer'); assert.equal(state.updated.audioMaxThreads, 8);
  const got2 = await invoke(route, 'GET', '/config');
  assert.equal(got2.json.config.audioEngine, 'paraformer'); assert.equal(got2.json.config.audioMaxThreads, 8);
  // ordinary/infrastructure field: restart flagged
  state.raw.outputRoot = join(tmpRoots, 'old-root');
  const newOutRoot = join(tmpRoots, 'new-root');
  const put2 = await invoke(route, 'PUT', '/config', { outputRoot: newOutRoot });
  assert.equal(put2.status, 200); assert.equal(put2.json.restart, true);
  assert.equal(put2.json.config.outputRoot, newOutRoot); assert.equal(put2.json.migration.moved.length, 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(state.updated.outputRoot, newOutRoot);
  // unknown key rejected before editing
  const before = state.editCalls;
  const bad = await invoke(route, 'PUT', '/config', { bogusKey: 1 });
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /未知配置项/); assert.equal(state.editCalls, before);
  // schema-invalid value rejected with 400 and nothing stored
  const rawBefore = JSON.stringify(state.raw);
  const invalid = await invoke(route, 'PUT', '/config', { audioMaxThreads: 999 });
  assert.equal(invalid.status, 400); assert.ok(invalid.json.error.message.length > 0);
  assert.equal(JSON.stringify(state.raw), rawBefore);
  // invalid JSON body and oversized body guards
  const badJson = await invoke(route, 'PUT', '/config', '{not json');
  assert.equal(badJson.status, 400);
  const huge = await invoke(route, 'PUT', '/config', { audioEngine: 'x'.repeat(70000) });
  assert.equal(huge.status, 413);
  // unknown API path
  const missing = await invoke(route, 'GET', '/nope');
  assert.equal(missing.status, 404);
  await rm(tmpRoots, { recursive: true, force: true });
});

test('S4.2 models API: status list, current-engine/required/active-job cleanup guards, install task errors', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avu-settings-test-'));
  try {
    const state = makeState({ raw: { audioDataRoot: dataRoot } }); const route = setup(state);
    const list = await invoke(route, 'GET', '/models');
    assert.equal(list.status, 200);
    assert.equal(list.json.engine, 'sensevoice');
    assert.equal(list.json.models.length, 4);
    assert.equal(list.json.modelsRoot, join(dataRoot, 'models'));
    assert.equal(list.json.builtin, undefined);
    assert.equal(list.json.visual.root, join(dataRoot, 'models', 'visual'));
    assert.equal(list.json.visual.root, visualModelDir({ audioDataRoot: dataRoot }));
    assert.equal(list.json.visual.models.length, 2);
    for (const m of list.json.visual.models) {
      assert.equal(m.kind, 'visual');
      assert.equal(m.installed, false);
      assert.equal(m.removable, false);
      assert.ok(m.label && m.purpose && m.file);
      assert.ok(m.sizeBytes > 0);
      assert.match(m.sha256, /^[0-9a-f]{64}$/);
      assert.equal(m.url, VISUAL_MODELS.find((x) => x.id === m.id).url);
    }
    assert.equal(list.json.visual.models.find((m) => m.id === 'lnn').usedByCurrent, true);
    assert.equal(list.json.videoJobs, 0);
    assert.equal(list.json.busy, false); assert.equal(list.json.activeJobs, 0);
    const by = Object.fromEntries(list.json.models.map((m) => [m.kind + '/' + m.id, m]));
    const vad = by['vad/silero']; assert.equal(vad.required, true); assert.equal(vad.usedByCurrent, true); assert.equal(vad.removable, false);
    const sv = by['sensevoice/small']; assert.equal(sv.usedByCurrent, true); assert.equal(sv.removable, false);
    assert.equal(by['paraformer/zh-2023-09-14'].usedByCurrent, false); assert.equal(by['paraformer/zh-2023-09-14'].removable, true);
    assert.equal(by['punctuation/ct-transformer-zh-en-2024-04-12'].removable, true);
    for (const m of list.json.models) assert.ok(m.sizeBytes > 0 && m.label && m.purpose);
    // guards that must fire before touching files
    const required = await invoke(route, 'POST', '/models/remove', { kind: 'vad', id: 'silero' });
    assert.equal(required.status, 409); assert.match(required.json.error.message, /必需模型/);
    const current = await invoke(route, 'POST', '/models/remove', { kind: 'sensevoice', id: 'small' });
    assert.equal(current.status, 409); assert.match(current.json.error.message, /当前默认引擎/);
    const unknown = await invoke(route, 'POST', '/models/remove', { kind: 'nope', id: 'x' });
    assert.equal(unknown.status, 400); assert.match(unknown.json.error.message, /未知音频模型/);
    // engine busy guard (paraformer not required by the current sensevoice engine)
    state.audioRuntime.engine.status = () => ({ state: 'ready', busy: true });
    const busy = await invoke(route, 'POST', '/models/remove', { kind: 'paraformer', id: 'zh-2023-09-14' });
    assert.equal(busy.status, 409); assert.match(busy.json.error.message, /音频转写正在进行/);
    state.audioRuntime.engine.status = () => ({ state: 'ready', busy: false });
    // active job guard (even before the not-installed check)
    state.manager.jobs.set('j1', { status: 'running', wantAudio: true });
    const withJob = await invoke(route, 'GET', '/models');
    assert.equal(withJob.json.activeJobs, 1);
    assert.equal(withJob.json.models.find((m) => m.kind === 'paraformer').removable, false);
    const jobGuard = await invoke(route, 'POST', '/models/remove', { kind: 'paraformer', id: 'zh-2023-09-14' });
    assert.equal(jobGuard.status, 409); assert.match(jobGuard.json.error.message, /等待或使用音频模型/);
    state.manager.jobs.clear();
    // not installed
    const notInstalled = await invoke(route, 'POST', '/models/remove', { kind: 'paraformer', id: 'zh-2023-09-14' });
    assert.equal(notInstalled.status, 409); assert.match(notInstalled.json.error.message, /未安装/);
    // install validation + unknown task
    const badInstall = await invoke(route, 'POST', '/models/install', { kind: 'nope', id: 'x' });
    assert.equal(badInstall.status, 400);
    const noTask = await invoke(route, 'GET', '/models/install/install-missing');
    assert.equal(noTask.status, 404);
    // switching the engine changes usedByCurrent/removable in the list
    state.raw.audioEngine = 'paraformer';
    const list2 = await invoke(route, 'GET', '/models');
    const by2 = Object.fromEntries(list2.json.models.map((m) => [m.kind + '/' + m.id, m]));
    assert.equal(by2['sensevoice/small'].removable, true);
    assert.equal(by2['paraformer/zh-2023-09-14'].removable, false);
    assert.equal(by2['punctuation/ct-transformer-zh-en-2024-04-12'].removable, false);
  } finally { await rm(dataRoot, { recursive: true, force: true }); }
});

test('S4.4 visual model API: download, sha256 verify, retry after failure, cleanup guards, reload-consistent status', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avu-visual-api-'));
  try {
    const good = Buffer.from('{"fake":"visual-model"}\n'.repeat(30));
    const goodSha = createHash('sha256').update(good).digest('hex');
    const retryBytes = Buffer.from('{"fake":"retry-model"}\n'.repeat(25));
    const retrySha = createHash('sha256').update(retryBytes).digest('hex');
    const fake = [
      { kind: 'visual', id: 'lnn', file: 'lnn-model.json', label: 'LNN 测试模型', purpose: '测试', sizeBytes: good.length, sha256: goodSha, url: 'https://example.invalid/lnn-model.json' },
      { kind: 'visual', id: 'trnn', file: 'trnn-model.json', label: 'TRNN 测试模型', purpose: '测试', sizeBytes: retryBytes.length, sha256: '0'.repeat(64), url: 'https://example.invalid/trnn-model.json' },
    ];
    const state = makeState({ raw: { audioDataRoot: dataRoot } });
    state.visualModels = fake;
    let trnnMode = 'bad';
    state.fetch = async (url) => {
      if (String(url).includes('trnn')) {
        if (trnnMode === 'bad') return new Response(retryBytes, { status: 200, headers: { 'content-length': String(retryBytes.length) } });
        return new Response(retryBytes, { status: 200, headers: { 'content-length': String(retryBytes.length) } });
      }
      return new Response(good, { status: 200, headers: { 'content-length': String(good.length) } });
    };
    const route = setup(state);
    const pollTask = async (taskId) => {
      for (let i = 0; i < 300; i++) {
        const t = await invoke(route, 'GET', '/models/install/' + taskId);
        if (!t.json || t.json.state !== 'running') return t;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('install task did not finish');
    };
    // --- LNN: download, verify, list, clean
    const started = await invoke(route, 'POST', '/models/install', { kind: 'visual', id: 'lnn' });
    assert.equal(started.status, 202); assert.ok(started.json.taskId);
    const doneTask = await pollTask(started.json.taskId);
    assert.equal(doneTask.status, 200); assert.equal(doneTask.json.state, 'done'); assert.equal(doneTask.json.bytes, good.length);
    const lnnPath = join(dataRoot, 'models', 'visual', 'lnn-model.json');
    assert.ok(existsSync(lnnPath));
    assert.equal(createHash('sha256').update(await readFile(lnnPath)).digest('hex'), goodSha);
    const listed = await invoke(route, 'GET', '/models');
    const lnn = listed.json.visual.models.find((m) => m.id === 'lnn');
    assert.equal(lnn.installed, true); assert.equal(lnn.corrupt, false); assert.equal(lnn.installedBytes, good.length);
    assert.equal(lnn.removable, true); assert.equal(lnn.install.state, 'done');
    // --- TRNN: sha256 mismatch fails, no target file, task reports failed
    const trnnBad = await invoke(route, 'POST', '/models/install', { kind: 'visual', id: 'trnn' });
    assert.equal(trnnBad.status, 202);
    const failedTask = await pollTask(trnnBad.json.taskId);
    assert.equal(failedTask.json.state, 'failed');
    assert.match(failedTask.json.error, /sha256 mismatch|校验/i);
    assert.equal(existsSync(join(dataRoot, 'models', 'visual', 'trnn-model.json')), false);
    assert.equal(existsSync(join(dataRoot, 'models', 'visual', 'trnn-model.json.part')), false);
    const listedFail = await invoke(route, 'GET', '/models');
    const trnn1 = listedFail.json.visual.models.find((m) => m.id === 'trnn');
    assert.equal(trnn1.installed, false); assert.equal(trnn1.install.state, 'failed'); assert.ok(trnn1.install.error);
    // --- retry after fixing the expected hash/size (same object is re-read on every request)
    fake[1].sha256 = retrySha; fake[1].sizeBytes = retryBytes.length;
    const trnnRetry = await invoke(route, 'POST', '/models/install', { kind: 'visual', id: 'trnn' });
    assert.equal(trnnRetry.status, 202);
    const retryTask = await pollTask(trnnRetry.json.taskId);
    assert.equal(retryTask.json.state, 'done');
    assert.equal(createHash('sha256').update(await readFile(join(dataRoot, 'models', 'visual', 'trnn-model.json'))).digest('hex'), retrySha);
    // --- cleanup guards: video job blocks visual removal; LNN is removable otherwise (fallback is safe)
    state.manager.jobs.set('v1', { status: 'running', mediaKind: 'video' });
    const guarded = await invoke(route, 'GET', '/models');
    assert.equal(guarded.json.videoJobs, 1);
    for (const m of guarded.json.visual.models) assert.equal(m.removable, false);
    const blocked = await invoke(route, 'POST', '/models/remove', { kind: 'visual', id: 'lnn' });
    assert.equal(blocked.status, 409); assert.match(blocked.json.error.message, /视频任务/);
    assert.ok(existsSync(lnnPath));
    state.manager.jobs.clear();
    // --- remove LNN -> gone; then removing again is a 409 (not installed)
    const removed = await invoke(route, 'POST', '/models/remove', { kind: 'visual', id: 'lnn' });
    assert.equal(removed.status, 200); assert.deepEqual(removed.json.removed, { kind: 'visual', id: 'lnn' });
    assert.equal(existsSync(lnnPath), false);
    const again = await invoke(route, 'POST', '/models/remove', { kind: 'visual', id: 'lnn' });
    assert.equal(again.status, 409); assert.match(again.json.error.message, /未安装/);
    // --- corrupt file is reported as not installed (hash mismatch) and can be cleaned
    await mkdir(join(dataRoot, 'models', 'visual'), { recursive: true });
    await (await import('node:fs/promises')).writeFile(lnnPath, Buffer.alloc(good.length, 65));
    const corruptList = await invoke(route, 'GET', '/models');
    const lnnCorrupt = corruptList.json.visual.models.find((m) => m.id === 'lnn');
    assert.equal(lnnCorrupt.installed, false); assert.equal(lnnCorrupt.corrupt, true); assert.equal(lnnCorrupt.removable, true);
    const cleanCorrupt = await invoke(route, 'POST', '/models/remove', { kind: 'visual', id: 'lnn' });
    assert.equal(cleanCorrupt.status, 200); assert.equal(existsSync(lnnPath), false);
    // unknown visual id / unknown kind
    const missing = await invoke(route, 'POST', '/models/install', { kind: 'visual', id: 'nope' });
    assert.equal(missing.status, 400); assert.match(missing.json.error.message, /未知视觉模型/);
  } finally { await rm(dataRoot, { recursive: true, force: true }); }
});

test('S4.3 local audio parse API: POST /parse submits audioOnly job; GET /parse/:id reports status/transcript/failure', async () => {
  const state = makeState();
  const jobs = new Map(); const submitted = [];
  state.manager = {
    jobs,
    async submit(input, options) {
      submitted.push({ input, options });
      if (input.includes('missing')) throw new Error('找不到本地视频：' + input);
      const job = { id: 'avu-parse-test', input, dir: 'D:/results/demo_20261227-150000', status: 'queued', stage: 'queued', mediaKind: 'audio', audioOnly: true };
      jobs.set(job.id, job); return job;
    },
    get(id) { const j = jobs.get(id); if (!j) throw new Error('未找到任务'); return j; },
  };
  const route = setup(state);
  const empty = await invoke(route, 'POST', '/parse', { input: '   ' });
  assert.equal(empty.status, 400);
  const url = await invoke(route, 'POST', '/parse', { input: 'https://example.com/a.mp3' });
  assert.equal(url.status, 400); assert.match(url.json.error.message, /只接受本地文件路径/); assert.equal(submitted.length, 0);
  const missing = await invoke(route, 'POST', '/parse', { input: 'D:/nope/missing.mp3' });
  assert.equal(missing.status, 400); assert.match(missing.json.error.message, /找不到本地视频/);
  const ok = await invoke(route, 'POST', '/parse', { input: 'D:/clips/a.mp3' });
  assert.equal(ok.status, 202); assert.equal(ok.json.jobId, 'avu-parse-test');
  assert.deepEqual(submitted.at(-1), { input: 'D:/clips/a.mp3', options: { audioOnly: true } });
  const queued = await invoke(route, 'GET', '/parse/avu-parse-test');
  assert.equal(queued.status, 200); assert.equal(queued.json.status, 'queued'); assert.equal(queued.json.artifactDir, 'D:/results/demo_20261227-150000');
  assert.equal(queued.json.transcript, undefined);
  const job = jobs.get('avu-parse-test');
  job.status = 'audio_ready'; job.stage = 'done';
  job.timeline = { status: 'audio_ready', transcript: { status: 'ok', engine: 'sensevoice', model: 'sensevoice-small-int8', language: 'zh', sentenceCount: 1, durationSec: 4, text: '你好。', sentences: [{ index: 1, start: 0, end: 1, text: '你好。' }], transcriptFile: 'audio/transcript.json', timings: { totalMs: 12 } } };
  const done = await invoke(route, 'GET', '/parse/avu-parse-test');
  assert.equal(done.status, 200);
  assert.equal(done.json.status, 'audio_ready');
  assert.equal(done.json.transcript.engine, 'sensevoice');
  assert.equal(done.json.transcript.transcriptFile, 'audio/transcript.json');
  assert.equal(done.json.transcript.transcriptTextFile, undefined, '0.12.1: transcript.txt was removed');
  assert.equal(done.json.transcript.wordCount, undefined, '0.12.1: word tokens/count were removed');
  assert.equal(done.json.transcript.sentences[0].text, '你好。');
  assert.equal(Object.hasOwn(done.json.transcript.sentences[0], 'words'), false);
  job.status = 'failed'; job.stage = 'decoding'; job.failedStage = 'audio'; job.reason = '音频转写未检测到语音（VAD 无语音段）';
  const failed = await invoke(route, 'GET', '/parse/avu-parse-test');
  assert.equal(failed.json.status, 'failed'); assert.equal(failed.json.failedStage, 'audio'); assert.match(failed.json.reason, /VAD 无语音段/);
  const unknown = await invoke(route, 'GET', '/parse/no-such-job');
  assert.equal(unknown.status, 404);
});
