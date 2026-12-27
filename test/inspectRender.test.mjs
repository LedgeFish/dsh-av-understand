import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPoints, chooseSheetGrid, renderInspectPoints } from '../src/inspectRender.js';
import { assertStoryboardKit, STORYBOARD_BUNDLED_VERSION } from '../src/runtime.js';

function makeKit(overrides = {}) {
  const version = overrides.version ?? STORYBOARD_BUNDLED_VERSION;
  const missing = overrides.missing ?? [];
  const kit = {
    version, missing,
    storyboard: {
      fitCanvas(aspect, { maxSide = 1300, budget = 1200000 } = {}) {
        let w = Math.sqrt(budget * aspect); let h = w / aspect;
        const shrink = Math.min(1, maxSide / w, maxSide / h);
        return { width: Math.round(w * shrink), height: Math.round(h * shrink), aspect };
      },
      ...(overrides.storyboard || {}),
    },
    frames: {
      async extractFramesBatched({ jobs, fps }) {
        const out = new Map();
        for (const j of jobs) {
          // Mirrors storyboard's ceil(T*fps) frame alignment.
          const k = Math.max(0, Math.ceil(j.at * fps - 1e-9));
          out.set(j.key, { buffer: Buffer.alloc(j.cellW * j.cellH * 3), t: k / fps, via: 'local' });
        }
        return out;
      },
      async extractFrameWithFallback() { throw new Error('fallback should not be needed'); },
      ...(overrides.frames || {}),
    },
    sheet: {
      SEAM: 1,
      ...(overrides.sheet || {}),
      composePacked(opts) {
        if (overrides.sheet?.composePacked) return overrides.sheet.composePacked(opts);
        return { buffer: Buffer.alloc(16), width: opts.width, height: opts.height };
      },
      async encodePngBuffer(buffer, width, height) {
        if (overrides.sheet?.encodePngBuffer) return overrides.sheet.encodePngBuffer(buffer, width, height);
        return Buffer.from([0x89, 0x50, 0x4e, 0x47, width & 0xff, height & 0xff]);
      },
      ...(overrides.sheet?.encodePngBuffer ? { encodePngBuffer: overrides.sheet.encodePngBuffer } : {}),
      ...(overrides.sheet?.composePacked ? { composePacked: overrides.sheet.composePacked } : {}),
    },
  };
  return kit;
}
const job = {
  input: 'unused.mp4', dir: 'unused',
  timeline: { video: { duration: 10, fps: 30, width: 1280, height: 720 } },
  video: { duration: 10, fps: 30, width: 1280, height: 720 },
};

test('splitPoints distributes frames in time order as evenly as possible, capped by point count', () => {
  const pts = Array.from({ length: 24 }, (_, i) => ({ t: i * 0.1 }));
  const s2 = splitPoints(pts, 2);
  assert.equal(s2.length, 2);
  assert.deepEqual(s2.map((g) => g.length), [12, 12]);
  assert.deepEqual(s2.flat().map((p) => p.t), pts.map((p) => p.t), 'order is preserved');
  assert.deepEqual(splitPoints(Array.from({ length: 48 }, (_, i) => ({ t: i })), 3).map((g) => g.length), [16, 16, 16]);
  assert.deepEqual(splitPoints(Array.from({ length: 25 }, (_, i) => ({ t: i })), 2).map((g) => g.length), [13, 12]);
  assert.deepEqual(splitPoints(Array.from({ length: 5 }, (_, i) => ({ t: i })), 3).map((g) => g.length), [2, 2, 1]);
  assert.deepEqual(splitPoints(Array.from({ length: 4 }, (_, i) => ({ t: i })), 1).map((g) => g.length), [4]);
  assert.deepEqual(splitPoints([{ t: 1 }, { t: 2 }], 3).map((g) => g.length), [1, 1], 'never more sheets than points');
  assert.deepEqual(splitPoints([], 3), []);
});

test('chooseSheetGrid picks equal square-ish grids with few empty slots', () => {
  assert.deepEqual(chooseSheetGrid(12, 16 / 9), { cols: 4, rows: 3, empty: 0, cellAspect: 1.333 });
  assert.deepEqual(chooseSheetGrid(16, 16 / 9), { cols: 4, rows: 4, empty: 0, cellAspect: 1.778 });
  assert.deepEqual(chooseSheetGrid(2, 16 / 9), { cols: 2, rows: 1, empty: 0, cellAspect: 0.889 });
  assert.equal(chooseSheetGrid(1, 9 / 16).cols, 1);
  assert.equal(chooseSheetGrid(1, 9 / 16).rows, 1);
  // 24 frames on one sheet: 5x5 keeps 16:9 cells with one padded slot (better than cropping a 6x4 grid)
  assert.deepEqual(chooseSheetGrid(24, 16 / 9), { cols: 5, rows: 5, empty: 1, cellAspect: 1.778 });
});

test('assertStoryboardKit checks helpers only; the old external 0.9.0 version gate is gone', () => {
  assert.equal(assertStoryboardKit(makeKit()), true);
  assert.equal(assertStoryboardKit(makeKit({ version: '0.8.0' })), true, 'version label is provenance, not a gate');
  assert.throws(() => assertStoryboardKit(makeKit({ missing: ['sheet.composePacked', 'frames.extractFramesBatched'] })), (e) => {
    assert.match(e.message, /内置视觉层缺少 helper：sheet\.composePacked、frames\.extractFramesBatched/);
    assert.match(e.message, /不会回退到旧等间隔渲染/);
    return true;
  });
});

test('renderInspectPoints renders exact planned times with per-sheet cells numbered from 1 and real frameAt', async () => {
  const calls = [];
  const kit = makeKit();
  const origExtract = kit.frames.extractFramesBatched;
  kit.frames.extractFramesBatched = async (opts) => { calls.push(opts); return origExtract(opts); };
  const points = [{ t: 5.83, start: 5.705, end: 5.955, source: 'peak' }, { t: 6.13, start: 6.005, end: 6.255, source: 'fill' }];
  const r = await renderInspectPoints({ job, points, maxSheets: 2, config: {}, kit });
  assert.equal(r.sheetCount, 2);
  assert.equal(r.cellCount, 2);
  assert.deepEqual(r.sheets.map((s) => s.sheet), [1, 2]);
  assert.equal(r.frames[0].sheet, 1);
  assert.equal(r.frames[0].cell, 1);
  assert.equal(r.frames[1].sheet, 2);
  assert.equal(r.frames[1].cell, 1, 'each sheet restarts cell numbering at 1');
  assert.equal(r.frames[0].frameAt, 5.833, 't=5.83 at 30fps aligns to ceil(174.9)/30');
  assert.equal(r.frames[1].frameAt, 6.133);
  assert.equal(r.frames[0].start, 5.705);
  assert.equal(r.frames[0].end, 5.955);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].jobs.length, 2);
  assert.equal(calls[0].fps, 30);
  assert.equal(typeof calls[0].fallback, 'function');
  for (const s of r.sheets) {
    assert.ok(s.width > 0 && s.height > 0 && s.cellW > 0 && s.cellH > 0);
    assert.equal(s.cells.length, 1);
  }
});

test('renderInspectPoints: 24 points over 2 sheets and 48 points over 3 sheets have no missing/duplicate cells', async () => {
  const kit = makeKit();
  const pts24 = Array.from({ length: 24 }, (_, i) => ({ t: +(1 + i * 0.1).toFixed(3) }));
  const r24 = await renderInspectPoints({ job, points: pts24, maxSheets: 2, config: {}, kit });
  assert.equal(r24.sheetCount, 2);
  assert.deepEqual(r24.sheets.map((s) => s.cells.length), [12, 12]);
  assert.deepEqual(r24.sheets[0].cells.map((c) => c.cell), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(r24.sheets[1].cells.map((c) => c.cell), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(r24.frames.map((f) => f.sheet), [...new Array(12).fill(1), ...new Array(12).fill(2)]);
  const at24 = r24.frames.map((f) => f.requestedAt);
  assert.deepEqual(at24, pts24.map((p) => p.t));
  assert.equal(new Set(r24.frames.map((f) => `${f.sheet}:${f.cell}`)).size, 24);
  assert.equal(r24.frames.filter((f) => f.sheet === 1)[0].requestedAt, 1);
  assert.equal(r24.frames.filter((f) => f.sheet === 2)[0].requestedAt, 2.2);
  for (let i = 1; i < r24.frames.length; i += 1) {
    const prev = r24.frames[i - 1]; const cur = r24.frames[i];
    assert.ok(prev.sheet < cur.sheet || (prev.sheet === cur.sheet && prev.cell < cur.cell), 'time order across sheets/cells');
  }

  const pts48 = Array.from({ length: 48 }, (_, i) => ({ t: +(0.5 + i * 0.1).toFixed(3) }));
  const r48 = await renderInspectPoints({ job, points: pts48, maxSheets: 3, config: {}, kit });
  assert.equal(r48.sheetCount, 3);
  assert.equal(r48.cellCount, 48);
  assert.deepEqual(r48.sheets.map((s) => s.cells.length), [16, 16, 16]);
  assert.deepEqual(r48.frames.map((f) => f.requestedAt), pts48.map((p) => p.t));
  assert.equal(new Set(r48.frames.map((f) => `${f.sheet}:${f.cell}`)).size, 48);
  for (const s of r48.sheets) {
    assert.equal(s.png.subarray(0, 4).toString('hex'), '89504e47');
    assert.deepEqual(s.cells.map((c) => c.cell), Array.from({ length: 16 }, (_, i) => i + 1));
    assert.equal(s.cols, 4);
    assert.equal(s.rows, 4);
  }
});

test('renderInspectPoints clamps a point inside the final source frame period to the last real frame', async () => {
  const kit = makeKit();
  const r = await renderInspectPoints({ job, points: [{ t: 9.99 }], maxSheets: 1, config: {}, kit });
  assert.equal(r.frames[0].frameAt, 9.967, 'last real 30fps frame at 9.967s, within 1/30s of 9.99');
  assert.ok(Math.abs(9.99 - r.frames[0].frameAt) <= 1 / 30 + 1e-9);
});

test('renderInspectPoints fails loudly on missing extracted frames and on missing helpers', async () => {
  const kit = makeKit({ frames: { async extractFramesBatched() { return new Map(); } } });
  await assert.rejects(() => renderInspectPoints({ job, points: [{ t: 1 }], maxSheets: 1, config: {}, kit }), /缺少 s1:c1/);
  assert.throws(() => assertStoryboardKit(makeKit({ missing: ['frames.extractFramesBatched'] })), /内置视觉层缺少 helper/);
  await assert.rejects(() => renderInspectPoints({ job, points: [], maxSheets: 1, config: {}, kit: makeKit({ missing: ['frames.extractFramesBatched'] }) }), /内置视觉层缺少 helper/);
  await assert.rejects(() => renderInspectPoints({ job, points: [], maxSheets: 1, config: {}, kit: makeKit() }), /没有可渲染的采样点/);
});
test('frameAt uses source-frame alignment semantics even when the helper sparse fallback reports the seek time', async () => {
  const kit = makeKit();
  // Sparse windows (<4 jobs) are served by storyboard's single-frame fallback, whose t is the
  // seek position (0.75), while ffmpeg -ss takes the first frame >= T (0.767s @30fps).
  kit.frames.extractFramesBatched = async ({ jobs }) => {
    const out = new Map();
    for (const j of jobs) out.set(j.key, { buffer: Buffer.alloc(j.cellW * j.cellH * 3), t: j.at });
    return out;
  };
  const r = await renderInspectPoints({ job, points: [{ t: 0.75 }, { t: 2.25 }], maxSheets: 1, config: {}, kit });
  assert.deepEqual(r.frames.map((f) => f.frameAt), [0.767, 2.267]);
  assert.deepEqual(r.frames.map((f) => f.requestedAt), [0.75, 2.25]);
  for (const f of r.frames) assert.ok(Math.abs(f.frameAt - f.requestedAt) <= 1 / 30 + 1e-9);
});
