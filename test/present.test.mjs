import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoarseImageManifest, coarseImagesOf, coarseText, inspectText } from '../src/present.js';

const layout = { cellW: 640, cellH: 360, cellUniform: true, cells: [{ cell: 1, width: 640, height: 360 }] };

test('coarse image manifest is strictly ordered cover -> first -> sheets with 1-based imageIndex', () => {
  const fixed = [
    { role: 'cover', label: '平台封面（非视频帧）', image: 'fixed/cover.png', isVideoFrame: false, frameAt: 0, width: 1280, height: 720 },
    { role: 'first', label: '视频首帧（0s）', image: 'fixed/first.png', isVideoFrame: true, frameAt: 0, width: 1280, height: 720 },
  ];
  const sheets = [
    { sheet: 1, file: 'sheets/sheet-1.png', width: 1280, height: 720, ...layout },
    { sheet: 2, file: 'sheets/sheet-2.png', width: 1280, height: 720, ...layout },
  ];
  const images = buildCoarseImageManifest(fixed, sheets);
  assert.deepEqual(images.map((i) => [i.imageIndex, i.role, i.file]), [
    [1, 'cover', 'fixed/cover.png'],
    [2, 'first', 'fixed/first.png'],
    [3, 'sheet', 'sheets/sheet-1.png'],
    [4, 'sheet', 'sheets/sheet-2.png'],
  ]);
  assert.equal(images[0].isVideoFrame, false);
  assert.equal(images[1].isVideoFrame, true);
  assert.equal(images[2].sheet, 1);
  assert.equal(images[2].imageIndex, 3);
  const local = buildCoarseImageManifest([fixed[1]], [sheets[0]]);
  assert.deepEqual(local.map((i) => [i.imageIndex, i.role]), [[1, 'first'], [2, 'sheet']]);
});

test('coarseImagesOf falls back to old timeline sheets in cover -> first -> sheet order', () => {
  const tl = {
    coarse: { sheets: [{ sheet: 1, file: 'sheets/sheet-1.png', width: 10, height: 10 }] },
    fixedFrames: [
      { role: 'cover', image: 'fixed/cover.png', width: 10, height: 10 },
      { role: 'first', image: 'fixed/first.png', isVideoFrame: true, width: 10, height: 10 },
    ],
  };
  assert.deepEqual(coarseImagesOf(tl).map((i) => [i.imageIndex, i.role, i.file]), [
    [1, 'cover', 'fixed/cover.png'],
    [2, 'first', 'fixed/first.png'],
    [3, 'sheet', 'sheets/sheet-1.png'],
  ]);
});

function timelineWithImages(images) {
  return {
    video: { width: 1280, height: 720, duration: 10, fps: 30 },
    source: { kind: 'local', name: 'demo.mp4' },
    coarse: {
      numbering: 'cover0-sampled1', cutCount: 2, sheetCount: 1,
      sampling: { tier: '<=30s', durationSec: 10, minFrames: 10, maxFrames: 30, tierMaxFrames: 30, maxSheets: 4, capacity: 60, floorSec: 5, integralSeconds: 6, counts: { anchor: 2, floor: 1, min: 0, fill: 0 }, floor: { longSegments: 1, added: 1, skipped: 0 }, anchorMerged: 0 },
      images,
    },
    fixedFrames: [],
    shots: [
      { id: 'shot-1', frameNo: 1, cell: 1, sheet: 1, start: 0, end: 5, frameAt: 2.5, width: 265, height: 146, source: 'anchor' },
      { id: 'shot-2', frameNo: 2, cell: 2, sheet: 1, start: 5, end: 10, frameAt: 7.5, width: 265, height: 146, source: 'floor' },
    ],
    deepViews: [],
  };
}
const sheetImage = { imageIndex: 1, role: 'sheet', file: 'video/sheet-1.png', sheet: 1, width: 798, height: 737, cells: [] };
const coverImage = { imageIndex: 1, role: 'cover', file: 'video/cover.png', isVideoFrame: false, frameAt: 0, width: 1280, height: 720 };
const coverPlusSheet = [{ ...coverImage }, { ...sheetImage, imageIndex: 2 }];

test('0.13.0 coarseText is model-facing minimal: status, image count, pointer to timeline.json, no shot/budget/frameNo tables', () => {
  const tl = timelineWithImages([sheetImage]);
  const text = coarseText({ id: 'job-1', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-1', timeline: tl });
  assert.match(text, /^粗看完成：jobId=job-1/);
  assert.match(text, /视频拼图：返回 1 张图片（1 张粗看拼图，按图片顺序）/);
  assert.match(text, /本次产物详细数据：C:[\\/]out[\\/]job-1[\\/]timeline\.json/);
  assert.match(text, /只看画面\/台词理解视频无需阅读/);
  assert.match(text, /av_inspect\(\{jobId, \.\.\.\}\)/);
  for (const verbose of ['shot-1', 'frameAt=', 'minFrames=', '粗看预算', '图片回传顺序', '图1 =', '粗看来源', 'descriptionStatus', '固定帧：']) {
    assert.equal(text.includes(verbose), false, 'model-facing text must not include ' + verbose);
  }
  assert.doesNotMatch(text, /警告/);
});

test('0.13.0 coarseText surfaces necessary warnings only: LNN fallback / platform cover caveat', () => {
  const tl = timelineWithImages([sheetImage]);
  tl.sceneDetector = { algorithm: 'hsv', requested: 'lnn', applied: 'hsv', note: 'LNN 模型未下载（C:/x/models/visual/lnn-model.json），本次粗看已回退 HSV（粗看仍可用）；到模型管理下载后恢复 lnn 切点。' };
  const fallback = coarseText({ id: 'job-fb', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-fb', timeline: tl });
  assert.match(fallback, /警告（场景检测）：LNN 模型未下载/);
  assert.match(fallback, /回退 HSV/);
  const coverTl = timelineWithImages(coverPlusSheet);
  const coverText = coarseText({ id: 'job-cover', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-cover', timeline: coverTl });
  assert.match(coverText, /返回 2 张图片（1 张粗看拼图 \+ 1 张平台封面（非视频帧）/);
});

test('0.13.0 coarseText appends audio lines when requested and warns on transcript failure', () => {
  const tl = timelineWithImages([sheetImage]);
  tl.transcript = { status: 'ok', sentenceCount: 2, sentences: [{ index: 1, start: 0, end: 1.2, text: '你好。' }, { index: 2, start: 1.2, end: 3.5, text: '世界。' }] };
  const text = coarseText({ id: 'job-a', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-a', timeline: tl });
  assert.match(text, /音频台词（句级时间，秒；共 2 句）/);
  assert.match(text, /#1 \| 0\.000-1\.200s \| 你好。/);
  assert.match(text, /#2 \| 1\.200-3\.500s \| 世界。/);
  assert.doesNotMatch(text, /engine=|总耗时|词级|transcript\.txt/);
  tl.transcript = { status: 'failed', engine: 'sensevoice', error: '模型下载失败' };
  const failText = coarseText({ id: 'job-a', status: 'coarse_ready', stage: 'done', dir: 'C:/out/job-a', timeline: tl });
  assert.match(failText, /^粗看完成：jobId=job-a/);
  assert.match(failText, /警告（音频转写）：失败（engine=sensevoice）：模型下载失败/);
  assert.match(failText, /粗看画面不受影响/);
});

test('0.13.0 coarseText keeps essential pending/failure information (without details)', () => {
  const pending = coarseText({ id: 'job-p', status: 'running', stage: 'extracting', dir: 'C:/out/job-p' }, false);
  assert.match(pending, /任务仍在处理中：jobId=job-p/);
  assert.match(pending, /av_status\(\{jobId\}\)/);
  assert.doesNotMatch(pending, /timeline\.json/);
  const failed = coarseText({ id: 'job-f', status: 'failed', stage: 'extracting', failedStage: 'extracting', failureCode: 'coarse/no-frames', reason: '粗看未产出任何拼图', retryable: true, hint: '重试一次', dir: 'C:/out/job-f' }, false);
  assert.match(failed, /^粗看失败：jobId=job-f/);
  assert.match(failed, /原因=粗看未产出任何拼图（可重试）/);
  assert.match(failed, /建议：重试一次/);
});

test('0.13.0 inspectText is model-facing minimal: image count, warnings, deepView count, pointer; no frame/sampling tables', () => {
  const job = { id: 'job-1', dir: 'C:/out/job-1', timeline: { deepViews: [{ id: 'deep-001' }, { id: 'deep-002' }] } };
  const view = {
    id: 'deep-002', range: { from: 1.5, to: 3.5 }, fps: 2, question: '打戏动作如何变化？',
    images: [{ imageIndex: 1, role: 'inspect-sheet', sheet: 1, image: 'video/inspect-1.png', width: 1280, height: 720 }],
    frames: [
      { cell: 1, sheet: 1, start: 1.5, end: 2.0, frameAt: 1.75, width: 640, height: 360 },
      { cell: 2, sheet: 1, start: 2.0, end: 2.5, frameAt: 2.25, width: 640, height: 360 },
    ],
  };
  const text = inspectText(job, view, { inspectLimit: 3 });
  assert.match(text, /^精看完成：jobId=job-1（deep-002，返回 1 张放大拼图，按图片顺序）/);
  assert.match(text, /已追加到精看记录（deepViews 共 2 条）/);
  assert.match(text, /本次产物详细数据：C:[\\/]out[\\/]job-1[\\/]timeline\.json/);
  assert.match(text, /只看画面\/台词理解视频无需阅读/);
  for (const verbose of ['打戏动作如何变化', '图1 格1', 'frameAt=', 'fps=', 'mode=adaptive', '本任务精看次数', '不生成 answer']) {
    assert.equal(text.includes(verbose), false, 'model-facing inspect text must not include ' + verbose);
  }
  const warned = inspectText(job, view, { imageNote: '宿主没有 attachments 服务，放大拼图无法附图；已落盘到产物目录。' });
  assert.match(warned, /警告：宿主没有 attachments 服务/);
  assert.match(warned, /timeline\.json/);
});
