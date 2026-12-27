// S3.4 development self-test: real ffmpeg/storyboard coarse replay of 《一日一年》 (dev-only).
// Usage: node scripts/s34-live-check.mjs [outputRootName]
// Writes 测试产物/S3.4开发自测-<stamp>/ ... and self-test-result.json next to it.
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { existsSync as exists } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobManager, stamp } from '../src/jobs.js';
import { runCoarse } from '../src/analyze.js';
import { readConfig, DEFAULTS } from '../src/config.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const projectRoot = join(here, '..', '..');
const outRoot = join(projectRoot, '测试产物', `S3.4开发自测-${stamp()}`);
await mkdir(outRoot, { recursive: true });
const input = 'D:/Video/剪映/《一日一年》终稿720p.mp4';
if (!exists(input)) throw new Error(`missing input: ${input}`);
const config = readConfig({ ...DEFAULTS });
const manager = new JobManager({ outputRoot: outRoot, logger: () => {} });
await manager.init();

let seq = 0;
async function newJob(tag) {
  seq += 1;
  const dir = join(outRoot, `${String(seq).padStart(2, '0')}_${tag}`);
  await mkdir(join(dir, 'logs'), { recursive: true });
  const now = new Date().toISOString();
  const job = {
    id: `avu-s34-${stamp()}-${String(seq).padStart(2, '0')}`, input, inputRaw: input, inputName: basename(input),
    inputKind: 'local', dir, status: 'queued', stage: 'queued', createdAt: now, updatedAt: now, attempt: 1, sequence: seq,
  };
  manager.jobs.set(job.id, job);
  await manager.persist(job);
  return job;
}

// 1) main replay
const job = await newJob('一日一年');
const tl = await runCoarse(job, { config, manager });
const s = tl.coarse.sampling;
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); if (!ok) throw new Error(`self-test failed: ${name} ${detail ?? ''}`); };
check('schemaVersion unchanged', tl.schemaVersion === 'avu.timeline.v2', tl.schemaVersion);
check('35 anchor units, 19 long gaps, floor adds 5, 40 frames', tl.shots.length === 40 && s.anchorCount === 35 && s.floor.longSegments === 19 && s.floor.added === 5 && s.floor.skipped === 14, JSON.stringify(s.counts));
check('source counts anchor30/floor10/min0/fill0', s.counts.anchor === 30 && s.counts.floor === 10 && s.counts.min === 0 && s.counts.fill === 0, JSON.stringify(s.counts));
check('cuts 32, marks 2', tl.coarse.cuts.length === 32 && tl.coarse.marks.length === 2);
check('3 sheets of 3x5, 15+15+10 cells, 798x737, cell 265x146', tl.coarse.sheetCount === 3 && tl.coarse.sheets.map((x) => x.cells.length).join(',') === '15,15,10' && tl.coarse.sheets.every((x) => x.cols === 3 && x.rows === 5 && x.width === 798 && x.height === 737 && x.cellW === 265 && x.cellH === 146), JSON.stringify(tl.coarse.sheets.map((x) => [x.width, x.height, x.cellW, x.cellH, x.cells.length])));
check('numbering cover0-sampled1, frameNo 1..40 continuous', tl.coarse.numbering === 'cover0-sampled1' && tl.shots.every((x, i) => x.frameNo === i + 1), tl.shots.map((x) => x.frameNo).slice(0, 5).join(','));
check('no fixed first frame / no fixed/first.png for local task', tl.fixedFrames.length === 0 && !exists(join(job.dir, 'fixed', 'first.png')));
const flower = tl.shots.filter((x) => x.start >= 41.5 && x.end <= 61.01);
check('flower floor points 46.400 / 56.133', flower.length === 2 && flower[0].frameAt === 46.4 && flower[1].frameAt === 56.133 && flower.every((x) => x.source === 'floor'), JSON.stringify(flower.map((x) => [x.start, x.end, x.frameAt, x.source])));
check('shots partition 0..duration', tl.shots[0].start === 0 && tl.shots.at(-1).end === tl.video.duration && tl.shots.every((x, i) => i === 0 || x.start === tl.shots[i - 1].end));
check('png files exist', tl.coarse.sheets.every((x) => exists(join(job.dir, x.file))));
const pngStat = await stat(join(job.dir, 'sheets', 'sheet-1.png'));
check('real png output', pngStat.size > 100000, String(pngStat.size));

// 2) capacity conflict: maxSheets=1 for this 30s-3min tier (minFrames 15) -> 15 >= 15 actually ok; use a 3-10min-ish config?
//    For this video minFrames=15 and capacity=15 -> no conflict. Force a conflict via a 3-10min tier video is
//    expensive; unit tests cover the branch. Here only record the sampling computation passed.
const res = {
  ranAt: new Date().toISOString(), jobId: job.id, dir: job.dir, version: '0.7.1',
  shotCount: tl.shots.length, sheetCount: tl.coarse.sheetCount, sampling: s,
  numbering: tl.coarse.numbering,
  flower: flower.map((x) => ({ frameNo: x.frameNo, sheet: x.sheet, cell: x.cell, start: x.start, end: x.end, frameAt: x.frameAt, source: x.source })),
  sheets: tl.coarse.sheets.map((x) => ({ sheet: x.sheet, width: x.width, height: x.height, cellW: x.cellW, cellH: x.cellH, filled: x.filled, cols: x.cols, rows: x.rows })),
  frameNos: tl.shots.map((x) => x.frameNo),
  timings: tl.coarse.timings, checks,
};
await writeFile(join(outRoot, 'self-test-result.json'), JSON.stringify(res, null, 2));
console.log(JSON.stringify({ outRoot, jobDir: job.dir, shotCount: tl.shots.length, sheetCount: tl.coarse.sheetCount, counts: s.counts, floor: s.floor, flower: res.flower.map((x) => `${x.frameAt}@${x.source}`), timings: tl.coarse.timings }, null, 2));
console.log('ALL', checks.length, 'CHECKS PASSED');