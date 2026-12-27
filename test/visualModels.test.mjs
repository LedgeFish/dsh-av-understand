import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VISUAL_MODELS, visualModelById, visualModelDir, visualModelPath, visualModelStatus,
  downloadVisualModel, sha256Of, useSystemCAs,
} from '../src/visualModels.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('S4.4: visual model catalog is fixed-source, hashed, and stored under <audioDataRoot>/models/visual', async () => {
  assert.deepEqual(VISUAL_MODELS.map((m) => m.id), ['lnn', 'trnn']);
  const lnn = visualModelById('lnn');
  const trnn = visualModelById('trnn');
  assert.equal(lnn.file, 'lnn-model.json'); assert.equal(lnn.sizeBytes, 210134);
  assert.equal(lnn.sha256, '0a87e1d60c5a35217d86d27e835a743463600afd0a4508d19d61bddc9eac5928');
  assert.equal(trnn.file, 'trnn-model.json'); assert.equal(trnn.sizeBytes, 447731);
  assert.equal(trnn.sha256, '4fbdd908dc109eaf9d881088f038c610e4a7894e34eec8c37b37d93ed084866b');
  for (const m of VISUAL_MODELS) {
    assert.equal(m.kind, 'visual');
    assert.ok(m.label && m.purpose);
    assert.match(m.url, /^https:\/\/raw\.githubusercontent\.com\/SAOS-3624\/dsh-video-storyboard\/3d9e74df8d9d567b4dcfd2833238d6f8402ea05d\/src\/storyboard\//);
    assert.ok(m.url.endsWith('/' + m.file));
    assert.equal(Object.hasOwn(m, 'installed'), false, 'visual models must not be hard-coded as installed');
  }
  assert.equal(visualModelById('nope'), null);
  // Paths: default root = plugin dir -> <plugin>/models/visual; a custom audioDataRoot is followed.
  assert.equal(visualModelDir({}), join(PACKAGE_ROOT, 'models', 'visual'));
  assert.equal(visualModelDir({ audioDataRoot: 'D:/avu-data' }), join('D:/avu-data', 'models', 'visual'));
  assert.equal(visualModelPath({}, 'lnn'), join(PACKAGE_ROOT, 'models', 'visual', 'lnn-model.json'));
  assert.equal(visualModelPath({ audioDataRoot: 'D:/avu-data' }, trnn), join('D:/avu-data', 'models', 'visual', 'trnn-model.json'));
  // The weights must not be vendored in the source tree, and the manifest must only mention them as removed.
  for (const f of ['lnn-model.json', 'trnn-model.json']) {
    assert.equal(existsSync(join(PACKAGE_ROOT, 'src', 'storyboard', f)), false, f + ' must not be in src/storyboard');
  }
  const manifest = JSON.parse(await readFile(join(PACKAGE_ROOT, 'docs', 'S3.5-vendored-storyboard-manifest.json'), 'utf8'));
  assert.equal(manifest.files.length, 44);
  assert.equal(manifest.files.some((f) => /lnn-model\.json|trnn-model\.json/.test(f.file)), false);
  assert.deepEqual(manifest.removedWeights.map((w) => w.sha256).sort(), [lnn.sha256, trnn.sha256].sort());
  for (const w of manifest.removedWeights) assert.match(w.url, /^https:\/\/raw\.githubusercontent\.com\/SAOS-3624\/dsh-video-storyboard\/3d9e74df8d9d567b4dcfd2833238d6f8402ea05d\//);
  // T4-D1: the manifest is a current release manifest, so every entry must match the vendored file on disk.
  for (const f of manifest.files) {
    const actual = await readFile(join(PACKAGE_ROOT, f.file));
    assert.equal(actual.length, f.bytes, f.file + ' bytes must match the manifest');
    assert.equal(sha256Of(actual), f.sha256, f.file + ' sha256 must match the manifest');
  }
  for (const m of manifest.modifiedFiles) {
    const actual = await readFile(join(PACKAGE_ROOT, m.file));
    assert.equal(actual.length, m.bytes, m.file + ' modified bytes');
    assert.equal(sha256Of(actual), m.sha256, m.file + ' modified sha256');
    assert.notEqual(m.sha256, m.upstreamSha256, m.file + ' must record the upstream baseline separately');
  }
});

test('S4.4: visualModelStatus distinguishes missing / valid / corrupt (size or sha256) files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-visual-status-'));
  try {
    const bytes = Buffer.from('{"model":"test"}');
    const model = { kind: 'visual', id: 'test', file: 'test-model.json', label: 't', purpose: 't', sizeBytes: bytes.length, sha256: sha256Of(bytes), url: 'https://example.invalid/test-model.json' };
    const config = { audioDataRoot: dir };
    const target = visualModelPath(config, model);
    await mkdir(join(dir, 'models', 'visual'), { recursive: true });
    let st = await visualModelStatus(config, model);
    assert.equal(st.installed, false); assert.equal(st.exists, false); assert.equal(st.corrupt, false);
    assert.deepEqual(st.missing, ['test-model.json']); assert.equal(st.installedBytes, 0); assert.equal(st.actualSha256, null);
    await writeFile(target, bytes);
    st = await visualModelStatus(config, model);
    assert.equal(st.installed, true); assert.equal(st.exists, true); assert.equal(st.corrupt, false);
    assert.equal(st.size, bytes.length); assert.equal(st.installedBytes, bytes.length); assert.equal(st.actualSha256, model.sha256);
    assert.deepEqual(st.missing, []);
    // Same size, different content -> corrupt, not installed.
    const tampered = Buffer.from(bytes); tampered[0] ^= 1;
    await writeFile(target, tampered);
    st = await visualModelStatus(config, model);
    assert.equal(st.installed, false); assert.equal(st.exists, true); assert.equal(st.corrupt, true);
    assert.notEqual(st.actualSha256, model.sha256); assert.deepEqual(st.missing, ['test-model.json']);
    // Wrong size -> corrupt too (no need to hash).
    await writeFile(target, bytes.subarray(1));
    st = await visualModelStatus(config, model);
    assert.equal(st.installed, false); assert.equal(st.corrupt, true); assert.equal(st.actualSha256, null);
    assert.throws(() => visualModelPath(config, 'nope'), /未知视觉模型/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('S4.4: downloadVisualModel verifies size+sha256, reports progress, and never damages an existing model on failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-visual-dl-'));
  try {
    const bytes = Buffer.from('{"model":"downloaded"}\n'.repeat(40));
    const model = { kind: 'visual', id: 'test', file: 'test-model.json', label: 't', purpose: 't', sizeBytes: bytes.length, sha256: sha256Of(bytes), url: 'https://example.invalid/test-model.json' };
    const config = { audioDataRoot: dir };
    const target = visualModelPath(config, model);
    const calls = []; const progress = [];
    const okFetch = async (url, init) => { calls.push({ url, init }); return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } }); };
    const res = await downloadVisualModel({ config, model, fetch: okFetch, onProgress: (p) => progress.push(p) });
    assert.deepEqual(await readFile(target), bytes);
    assert.equal(res.bytes, bytes.length);
    assert.equal(calls.length, 1); assert.equal(calls[0].url, model.url);
    assert.match(JSON.stringify(calls[0].init.headers), /bytes=0-/, 'uses a range request');
    assert.ok(progress.length >= 1);
    const last = progress.at(-1);
    assert.equal(last.bytes, bytes.length); assert.equal(last.totalBytes, bytes.length); assert.equal(last.file, 'test-model.json');
    let st = await visualModelStatus(config, model);
    assert.equal(st.installed, true); assert.equal(st.actualSha256, model.sha256);
    // Failure: same size, wrong bytes -> sha256 mismatch; the previous valid file stays untouched.
    const bad = Buffer.from(bytes); bad[bad.length - 1] ^= 1;
    const badFetch = async () => new Response(bad, { status: 200, headers: { 'content-length': String(bad.length) } });
    await assert.rejects(() => downloadVisualModel({ config, model, fetch: badFetch }), /sha256 mismatch/);
    assert.deepEqual(await readFile(target), bytes, 'existing valid model must not be replaced by a failed download');
    assert.equal(existsSync(target + '.part'), false, 'partial file is cleaned up');
    // HTTP error also fails without touching the existing file.
    const failFetch = async () => new Response('nope', { status: 500 });
    await assert.rejects(() => downloadVisualModel({ config, model, fetch: failFetch }), /download failed \(500\)/);
    assert.deepEqual(await readFile(target), bytes);
    assert.equal(existsSync(target + '.part'), false);
    // Non-https URL is refused before any fetch.
    let called = 0;
    await assert.rejects(() => downloadVisualModel({ config, model: { ...model, url: 'http://example.invalid/x.json' }, fetch: async () => { called += 1; return new Response('x'); } }), /https/);
    assert.equal(called, 0);
    // useSystemCAs is a guarded no-op on this Node (must not throw).
    assert.doesNotThrow(() => useSystemCAs());
  } finally { await rm(dir, { recursive: true, force: true }); }
});
