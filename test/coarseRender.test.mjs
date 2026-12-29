import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCoarsePoints } from '../src/coarseRender.js';
import { STORYBOARD_BUNDLED_VERSION } from '../src/runtime.js';
import { COARSE_GRID } from '../src/sampling.js';

function makeKit(overrides = {}) {
  const calls = { extract: 0, compose: [], encode: 0 };
  const kit = {
    version: overrides.version ?? STORYBOARD_BUNDLED_VERSION,
    missing: overrides.missing ?? [],
    storyboard: {
      fitCanvas(aspect, { maxSide = 1900, budget = 2400000 } = {}) {
        let w = Math.sqrt(budget * aspect); let h = w / aspect;
        const shrink = Math.min(1, maxSide / w, maxSide / h);
        return { width: Math.round(w * shrink), height: Math.round(h * shrink), aspect };
      },
    },
    frames: {
      async extractFramesBatched({ jobs, fps }) {
        calls.extract += 1;
        if (overrides.extractBatched) return overrides.extractBatched(jobs, fps, calls);
        const out = new Map();
        for (const j of jobs) out.set(j.key, { buffer: Buffer.alloc(j.cellW * j.cellH * 3), t: Math.ceil(j.at * fps - 1e-9) / fps });
        return out;
      },
      async extractFrameWithFallback() { throw new Error('fallback should not be needed'); },
    },
    sheet: {
      SEAM: 1,
      composePacked(opts) { calls.compose.push(opts); return { buffer: Buffer.alloc(16), width: opts.width, height: opts.height }; },
      async encodePngBuffer(buffer, width, height) { calls.encode += 1; return Buffer.from([0x89, 0x50, 0x4e, 0x47, width & 0xff, height & 0xff]); },
    },
    calls,
  };
  return kit;
}
const job = { input: 'unused.mp4', video: { duration: 10, fps: 30, width: 1280, height: 720 } };
const pts = (n, start = 0.5) => Array.from({ length: n }, (_, i) => ({ t: +(start + i * 0.1).toFixed(3), start: start + i * 0.1, end: start + i * 0.1 + 0.1, source: i % 3 === 0 ? 'floor' : 'anchor' }));

test('COARSE_GRID is the fixed 3x5=15 skeleton', () => {
  assert.deepEqual(COARSE_GRID, { cols: 3, rows: 5, cellsPerSheet: 15 });
});

test('renderCoarsePoints: 40 points -> 3 equal 3x5 sheets, cells restart at 1, frameNo 1..40 continuous', async () => {
  const kit = makeKit();
  const r = await renderCoarsePoints({ job, points: pts(40), maxSheets: 4, config: {}, kit });
  assert.equal(r.sheetCount, 3);
  assert.equal(r.cellCount, 40);
  assert.deepEqual(r.sheets.map((s) => s.cells.length), [15, 15, 10]);
  assert.deepEqual(r.sheets.map((s) => s.filled), [15, 15, 10]);
  assert.deepEqual(r.sheets.map((s) => [s.cols, s.rows]), [[3, 5], [3, 5], [3, 5]]);
  for (const s of r.sheets) { assert.equal(s.cols, 3); assert.equal(s.rows, 5); assert.equal(s.width, r.sheets[0].width); assert.equal(s.height, r.sheets[0].height); assert.equal(s.cellW, r.sheets[0].cellW); assert.equal(s.cellH, r.sheets[0].cellH); }
  assert.deepEqual(r.sheets[0].cells.map((c) => c.cell), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.deepEqual(r.sheets[1].cells.map((c) => c.cell), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.deepEqual(r.sheets[2].cells.map((c) => c.cell), Array.from({ length: 10 }, (_, i) => i + 1));
  assert.deepEqual(r.frames.map((f) => f.frameNo), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.deepEqual(r.frames.map((f) => f.sheet).filter((v, i, a) => i === 0 || v !== a[i - 1]), [1, 2, 3]);
  assert.equal(r.frames[15].sheet, 2);
  assert.equal(r.frames[15].cell, 1);
  assert.equal(r.frames[15].frameNo, 16);
  assert.equal(r.frames[30].frameNo, 31);
  assert.equal(r.frames[0].source, 'floor');
  assert.equal(r.frames[1].source, 'anchor');
});

test('burned numbers are frameNo (not per-sheet cell index); every sheet gets a full 15-slot skeleton with null padding', async () => {
  const kit = makeKit();
  await renderCoarsePoints({ job, points: pts(40), maxSheets: 4, config: {}, kit });
  assert.equal(kit.calls.compose.length, 3);
  const [s1, s2, s3] = kit.calls.compose;
  assert.equal(s1.rects.length, 15); assert.equal(s2.rects.length, 15); assert.equal(s3.rects.length, 15);
  assert.deepEqual(s1.rects.map((r) => r.index), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.deepEqual(s2.rects.map((r) => r.index), Array.from({ length: 15 }, (_, i) => i + 16));
  assert.deepEqual(s3.rects.slice(0, 10).map((r) => r.index), Array.from({ length: 10 }, (_, i) => i + 31));
  assert.deepEqual(s3.rects.slice(10).map((r) => r.index), [undefined, undefined, undefined, undefined, undefined]);
  assert.equal(s3.frames.length, 15);
  assert.equal(s3.frames.slice(10).filter((f) => f === null).length, 5, 'empty slots are padded, not enlarged');
  assert.equal(s3.frames.slice(0, 10).every((f) => f && f.buffer), true);
  assert.equal(s1.burn, 'index');
  assert.equal(s1.rects[0].px, 0);
  assert.equal(s1.rects[1].px, s1.rects[0].pw);
  const canvas = kit.storyboard.fitCanvas((1280 / 720) * (3 / 5), { maxSide: 1900, budget: 2400000 });
  assert.equal(s1.width, canvas.width);
  assert.equal(s1.height, canvas.height);
  assert.equal(s1.rects[0].pw - 1, Math.floor((canvas.width - 2) / 3));
  assert.equal(s1.rects[0].ph - 1, Math.floor((canvas.height - 4) / 5));
  assert.equal(s1.rects.at(-1).py + s1.rects.at(-1).ph <= canvas.height, true);
});

test('frameAt uses ceil(t*sourceFps) alignment; requestedAt keeps the planned time; 56.133 -> 56.133', async () => {
  const kit = makeKit();
  const r = await renderCoarsePoints({ job: { ...job, video: { ...job.video, duration: 169.088 } }, points: [{ t: 46.4 }, { t: 56.133 }, { t: 0.75 }], maxSheets: 1, config: {}, kit });
  assert.deepEqual(r.frames.map((f) => f.frameAt), [46.4, 56.133, 0.767]);
  assert.deepEqual(r.frames.map((f) => f.requestedAt), [46.4, 56.133, 0.75]);
  assert.deepEqual(r.frames.map((f) => f.frameNo), [1, 2, 3]);
});

test('capacity, empty points and missing extracted frames fail loudly', async () => {
  await assert.rejects(() => renderCoarsePoints({ job, points: pts(16), maxSheets: 1, config: {}, kit: makeKit() }), /超过 1 张 × 15 格 = 15 格/);
  const ok = await renderCoarsePoints({ job, points: pts(15), maxSheets: 1, config: {}, kit: makeKit() });
  assert.equal(ok.sheetCount, 1);
  await assert.rejects(() => renderCoarsePoints({ job, points: [], maxSheets: 1, config: {}, kit: makeKit() }), /没有可渲染的采样点/);
  await assert.rejects(() => renderCoarsePoints({ job, points: pts(2), maxSheets: 1, config: {}, kit: makeKit({ async extractBatched() { return new Map(); } }) }), /缺少 s1:c1/);
  await assert.rejects(() => renderCoarsePoints({ job, points: pts(2), maxSheets: 1, config: {}, kit: makeKit({ missing: ['frames.extractFramesBatched'] }) }), /内置视觉层缺少 helper/);
});

test('the last source frame clamps and stays within one source frame', async () => {
  const kit = makeKit();
  const r = await renderCoarsePoints({ job, points: [{ t: 9.999 }, { t: 9.99 }], maxSheets: 1, config: {}, kit });
  assert.deepEqual(r.frames.map((f) => f.frameAt), [9.967, 9.967]);
  for (const f of r.frames) assert.ok(Math.abs(f.frameAt - f.requestedAt) <= 1 / 30 + 1e-9);
});

test('0.17.0: embedded cover occupies sheet-1 cell 1 / frameNo 0; N=14/15/29/30 sheet counts and frame placement', async () => {
  for (const [n, coverSheets, plainSheets] of [[14, 1, 1], [15, 2, 1], [29, 2, 2], [30, 3, 2]]) {
    const cover = { buffer: Buffer.alloc(2_000_000) };
    const kit = makeKit();
    const r = await renderCoarsePoints({ job, points: pts(n), maxSheets: 4, config: {}, kit, cover });
    assert.equal(r.sheetCount, coverSheets, `cover N=${n}`);
    assert.equal(r.cellCount, n);
    assert.equal(r.coverEmbedded, true);
    assert.equal(r.frames.length, n, 'frames[] never includes the cover');
    assert.deepEqual(r.frames.map((f) => f.frameNo), Array.from({ length: n }, (_, i) => i + 1));
    assert.equal(r.frames[0].sheet, 1);
    assert.equal(r.frames[0].cell, 2, 'first video frame is sheet-1 cell 2 (cover is cell 1)');
    assert.equal(r.frames[Math.min(13, n - 1)].cell, 15, 'video frame 14 is sheet-1 cell 15');
    assert.deepEqual(r.sheets[0].cells[0], { cell: 1, sheet: 1, frameNo: 0, source: 'cover', width: r.sheets[0].cellW, height: r.sheets[0].cellH });
    assert.equal(r.sheets[0].filled, Math.min(14, n) + 1, 'filled includes the cover cell');
    assert.equal(r.sheets[0].cells.filter((c) => c.source === 'cover').length, 1);
    assert.equal(r.sheets.slice(1).every((sh) => sh.cells.every((c) => c.frameNo !== 0)), true);
    if (n >= 15) {
      assert.equal(r.frames[14].frameNo, 15);
      assert.equal(r.frames[14].sheet, 2);
      assert.equal(r.frames[14].cell, 1, 'N=15 frame 15 starts sheet 2');
      assert.equal(r.sheets[1].cells[0].frameNo, 15);
    }
    assert.ok(r.frames.every((f) => f.cell + (f.sheet - 1) * 15 <= coverSheets * 15), 'no frame exceeds the generated sheets');
    // N=14/15: no extraction of a cover slot; compose receives cover at slot 0 and burn index 0.
    assert.equal(kit.calls.compose[0].frames[0].buffer, cover.buffer);
    assert.equal(kit.calls.compose[0].rects[0].index, 0);
    assert.equal(kit.calls.compose[0].rects[0].via, 'cover');
  }
  for (const [n, plainSheets] of [[14, 1], [15, 1], [29, 2], [30, 2]]) {
    const r = await renderCoarsePoints({ job, points: pts(n), maxSheets: 4, config: {}, kit: makeKit() });
    assert.equal(r.sheetCount, plainSheets, `no cover N=${n}`);
    assert.equal(r.coverEmbedded, false);
    assert.equal(r.sheets[0].cells[0].frameNo, 1);
    assert.equal(r.sheets[0].cells[0].cell, 1);
    assert.equal(r.sheets.every((sh) => sh.cells.every((c) => c.source !== 'cover')), true);
  }
});

test('0.17.0: cover capacity conflict and undersized cover buffer fail loudly', async () => {
  await assert.rejects(
    () => renderCoarsePoints({ job, points: pts(15), maxSheets: 1, config: {}, kit: makeKit(), cover: { buffer: Buffer.alloc(2_000_000) } }),
    /15 个采样点超过 1 张 × 15 格（预留 1 格平台封面） = 14 格视频采样容量/,
  );
  const ok = await renderCoarsePoints({ job, points: pts(14), maxSheets: 1, config: {}, kit: makeKit(), cover: { buffer: Buffer.alloc(2_000_000) } });
  assert.equal(ok.sheetCount, 1);
  assert.equal(ok.frames.length, 14);
  await assert.rejects(
    () => renderCoarsePoints({ job, points: pts(2), maxSheets: 1, config: {}, kit: makeKit(), cover: { buffer: Buffer.alloc(2) } }),
    /平台封面缓冲不足/,
  );
});
