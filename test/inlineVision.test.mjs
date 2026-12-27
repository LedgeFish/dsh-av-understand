import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStoryboard, loadStoryboardKit, assertStoryboardKit, STORYBOARD_BUNDLED_VERSION } from '../src/runtime.js';
import { DEFAULTS } from '../src/config.js';

test('S3.5: storyboard implementations are vendored locally; runtime has no package lookup or version gate', async () => {
  const sb = loadStoryboard();
  const kit = loadStoryboardKit();
  assert.equal(typeof sb.runStoryboard, 'function');
  assert.equal(typeof sb.scanShots, 'function');
  assert.equal(typeof sb.integralMarks, 'function');
  assert.equal(typeof sb.probeVideo, 'function');
  assert.equal(typeof kit.storyboard.fitCanvas, 'function');
  assert.equal(typeof kit.frames.extractFramesBatched, 'function');
  assert.equal(typeof kit.frames.extractFrameWithFallback, 'function');
  assert.equal(typeof kit.sheet.composePacked, 'function');
  assert.equal(typeof kit.sheet.encodePngBuffer, 'function');
  assert.equal(kit.version, STORYBOARD_BUNDLED_VERSION);
  assert.equal(assertStoryboardKit(kit), true);
  assert.equal(assertStoryboardKit({ ...kit, version: '0.0.0' }), true, 'version label is not a gate');

  const runtime = await readFile(new URL('../src/runtime.js', import.meta.url), 'utf8');
  assert.doesNotMatch(runtime, /createRequire/);
  assert.doesNotMatch(runtime, /resolveStoryboardDir/);
  assert.doesNotMatch(runtime, /import\(\s*['"]dsh-video-storyboard/);
  assert.ok(runtime.includes("from './storyboard/index.js'"));
  assert.ok(runtime.includes("from './storyboard/frames.js'"));
  assert.ok(runtime.includes("from './storyboard/sheet.js'"));

  const srcDir = fileURLToPath(new URL('../src', import.meta.url));
  const files = [];
  const walk = async (dir) => { for (const e of await readdir(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else if (p.endsWith('.js')) files.push(p); } };
  await walk(srcDir);
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    assert.doesNotMatch(src, /^\s*(?:import|export)\s.*?from\s+['"]dsh-video-storyboard/m, f);
    assert.doesNotMatch(src, /^\s*import\s*\(\s*['"]dsh-video-storyboard/m, f);
  }
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, 'dsh-av-understand');
  assert.equal(pkg.version, '0.15.1');
  assert.equal(Object.hasOwn(pkg.dependencies || {}, 'dsh-video-storyboard'), false);
});

test('S3.5: coarse clarity defaults are 2400000 / 1900 and produce the 1302x1221 sheet with 433x243 cells', () => {
  assert.equal(DEFAULTS.budget, 2400000);
  assert.equal(DEFAULTS.maxCanvasSide, 1900);
  const { fitCanvas } = loadStoryboard();
  const c = fitCanvas((16 / 9) * (3 / 5), { maxSide: DEFAULTS.maxCanvasSide, budget: DEFAULTS.budget });
  assert.deepEqual([c.width, c.height], [1302, 1221]);
  assert.equal(Math.floor((c.width - 2) / 3), 433);
  assert.equal(Math.floor((c.height - 4) / 5), 243);
  assert.equal(DEFAULTS.inspectBudget, 1200000);
  assert.equal(DEFAULTS.inspectMaxCanvasSide, 1300);
});
