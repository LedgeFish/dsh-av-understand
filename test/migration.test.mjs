import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateArtifacts, rollbackArtifactMigration, migrateModelStore, rollbackModelMigration } from '../src/artifactMigration.js';
import { registerSettingsRoutes, API_PREFIX } from '../src/settingsRoutes.js';
import { Config, readConfig } from '../src/config.js';

async function makeTask(root, name) {
  const dir = join(root, name);
  await mkdir(join(dir, 'video'), { recursive: true });
  await mkdir(join(dir, 'audio'), { recursive: true });
  await writeFile(join(dir, 'video', 'sheet-1.png'), 'png-bytes');
  await writeFile(join(dir, 'audio', 'transcript.json'), '{}');
  await writeFile(join(dir, 'job.json'), JSON.stringify({ id: 'job-' + name, dir, timelinePath: join(dir, 'timeline.json') }, null, 2));
  await writeFile(join(dir, 'timeline.json'), JSON.stringify({ schemaVersion: 'avu.timeline.v2', source: { kind: 'local', artifactDir: dir }, shots: [] }, null, 2));
  return dir;
}

test('0.13.0 migrateArtifacts moves only avu task folders, rewrites job/timeline paths, never overwrites conflicts, and can roll back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-migrate-'));
  try {
    const oldRoot = join(root, 'old'); const newRoot = join(root, 'new');
    await mkdir(oldRoot); await mkdir(newRoot);
    const a = await makeTask(oldRoot, 'A_20260101-000000');
    const notes = join(oldRoot, 'notes'); await mkdir(notes); await writeFile(join(notes, 'keep.txt'), 'keep');
    const bOld = await makeTask(oldRoot, 'B_conflict');
    const bNew = join(newRoot, 'B_conflict'); await mkdir(bNew); await writeFile(join(bNew, 'existing.txt'), 'existing');
    const res = await migrateArtifacts({ from: oldRoot, to: newRoot });
    assert.deepEqual(res.moved.map((m) => m.name), ['A_20260101-000000']);
    assert.ok(res.moved[0].bytes > 0);
    assert.deepEqual(res.conflicts.map((c) => c.name), ['B_conflict']);
    assert.deepEqual(res.skipped.map((s) => s.name), ['notes']);
    const aNew = join(newRoot, 'A_20260101-000000');
    assert.equal(existsSync(aNew), true); assert.equal(existsSync(a), false);
    assert.equal(existsSync(join(notes, 'keep.txt')), true, 'non-task folders stay where they were');
    assert.equal(existsSync(bOld), true, 'conflicting old task is left in place');
    assert.equal(await readFile(join(bNew, 'existing.txt'), 'utf8'), 'existing', 'existing destination is not overwritten');
    assert.equal(existsSync(join(bOld, 'job.json')), true);
    const job = JSON.parse(await readFile(join(aNew, 'job.json'), 'utf8'));
    assert.equal(job.dir, aNew);
    assert.equal(job.timelinePath, join(aNew, 'timeline.json'));
    const tl = JSON.parse(await readFile(join(aNew, 'timeline.json'), 'utf8'));
    assert.equal(tl.source.artifactDir, aNew);
    // Undo (used if the config edit fails after the migration).
    const errors = await rollbackArtifactMigration(res.moved);
    assert.deepEqual(errors, []);
    assert.equal(existsSync(a), true); assert.equal(existsSync(aNew), false);
    assert.equal(JSON.parse(await readFile(join(a, 'job.json'), 'utf8')).dir, a);
    assert.equal(JSON.parse(await readFile(join(a, 'timeline.json'), 'utf8')).source.artifactDir, a);
    // Nested old/new roots are refused (would move folders into themselves).
    await assert.rejects(() => migrateArtifacts({ from: oldRoot, to: join(oldRoot, 'nested') }), /互相包含/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

function invoke(route, method, path, body) {
  return new Promise((resolve, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const req = { method, url: API_PREFIX + path, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; } };
    const res = {
      statusCode: 200, headersSent: false, writableEnded: false, setHeader() {},
      end(text) { res.writableEnded = true; let json = null; try { json = JSON.parse(text || ''); } catch {} resolve({ status: res.statusCode, text: text || '', json }); },
    };
    route.handler(req, res).catch(reject);
  });
}

function makeHarness(state) {
  const inherited = readConfig(Config({}));
  state.editor = {
    async edit(entry, fn) {
      state.editCalls += 1;
      const next = fn({ ...state.raw }, inherited);
      state.raw = next; state.updated = next;
      return next;
    },
  };
  let route = null;
  const ctx = {
    fiber: { entry: { id: 'include:av-understand' } },
    get(name) { return name === 'configEditor' ? state.editor : null; },
    effect(fn) { return fn(); },
    webServer: { register(def) { route = def; return () => {}; } },
  };
  registerSettingsRoutes(ctx, { getConfig: () => readConfig(state.raw), manager: state.manager, audioRuntime: state.audioRuntime, log: () => {} });
  return route;
}

test('0.13.0 outputRoot save migrates existing artifacts, blocks while jobs are active, and responds before the plugin reload finishes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-outroot-'));
  try {
    const oldRoot = join(root, 'old'); const newRoot = join(root, 'new');
    await mkdir(oldRoot);
    const task = await makeTask(oldRoot, 'T_20260101-000000');
    const state = { raw: { outputRoot: oldRoot }, manager: { jobs: new Map() }, audioRuntime: { engine: { status: () => ({ busy: false }) } }, editCalls: 0 };
    const route = makeHarness(state);
    const res = await invoke(route, 'PUT', '/config', { outputRoot: newRoot });
    assert.equal(res.status, 200); assert.equal(res.json.ok, true); assert.equal(res.json.restart, true);
    assert.equal(res.json.config.outputRoot, newRoot);
    assert.equal(res.json.migration.moved.length, 1); assert.equal(res.json.migration.moved[0].name, 'T_20260101-000000');
    const moved = join(newRoot, 'T_20260101-000000');
    assert.equal(existsSync(moved), true); assert.equal(existsSync(task), false);
    assert.equal(JSON.parse(await readFile(join(moved, 'timeline.json'), 'utf8')).source.artifactDir, moved);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(state.editCalls, 1); assert.equal(state.updated.outputRoot, newRoot);
    // While a job is queued/running the output root must not change and nothing moves.
    const old2 = join(root, 'old2'); const new2 = join(root, 'new2'); await mkdir(old2);
    await makeTask(old2, 'T2_20260101-000000');
    state.raw = { outputRoot: old2 }; state.manager.jobs.set('j1', { status: 'running' });
    const blocked = await invoke(route, 'PUT', '/config', { outputRoot: new2 });
    assert.equal(blocked.status, 409); assert.match(blocked.json.error.message, /任务正在运行\/排队/);
    assert.equal(existsSync(join(old2, 'T2_20260101-000000')), true); assert.equal(existsSync(new2), false);
    state.manager.jobs.clear();
    // A restart-key save must not await the plugin reload inside the HTTP handler: even when the
    // editor's edit never settles (old instance disposed), the PUT still answers so the UI cannot hang.
    const old3 = join(root, 'old3'); const new3 = join(root, 'new3'); await mkdir(old3);
    state.raw = { outputRoot: old3 };
    state.editor.edit = () => { state.editCalls += 1; return new Promise(() => {}); };
    const raced = await Promise.race([
      invoke(route, 'PUT', '/config', { outputRoot: new3 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('PUT /config hung on plugin reload')), 1000)),
    ]);
    assert.equal(raced.status, 200); assert.equal(raced.json.restart, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('0.13.1 migrateModelStore moves audio + visual model files, keeps .gitkeep, skips conflicts, and rolls back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-model-migrate-'));
  try {
    const oldData = join(root, 'old'); const newData = join(root, 'new');
    await mkdir(join(oldData, 'models', 'silero-vad'), { recursive: true });
    await mkdir(join(oldData, 'models', 'visual'), { recursive: true });
    await writeFile(join(oldData, 'models', '.gitkeep'), '');
    await writeFile(join(oldData, 'models', 'silero-vad', 'silero_vad.onnx'), 'onnx-bytes');
    await writeFile(join(oldData, 'models', 'visual', 'lnn-model.json'), '{}');
    await mkdir(join(oldData, 'models', 'conflict'), { recursive: true }); await writeFile(join(oldData, 'models', 'conflict', 'old.txt'), 'old');
    await mkdir(join(newData, 'models', 'conflict'), { recursive: true }); await writeFile(join(newData, 'models', 'conflict', 'new.txt'), 'new');
    const res = await migrateModelStore({ from: oldData, to: newData });
    assert.deepEqual(res.moved.map((m) => m.name).sort(), ['silero-vad', 'visual']);
    assert.deepEqual(res.conflicts.map((c) => c.name), ['conflict']);
    assert.equal(res.oldRoot, join(oldData, 'models')); assert.equal(res.newRoot, join(newData, 'models'));
    assert.equal(existsSync(join(oldData, 'models', '.gitkeep')), true, '.gitkeep stays at the old root');
    assert.equal(existsSync(join(oldData, 'models', 'silero-vad')), false);
    assert.equal(existsSync(join(newData, 'models', 'silero-vad', 'silero_vad.onnx')), true);
    assert.equal(existsSync(join(newData, 'models', 'visual', 'lnn-model.json')), true, 'visual weights move with models/');
    assert.equal(existsSync(join(oldData, 'models', 'conflict', 'old.txt')), true, 'conflict left in place');
    assert.equal(existsSync(join(newData, 'models', 'conflict', 'old.txt')), false);
    assert.equal(await readFile(join(newData, 'models', 'conflict', 'new.txt'), 'utf8'), 'new', 'existing destination untouched');
    const errs = await rollbackModelMigration(res.moved);
    assert.deepEqual(errs, []);
    assert.equal(existsSync(join(oldData, 'models', 'silero-vad', 'silero_vad.onnx')), true);
    assert.equal(existsSync(join(newData, 'models', 'silero-vad')), false);
    await assert.rejects(() => migrateModelStore({ from: oldData, to: join(oldData, 'nested') }), /互相包含/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.13.1 audioDataRoot save migrates models, GET /config exposes real directory paths, and busy ASR blocks the change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-model-api-'));
  try {
    const oldData = join(root, 'old'); const newData = join(root, 'new');
    await mkdir(join(oldData, 'models', 'silero-vad'), { recursive: true });
    await mkdir(join(oldData, 'models', 'visual'), { recursive: true });
    await writeFile(join(oldData, 'models', 'silero-vad', 'silero_vad.onnx'), 'onnx');
    await writeFile(join(oldData, 'models', 'visual', 'lnn-model.json'), '{}');
    const state = { raw: { audioDataRoot: oldData }, manager: { jobs: new Map() }, audioRuntime: { engine: { status: () => ({ busy: false }) } }, editCalls: 0 };
    const route = makeHarness(state);
    const before = await invoke(route, 'GET', '/config');
    assert.equal(before.status, 200);
    assert.equal(before.json.paths.dataRoot, oldData);
    assert.equal(before.json.paths.modelsRoot, join(oldData, 'models'));
    assert.equal(before.json.paths.visualModelsRoot, join(oldData, 'models', 'visual'));
    assert.ok(before.json.paths.defaultDataRoot && before.json.paths.defaultModelsRoot.endsWith('models'));
    assert.ok(before.json.paths.outputRoot && before.json.paths.defaultOutputRoot);
    const res = await invoke(route, 'PUT', '/config', { audioDataRoot: newData });
    assert.equal(res.status, 200); assert.equal(res.json.restart, true); assert.equal(res.json.config.audioDataRoot, newData);
    assert.equal(res.json.modelMigration.moved.length, 2);
    assert.equal(existsSync(join(newData, 'models', 'silero-vad', 'silero_vad.onnx')), true);
    assert.equal(existsSync(join(newData, 'models', 'visual', 'lnn-model.json')), true);
    assert.equal(existsSync(join(oldData, 'models', 'silero-vad')), false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(state.updated.audioDataRoot, newData);
    // Busy ASR blocks the change and moves nothing.
    const target = join(root, 'target'); const current = join(root, 'current');
    await mkdir(join(current, 'models', 'silero-vad'), { recursive: true }); await writeFile(join(current, 'models', 'silero-vad', 'x'), 'x');
    await mkdir(join(target, 'models'), { recursive: true });
    state.raw = { audioDataRoot: current }; state.audioRuntime.engine.status = () => ({ busy: true });
    const blocked = await invoke(route, 'PUT', '/config', { audioDataRoot: target });
    assert.equal(blocked.status, 409); assert.match(blocked.json.error.message, /音频转写正在使用模型/);
    assert.equal(existsSync(join(current, 'models', 'silero-vad', 'x')), true);
    assert.equal(existsSync(join(target, 'models', 'silero-vad')), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
