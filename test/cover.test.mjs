import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareCoarseCover } from '../src/analyze.js';

const geometry = { cellW: 10, cellH: 6 };
function kitWithExtract(extractFrame) { return { frames: { extractFrameWithFallback: extractFrame } }; }

test('0.17.0 cover: no platform cover => not_applicable, c=0 and no ffmpeg/model work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-cover-none-'));
  try {
    let called = 0;
    const r = await prepareCoarseCover({ id: 'j', dir, sourceInfo: {} }, { config: {}, manager: { async log() {} }, geometry, kit: kitWithExtract(async () => { called += 1; }), extractImageImpl: async () => { called += 1; } });
    assert.equal(r.ready, false);
    assert.equal(r.state, 'not_applicable');
    assert.equal(r.buffer, null);
    assert.equal(r.coverRel, null);
    assert.equal(called, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('0.17.0 cover: normalized cover produces a raw cell buffer (c=1) and logs the reserved cell', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-cover-ok-'));
  try {
    const logs = [];
    const seen = {};
    const buf = Buffer.alloc(geometry.cellW * geometry.cellH * 3);
    const r = await prepareCoarseCover({ id: 'j', dir, sourceInfo: { cover: { file: 'source/cover.jpg' } } }, {
      config: {}, geometry, manager: { async log(_j, m) { logs.push(m); } },
      kit: kitWithExtract(async (o) => { seen.input = o.input; seen.cellW = o.cellW; seen.cellH = o.cellH; return { buffer: buf }; }),
      extractImageImpl: async (o) => { await mkdir(join(dir, 'video'), { recursive: true }); await writeFile(o.outPath, Buffer.from('png')); seen.outPath = o.outPath; return { width: 100, height: 50, bytes: 3 }; },
    });
    assert.equal(r.ready, true);
    assert.equal(r.state, 'ok');
    assert.equal(r.buffer, buf);
    assert.equal(r.normalizedFile, 'video/cover.png');
    assert.equal(r.coverRel, 'source/cover.jpg');
    assert.equal(seen.input, join(dir, 'video', 'cover.png'), 'cell conversion reads the normalized PNG');
    assert.deepEqual([seen.cellW, seen.cellH], [10, 6]);
    assert.match(logs.join('\n'), /embed sheet-1 cell-1 frameNo=0 \(reserves 1 cell\)/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('0.17.0 cover: normalization failure or cell-conversion failure => c=0 (failed), no buffer, error recorded, mosaic still proceeds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-cover-fail-'));
  try {
    const logs = [];
    const a = await prepareCoarseCover({ id: 'j', dir, sourceInfo: { cover: { file: 'source/cover.jpg' } } }, {
      config: {}, geometry, manager: { async log(_j, m) { logs.push(m); } },
      kit: kitWithExtract(async () => { throw new Error('should not run'); }),
      extractImageImpl: async () => { throw new Error('bad cover'); },
    });
    assert.equal(a.ready, false);
    assert.equal(a.state, 'failed');
    assert.equal(a.buffer, null);
    assert.equal(a.errors[0].role, 'cover');
    assert.match(a.errors[0].message, /bad cover/);
    assert.match(logs.join('\n'), /cover normalize failed: bad cover/);
    const b = await prepareCoarseCover({ id: 'j', dir, sourceInfo: { cover: { file: 'source/cover.jpg' } } }, {
      config: {}, geometry, manager: { async log() {} },
      kit: kitWithExtract(async () => ({ buffer: Buffer.alloc(3) })),
      extractImageImpl: async (o) => { await mkdir(join(dir, 'video'), { recursive: true }); await writeFile(o.outPath, Buffer.from('png')); return { width: 10, height: 10, bytes: 3 }; },
    });
    assert.equal(b.ready, false, 'an incomplete raw cell must not reserve a cell');
    assert.equal(b.state, 'failed');
    assert.match(b.errors[0].message, /封面转拼图格失败/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
