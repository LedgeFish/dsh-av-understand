import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveSceneModelChoice, defaultVisualModelPath, visualModelDir, loadLiquidModel, loadSceneModel,
} from '../src/storyboard/shadow.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('S4.4: missing LNN falls back to HSV with an actionable note; downloaded LNN restores lnn; missing TRNN is an actionable error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-scene-'));
  try {
    const lnn = join(dir, 'lnn-model.json');
    const trnn = join(dir, 'trnn-model.json');
    // Default (no sceneDetector) with no LNN weight: HSV fallback + explicit note (coarse still works).
    let r = resolveSceneModelChoice({ liquidModel: lnn, trnnModel: trnn });
    assert.equal(r.mode, 'hsv'); assert.equal(r.fallback, true); assert.equal(r.modelPath, null);
    assert.match(r.note, /LNN 模型未下载/); assert.match(r.note, /回退 HSV/); assert.match(r.note, /模型管理/);
    assert.match(r.note, /LNN 场景\/切点模型/); assert.equal(r.error, null);
    // Explicit lnn / liquid behaves the same when the weight is missing.
    for (const sceneDetector of ['lnn', 'liquid']) {
      r = resolveSceneModelChoice({ sceneDetector, liquidModel: lnn, trnnModel: trnn });
      assert.equal(r.mode, 'hsv'); assert.equal(r.fallback, true); assert.match(r.note, /LNN 模型未下载/);
    }
    // Download the LNN weight -> original lnn behavior is restored.
    await writeFile(lnn, '{}');
    r = resolveSceneModelChoice({ sceneDetector: 'lnn', liquidModel: lnn, trnnModel: trnn });
    assert.equal(r.mode, 'liquid'); assert.equal(r.modelPath, lnn); assert.equal(r.fallback, false); assert.equal(r.note, null); assert.equal(r.error, null);
    r = resolveSceneModelChoice({ liquidModel: lnn, trnnModel: trnn });
    assert.equal(r.mode, 'liquid'); assert.equal(r.modelPath, lnn); assert.equal(r.note, null);
    // Explicit trnn without its own weight -> actionable error (not a silent hsv fallback).
    r = resolveSceneModelChoice({ sceneDetector: 'trnn', liquidModel: lnn, trnnModel: trnn });
    assert.equal(r.mode, 'trnn'); assert.equal(r.modelPath, null); assert.equal(r.note, null); assert.ok(r.error);
    assert.match(r.error, /TRNN 模型未下载/); assert.match(r.error, /模型管理/); assert.match(r.error, /TRNN 文字重识别模型/);
    assert.match(r.error, /sceneDetector: "hsv"/);
    // Once TRNN is present it resolves to the trnn mode and path.
    await writeFile(trnn, '{}');
    r = resolveSceneModelChoice({ sceneDetector: 'trnn', liquidModel: lnn, trnnModel: trnn });
    assert.equal(r.mode, 'trnn'); assert.equal(r.modelPath, trnn); assert.equal(r.error, null);
    // Explicit hsv never touches the model cache.
    r = resolveSceneModelChoice({ sceneDetector: 'hsv', liquidModel: join(dir, 'nope.json'), trnnModel: join(dir, 'nope2.json') });
    assert.equal(r.mode, 'hsv'); assert.equal(r.fallback, false); assert.equal(r.note, null); assert.equal(r.error, null);
    // planOnly / textOnly / precomputed (lazy) do not load or require models.
    r = resolveSceneModelChoice({ sceneDetector: 'trnn', liquidModel: lnn, trnnModel: join(dir, 'missing-trnn.json'), lazy: true });
    assert.equal(r.mode, 'trnn'); assert.equal(r.error, null); assert.equal(r.modelPath, null);
    r = resolveSceneModelChoice({ liquidModel: join(dir, 'missing-lnn.json'), lazy: true });
    assert.equal(r.mode, 'liquid'); assert.equal(r.fallback, false); assert.equal(r.note, null);
    // Direct loader errors point to model management, not to reinstalling the plugin.
    await assert.rejects(() => loadLiquidModel(join(dir, 'missing-lnn.json')), /LNN 模型未下载.*模型管理/);
    await assert.rejects(() => loadSceneModel('trnn', join(dir, 'missing-trnn.json')), /TRNN 模型未下载.*模型管理/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('S4.4: shadow defaults resolve to the downloaded cache (not the source tree) and honour AVU_VISUAL_MODEL_DIR', () => {
  const old = process.env.AVU_VISUAL_MODEL_DIR;
  delete process.env.AVU_VISUAL_MODEL_DIR;
  try {
    assert.equal(visualModelDir(), join(PACKAGE_ROOT, 'models', 'visual'));
    assert.equal(defaultVisualModelPath('lnn-model.json'), join(PACKAGE_ROOT, 'models', 'visual', 'lnn-model.json'));
    assert.equal(defaultVisualModelPath('trnn-model.json'), join(PACKAGE_ROOT, 'models', 'visual', 'trnn-model.json'));
    assert.equal(defaultVisualModelPath('lnn-model.json').includes(join('src', 'storyboard')), false);
    process.env.AVU_VISUAL_MODEL_DIR = join(PACKAGE_ROOT, 'tmp-visual-test');
    assert.equal(visualModelDir(), join(PACKAGE_ROOT, 'tmp-visual-test'));
    assert.equal(defaultVisualModelPath('lnn-model.json'), join(PACKAGE_ROOT, 'tmp-visual-test', 'lnn-model.json'));
  } finally {
    if (old === undefined) delete process.env.AVU_VISUAL_MODEL_DIR; else process.env.AVU_VISUAL_MODEL_DIR = old;
  }
});

test('S4.4: pipeline is wired to the resolver and shadow.js no longer points at vendored weight files', async () => {
  const shadow = await readFile(new URL('../src/storyboard/shadow.js', import.meta.url), 'utf8');
  assert.doesNotMatch(shadow, /new URL\('\.\/lnn-model\.json'/);
  assert.doesNotMatch(shadow, /new URL\('\.\/trnn-model\.json'/);
  assert.match(shadow, /resolveSceneModelChoice/);
  const pipeline = await readFile(new URL('../src/storyboard/pipeline.js', import.meta.url), 'utf8');
  assert.match(pipeline, /resolveSceneModelChoice/);
  assert.match(pipeline, /if \(sceneChoice\.error\) throw new Error\(sceneChoice\.error\)/);
  assert.match(pipeline, /modelPath: sceneChoice\.modelPath/);
  const analyze = await readFile(new URL('../src/analyze.js', import.meta.url), 'utf8');
  assert.match(analyze, /visualModelPaths\(config\)/);
  assert.match(analyze, /liquidModel: visualPaths\.lnn, trnnModel: visualPaths\.trnn/);
  assert.match(analyze, /timeline\.sceneDetector|sceneInfo/);
  const present = await readFile(new URL('../src/present.js', import.meta.url), 'utf8');
  assert.match(present, /tl\.sceneDetector\?\.note/);
});
