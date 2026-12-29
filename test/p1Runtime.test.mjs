import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WAIT_TABLE, WAIT_FACTOR, WAIT_UNKNOWN_MS, WAIT_AUTO_MAX_MS, WAIT_FIXED_MAX_MS, TOOL_WAIT_TIMEOUT_MS, LONG_VIDEO_STOP_MS, LONG_VIDEO_WARNING, waitBudgetForDuration, waitBudgetForJob, resolveWaitPlan, waitSettled } from '../src/waitBudget.js';
import { DEFAULTS, readConfig, waitCompatibilityNotice } from '../src/config.js';
import { attachCoarseImages } from '../src/coarseImages.js';
import { renderCoarse } from '../index.js';
import { JobManager } from '../src/jobs.js';
import { coarseText } from '../src/present.js';

test('0.16.1: dynamic wait table uses existing jobs + 10–20min sample, ~2x max, floors and safe fallbacks', () => {
  assert.equal(WAIT_FACTOR, 2);
  assert.equal(WAIT_TABLE.reduce((n, r) => n + r.samples, 0), 21);
  assert.equal(waitBudgetForDuration(10).ms, 60_000);
  assert.equal(waitBudgetForDuration(120).ms, 60_000);
  assert.equal(waitBudgetForDuration(300).ms, 120_000);
  assert.equal(waitBudgetForDuration(300).bucket, '3-10min');
  assert.equal(waitBudgetForDuration(900).ms, 780_000);
  assert.equal(waitBudgetForDuration(900).fallback, false);
  assert.equal(waitBudgetForDuration(900).bucket, '10-20min');
  assert.equal(waitBudgetForDuration(2000).ms, 660_000);
  assert.equal(waitBudgetForDuration(2000).fallback, false);
  assert.equal(waitBudgetForDuration(0).ms, WAIT_UNKNOWN_MS);
  assert.equal(waitBudgetForDuration(null).ms, WAIT_UNKNOWN_MS);
  assert.equal(waitBudgetForJob({}).ms, WAIT_UNKNOWN_MS);
  assert.equal(waitBudgetForJob({ mediaDuration: 300 }).ms, 120_000);
  // 3–10min: observed 48.6/57.1s -> 2x max 114.2s -> rounded to 120s; never above tool budget margin.
  assert.equal(WAIT_TABLE.find((r) => r.bucket === '3-10min').parseMaxSec, 57.1);
  assert.equal(WAIT_TABLE.find((r) => r.bucket === '3-10min').twiceMaxMs, 114_200);
  const mid = WAIT_TABLE.find((r) => r.bucket === '10-20min');
  assert.deepEqual([mid.samples, mid.parseMaxSec, mid.twiceMaxMs, mid.waitMs], [1, 370.8, 741_600, 780_000]);
  const over = WAIT_TABLE.find((r) => r.bucket === '>20min');
  assert.deepEqual([over.samples, over.parseMinSec, over.parseMaxSec, over.twiceMaxMs, over.waitMs, over.fallback], [2, 145.5, 209.7, 419_400, 660_000, false]);
  assert.equal(over.waitMs, 660_000, 'tool waits past the 600s stop deadline for finalization');
  assert.equal(LONG_VIDEO_STOP_MS, 600_000);
  assert.equal(WAIT_AUTO_MAX_MS, 780_000);
  assert.ok(WAIT_AUTO_MAX_MS <= WAIT_FIXED_MAX_MS);
  assert.ok(WAIT_FIXED_MAX_MS < TOOL_WAIT_TIMEOUT_MS, 'fixed wait + margin must stay below tool timeout');
  assert.ok(TOOL_WAIT_TIMEOUT_MS - WAIT_FIXED_MAX_MS >= 120_000);
  assert.ok(TOOL_WAIT_TIMEOUT_MS - WAIT_AUTO_MAX_MS >= 180_000);
});

test('0.16.0: legacy profile waitMs=15000 does not truncate auto waiting; fixed mode opts in explicitly', () => {
  const legacy = readConfig({ waitMs: 15000 });
  assert.equal(legacy.waitMode, 'auto');
  const autoPlan = resolveWaitPlan({ video: { duration: 300 } }, legacy);
  assert.equal(autoPlan.mode, 'auto');
  assert.equal(autoPlan.ms, 120_000);
  assert.equal(resolveWaitPlan({ video: { duration: 300 } }, { waitMs: 15000 }).ms, 120_000);
  assert.equal(resolveWaitPlan({ video: { duration: 300 } }, { waitMode: 'fixed', waitMs: 15000 }).ms, 15_000);
  assert.equal(resolveWaitPlan({ video: { duration: 300 } }, { waitMode: 'fixed', waitMs: 999_999 }).ms, WAIT_FIXED_MAX_MS);
  assert.equal(resolveWaitPlan({ status: 'running' }, {}, { overrideMs: 0 }).ms, 0);
  assert.equal(resolveWaitPlan({ status: 'running' }, {}, { overrideMs: 25 }).ms, 25);
  assert.throws(() => resolveWaitPlan({}, {}, { overrideMs: -1 }), /waitMs/);
  assert.throws(() => resolveWaitPlan({}, {}, { overrideMs: WAIT_FIXED_MAX_MS + 1 }), /waitMs/);
  const notice = waitCompatibilityNotice({ waitMs: 15000 });
  assert.match(notice, /waitMs=15000/);
  assert.match(notice, /waitMode=auto/);
  assert.match(notice, /waitMode=fixed/);
  assert.equal(waitCompatibilityNotice({ waitMode: 'fixed', waitMs: 15000 }), null);
  assert.match(waitCompatibilityNotice({ waitMode: 'auto', waitMs: 15000 }), /不会再|不会用/);
  assert.equal(waitCompatibilityNotice({}), null);
});

test('0.16.0: waitSettled covers immediate terminal, timeout pending, terminal during wait, abort and changed budget', async () => {
  const done = { status: 'coarse_ready' };
  const immediate = await waitSettled(done, { getPlan: () => ({ ms: 1000 }) });
  assert.equal(immediate.settled, true);
  assert.equal(immediate.timedOut, false);

  const queued = { status: 'queued', stage: 'queued' };
  const timedOut = await waitSettled(queued, { getPlan: () => resolveWaitPlan(queued, {}, { overrideMs: 30 }) });
  assert.equal(timedOut.settled, false);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.aborted, false);
  assert.ok(timedOut.waitedMs >= 25, 'waitedMs=' + timedOut.waitedMs);
  assert.equal(queued.status, 'queued', 'pending must not cancel/fail the job');

  const changing = { status: 'running', stage: 'extracting' };
  const during = setTimeout(() => { changing.status = 'failed'; changing.reason = 'test'; }, 20);
  const settled = await waitSettled(changing, { getPlan: () => resolveWaitPlan(changing, {}, { overrideMs: 1000 }) });
  clearTimeout(during);
  assert.equal(settled.settled, true);
  assert.equal(settled.timedOut, false);
  assert.equal(changing.status, 'failed');

  const ac = new AbortController();
  const abortJob = { status: 'running', stage: 'extracting' };
  const abortTimer = setTimeout(() => ac.abort(), 15);
  const aborted = await waitSettled(abortJob, { signal: ac.signal, getPlan: () => resolveWaitPlan(abortJob, {}, { overrideMs: 1000 }) });
  clearTimeout(abortTimer);
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.timedOut, false);
  assert.ok(aborted.waitedMs < 500);
  assert.equal(abortJob.status, 'running');

  const shrinking = { status: 'running' };
  let planCalls = 0;
  const shrunk = await waitSettled(shrinking, { tickMs: 5, getPlan: () => { planCalls += 1; return { ms: planCalls < 3 ? 1000 : 25, bucket: 'test' }; } });
  assert.equal(shrunk.timedOut, true);
  assert.ok(planCalls >= 3);
  assert.ok(shrunk.waitedMs >= 20);
  assert.equal(shrunk.plan.ms, 25);
});

test('0.16.0: concurrent attachCoarseImages saves each image once; one result carries refs, others get note', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-attach-'));
  try {
    await mkdir(join(dir, 'video'), { recursive: true });
    await writeFile(join(dir, 'video', 'sheet-1.png'), 'sheet-1');
    await writeFile(join(dir, 'video', 'sheet-2.png'), 'sheet-2');
    const job = {
      id: 'avu-test', dir, status: 'coarse_ready', stage: 'done',
      timeline: { coarse: { images: [
        { imageIndex: 1, role: 'sheet', sheet: 1, file: 'video/sheet-1.png' },
        { imageIndex: 2, role: 'sheet', sheet: 2, file: 'video/sheet-2.png' },
      ] } },
    };
    const calls = [];
    const ctx = { attachments: { async saveImage({ name }) { calls.push(name); await sleep(20); return { name }; } } };
    const results = await Promise.all([attachCoarseImages(ctx, job), attachCoarseImages(ctx, job), attachCoarseImages(ctx, job)]);
    assert.equal(calls.length, 2, 'each manifest image is saved exactly once');
    assert.equal(job.coarseImagesDelivered, true);
    const owners = results.filter((r) => r.images.length > 0);
    assert.equal(owners.length, 1, 'only one concurrent result carries images');
    assert.deepEqual(owners[0].images.map((r) => r.name), calls);
    assert.equal(owners[0].note, '');
    for (const other of results.filter((r) => r.images.length === 0)) assert.match(other.note, /已在此前结果中回传过/);
    const after = await attachCoarseImages(ctx, job);
    assert.equal(after.images.length, 0);
    assert.equal(calls.length, 2, 'a later status call never re-attaches');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('0.16.0: if the image owner fails, it never marks delivered and a waiter can retry without partial refs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-attach-retry-'));
  try {
    await mkdir(join(dir, 'video'), { recursive: true });
    await writeFile(join(dir, 'video', 'sheet-1.png'), 'sheet-1');
    const job = { id: 'avu-retry', dir, status: 'coarse_ready', stage: 'done', timeline: { coarse: { images: [{ imageIndex: 1, role: 'sheet', sheet: 1, file: 'video/sheet-1.png' }] } } };
    let firstFailure = true, saves = 0;
    const ctx = { attachments: { async saveImage({ name }) { saves += 1; if (firstFailure) { firstFailure = false; throw new Error('transient attach failure'); } await sleep(15); return { name }; } } };
    const results = await Promise.allSettled([attachCoarseImages(ctx, job), attachCoarseImages(ctx, job)]);
    const rejected = results.filter((r) => r.status === 'rejected');
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    assert.equal(rejected.length, 1);
    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].value.images.length, 1);
    assert.equal(job.coarseImagesDelivered, true);
    assert.equal(saves, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('0.16.0: index wiring uses dynamic wait plan, tool timeout 960000, audio default policy and shared image lock', async () => {
  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  assert.equal((src.match(/timeoutMs: TOOL_WAIT_TIMEOUT_MS/g) || []).length, 2, 'av_analyze and av_status use the 16min tool timeout');
  assert.ok(src.includes('waitSettled(job, { signal: exec?.signal, getPlan: () => resolveWaitPlan(job, config) })'));
  assert.ok(src.includes('resolveAnalyzeAudio(args?.audio, config)'));
  assert.ok(src.includes("if (args?.waitMs !== undefined)"));
  assert.ok(src.includes("from './src/coarseImages.js'") && !src.includes('async function attachCoarseImages'));
  assert.ok(src.includes('getWarnings: () =>'));
  const analyzeSrc = await readFile(new URL('../src/analyze.js', import.meta.url), 'utf8');
  assert.ok(analyzeSrc.includes('const platformMeta = { chapters: timeline.source?.metadata?.chapters, summary: timeline.source?.metadata?.summary };'));
  assert.ok(analyzeSrc.includes('platformMeta, onLog'));
  assert.ok(analyzeSrc.includes('timeline.transcript = { ...transcript, ...platformTranscriptFields(platformMeta), requestedBy'));
});

test('0.16.1 L1: repeated renderCoarse has no image count claim, preserves note, and only first response carries images', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-render-repeat-'));
  try {
    await mkdir(join(dir, 'video'), { recursive: true });
    await writeFile(join(dir, 'video', 'sheet-1.png'), 'sheet-1');
    await writeFile(join(dir, 'video', 'sheet-2.png'), 'sheet-2');
    const job = { id: 'avu-l1', dir, status: 'coarse_ready', stage: 'done', timeline: { coarse: { images: [
      { imageIndex: 1, role: 'sheet', sheet: 1, file: 'video/sheet-1.png' },
      { imageIndex: 2, role: 'sheet', sheet: 2, file: 'video/sheet-2.png' },
    ] } } };
    const ctx = { attachments: { async saveImage({ name }) { return { name }; } } };
    const manager = { persist: async () => {} };
    const first = await renderCoarse(ctx, job, manager);
    assert.equal(first.images.length, 2);
    assert.match(first.text, /视频拼图：返回 2 张图片/);
    const second = await renderCoarse(ctx, job, manager);
    assert.equal(second.images.length, 0);
    assert.match(second.text, /视频拼图：本次未附图/);
    assert.match(second.text, /已在此前结果中回传过/);
    assert.doesNotMatch(second.text, /返回 2 张图片/);
    assert.match(second.text, /timeline\.json/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('0.16.1: long-video watchdog aborts at the deadline, records warning/code, and keeps the queue moving', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-longwatch-'));
  try {
    const file = join(root, 'fake.mp4'); await writeFile(file, 'fake');
    const manager = new JobManager({ outputRoot: join(root, 'out'), longVideoStopMs: 35 });
    await manager.init();
    let reason = null;
    manager.onJob = async (job, { signal }) => {
      job.video = { duration: 1314.972, width: 1920, height: 1080, fps: 30 };
      await manager.setStage(job, 'extracting');
      await new Promise((resolve) => { signal.addEventListener('abort', () => { reason = signal.reason; resolve(); }, { once: true }); });
      throw signal.reason;
    };
    const job = await manager.submit(file);
    for (let i = 0; i < 500 && (job.status !== 'failed' || manager.running); i += 1) await sleep(10);
    assert.equal(job.status, 'failed');
    assert.equal(job.failureCode, 'video_long_video_timeout');
    assert.match(reason.message, /视频时长大于20min（1315\.0s）.*秒停止时限到达/);
    assert.equal(LONG_VIDEO_STOP_MS, 600_000, 'production stop deadline is 600s');
    assert.equal(job.longVideoStop.limitMs, 35, 'test uses a shortened timer');
    assert.equal(job.longVideoStop.warning, LONG_VIDEO_WARNING);
    assert.equal(job.longVideoStop.stage, 'extracting');
    const text = coarseText(job, false);
    assert.match(text, /警告（长视频）：视频时长大于20min，解析可能不完全/);
    assert.match(text, /失败阶段=extracting/);
    assert.equal(manager.deadlines.size, 0, 'deadline timer cleared after the job ends');
    assert.equal(manager.controllers.size, 0, 'abort controller cleared after the job ends');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.16.1: runCoarse clears the provisional deadline for <=20min videos; long-video warning appears in success text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-shortwatch-'));
  try {
    const file = join(root, 'fake.mp4'); await writeFile(file, 'fake');
    const manager = new JobManager({ outputRoot: join(root, 'out'), longVideoStopMs: 30 });
    await manager.init();
    manager.onJob = async (job) => {
      job.video = { duration: 100, width: 640, height: 360, fps: 30 };
      manager.clearLongVideoDeadline(job);
      await sleep(60);
      await manager.setStage(job, 'done');
    };
    const job = await manager.submit(file);
    for (let i = 0; i < 500 && (job.status !== 'coarse_ready' || manager.running); i += 1) await sleep(10);
    assert.equal(job.status, 'coarse_ready', 'a short video must not be stopped by the provisional long-video deadline');
    const tl = { status: 'coarse_ready', video: { duration: 1315 }, coarse: { images: [] }, longVideo: { over20min: true, warning: LONG_VIDEO_WARNING } };
    const text = coarseText({ id: 'job-long', status: 'coarse_ready', stage: 'done', dir: 'C:/out/long', timeline: tl }, false);
    assert.match(text, /警告（长视频）：视频时长大于20min，解析可能不完全/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.17.0: watchdog before probe / on a short video must not claim a measured >20min duration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-longunknown-'));
  try {
    const file = join(root, 'fake.mp4'); await writeFile(file, 'fake');
    for (const kind of ['unknown', 'short']) {
      const manager = new JobManager({ outputRoot: join(root, 'out-' + kind), longVideoStopMs: 30 });
      await manager.init();
      manager.onJob = async (job, { signal }) => {
        if (kind === 'short') job.video = { duration: 100, width: 640, height: 360, fps: 30 };
        await manager.setStage(job, 'extracting');
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        throw signal.reason;
      };
      const job = await manager.submit(file);
      for (let i = 0; i < 500 && (job.status !== 'failed' || manager.running); i += 1) await sleep(10);
      assert.equal(job.failureCode, 'video_long_video_timeout');
      assert.equal(job.longVideoStop.knownLong, false, kind);
      assert.doesNotMatch(job.longVideoStop.warning, /视频时长大于20min/);
      assert.doesNotMatch(job.hint, /长视频在停止时限/);
      const text = coarseText(job, false);
      assert.match(text, /警告（停止时限）：/);
      assert.doesNotMatch(text, /警告（长视频）/);
      if (kind === 'short') assert.match(job.longVideoStop.warning, /视频时长未超过20min/);
      else assert.match(job.longVideoStop.warning, /尚未确认/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
