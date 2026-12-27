// Standalone smoke: runs the real storyboard pipeline without the host (and therefore without any model calls).
import { JobManager } from '../src/jobs.js';
import { runCoarse } from '../src/analyze.js';

const input = process.argv[2];
const outputRoot = process.argv[3] || 'D:/Document/DPH Workspace/音画同步插件/测试产物/_smoke';
const config = {
  outputRoot, waitMs: 1000,
  strategy: process.env.AVU_STRATEGY || 'standard',
  budget: Number(process.env.AVU_BUDGET) || 640000,
  maxSheets: Number(process.env.AVU_MAX_SHEETS) || 2,
  maxFrames: Number(process.env.AVU_MAX_FRAMES) || 24,
  integralSeconds: Number(process.env.AVU_INTEGRAL_SECONDS) || 6,
  maxCanvasSide: Number(process.env.AVU_MAX_CANVAS_SIDE) || 1300,
  durationTiers: process.env.AVU_DURATION_TIERS !== '0',
};
const manager = new JobManager({ outputRoot, logger: (m) => console.log(m) });
await manager.init();
manager.onJob = (job) => runCoarse(job, { ctx: null, config, manager });
const job = await manager.submit(input);
for (let i = 0; i < 1200; i += 1) { if (job.status === 'coarse_ready' || job.status === 'failed') break; await new Promise((r) => setTimeout(r, 100)); }
if (job.status === 'failed') { console.error(JSON.stringify({ status: job.status, failedStage: job.failedStage, reason: job.reason })); process.exit(1); }
const tl = job.timeline;
console.log(JSON.stringify({
  jobId: job.id, dir: job.dir, schemaVersion: tl.schemaVersion, video: tl.video,
  coarse: {
    strategy: tl.coarse.strategy, budget: tl.coarse.budget, sampling: tl.coarse.sampling, fixed: tl.coarse.fixed,
    cutCount: tl.coarse.cutCount, cellCount: tl.shots.length, sheets: tl.coarse.sheets, timing: tl.coarse.timings,
    images: tl.coarse.images.map((i) => ({ imageIndex: i.imageIndex, role: i.role, file: i.file, sheet: i.sheet })),
  },
  shots: tl.shots.map((s) => ({ id: s.id, cell: s.cell, sheet: s.sheet, start: s.start, end: s.end, frameAt: s.frameAt, w: s.width, h: s.height, tier: s.tier })),
}, null, 2));
