// Coarse visual analysis: probe -> cover normalize -> storyboard -> sheets -> timeline.json. No model calls.
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { loadStoryboard, loadStoryboardKit, assertStoryboardKit } from './runtime.js';
import { coarseSamplingForDuration } from './sampling.js';
import { planCoarse } from './coarsePlan.js';
import { renderCoarsePoints, coarseRenderGeometry } from './coarseRender.js';
import { extractImage } from './fixed.js';
import { buildCoarseImageManifest } from './present.js';
import { transcribeMedia, effectiveAudioEngine, AUDIO_TIMEOUTS, platformTranscriptFields } from './audio.js';
import { probeMedia, resolveFfmpeg } from './stt/host/ffmpeg.js';
import { visualModelPaths } from './visualModels.js';
import { LONG_VIDEO_MIN_SEC, LONG_VIDEO_STOP_MS, LONG_VIDEO_WARNING } from './waitBudget.js';

const round = (n, d = 3) => { const v = Number(n); return Number.isFinite(v) ? +v.toFixed(d) : 0; };

function normalizeCuts(cuts) {
  if (!Array.isArray(cuts)) return [];
  return cuts.map((c) => {
    if (typeof c === 'number') return round(c);
    const t = Number(c?.t ?? c?.time ?? c?.at ?? c?.to);
    return Number.isFinite(t) ? round(t) : null;
  }).filter((v) => v !== null);
}

export function buildSource(job) {
  const base = { kind: 'local', path: job.input, localPath: job.input, name: job.inputName, artifactDir: job.dir };
  const si = job.sourceInfo;
  if (!si) return base;
  return {
    ...base,
    kind: si.kind,
    input: si.input,
    url: si.url,
    pageUrl: si.pageUrl,
    id: si.id,
    ...(si.bvid ? { bvid: si.bvid } : {}),
    ...(si.cid ? { cid: si.cid, page: si.page } : {}),
    title: si.title || '',
    author: si.author || '',
    ...(si.shareTitle ? { shareTitle: si.shareTitle } : {}),
    ...(si.shareTags?.length ? { shareTags: si.shareTags } : {}),
    ...(si.desc ? { desc: si.desc } : {}),
    ...(si.durationMs ? { durationMs: si.durationMs } : {}),
    quality: si.quality || {},
    ...(si.cover ? { cover: si.cover } : {}),
    metadata: si.metadata || {},
    bytes: si.bytes,
    ...(si.segments ? { segments: si.segments } : {}),
    downloadedAt: si.downloadedAt,
  };
}

// 0.17.0: normalize the optional platform cover BEFORE sampling/planning. Success means the cover
// was normalized to PNG AND converted to a raw cell buffer ready for sheet-1 cell 1 (frameNo 0);
// only then does it reserve one cell (c=1). Missing/failed => c=0, old sampling path, no empty slot.
// A later rendering failure must never change the already-decided sampling plan.
export async function prepareCoarseCover(job, { config = {}, manager, log, kit, geometry, extractImageImpl = extractImage } = {}) {
  const ffmpegPath = config.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
  const ffprobePath = config.ffprobePath || process.env.FFPROBE_PATH || 'ffprobe';
  const errors = [];
  const coverRel = job.sourceInfo?.cover?.file || null;
  const writeLog = log || (async (j, m) => manager?.log?.(j, m));
  if (!coverRel) return { ready: false, state: 'not_applicable', coverRel: null, buffer: null, width: 0, height: 0, errors, normalizedFile: null };
  const normalizedFile = 'video/cover.png';
  try {
    if (!geometry || !(geometry.cellW > 0) || !(geometry.cellH > 0)) throw new Error('封面归一化失败：缺少拼图格尺寸');
    await mkdir(join(job.dir, 'video'), { recursive: true });
    const outPath = join(job.dir, normalizedFile);
    const info = await extractImageImpl({ input: join(job.dir, coverRel), outPath, ffmpegPath, ffprobePath });
    let cell;
    try {
      cell = await kit.frames.extractFrameWithFallback({
        input: outPath, at: 0, dur: 0, cellW: geometry.cellW, cellH: geometry.cellH, pick: 'mid', ffmpegPath,
      });
    } catch (e) { throw new Error(`封面转拼图格失败：${String(e?.message ?? e).slice(0, 260)}`); }
    if (!cell?.buffer || cell.buffer.length < geometry.cellW * geometry.cellH * 3) throw new Error('封面转拼图格失败：未得到完整 cellW×cellH 缓冲');
    await writeLog(job, `cover normalized: ${coverRel} -> ${geometry.cellW}x${geometry.cellH}, embed sheet-1 cell-1 frameNo=0 (reserves 1 cell)`);
    return { ready: true, state: 'ok', coverRel, buffer: cell.buffer, width: geometry.cellW, height: geometry.cellH, errors, normalizedFile, sourceWidth: info?.width ?? null, sourceHeight: info?.height ?? null, sourceBytes: info?.bytes ?? null };
  } catch (e) {
    const message = String(e?.message ?? e).slice(0, 300);
    errors.push({ role: 'cover', message });
    await writeLog(job, `cover normalize failed: ${message.slice(0, 200)}`);
    return { ready: false, state: 'failed', coverRel, buffer: null, width: 0, height: 0, errors, normalizedFile: null };
  }
}

/** S4.1 audio-only job: transcribe a local audio file; no coarse frames or sheets are produced. */
export async function runAudioOnly(job, { config, manager, audioRuntime, media, cloudSecrets, signal, transcribe = transcribeMedia }) {
  manager.clearLongVideoDeadline?.(job);
  job.mediaKind = 'audio';
  job.mediaDuration = round(media.durationSeconds);
  await manager.log(job, `audio-only input: ${media.durationSeconds}s ${media.container}/${media.audioCodec}`);
  await manager.setStage(job, 'decoding');
  let transcript;
  try {
    transcript = await transcribe({ input: job.input, jobDir: job.dir, config, audio: audioRuntime, cloudSecrets, signal, onLog: (m) => manager.log(job, m) });
  } catch (e) {
    // Language-neutral stage names keep the failure readable via av_status / coarseText.
    job.failedStage = 'audio';
    throw e;
  }
  const now = new Date().toISOString();
  const timeline = {
    schemaVersion: 'avu.timeline.v2',
    jobId: job.id,
    status: 'audio_ready',
    createdAt: now,
    updatedAt: now,
    source: buildSource(job),
    media: { kind: 'audio', duration: round(media.durationSeconds), container: media.container, audioCodec: media.audioCodec },
    transcript,
    deepViews: [],
  };
  await manager.writeTimeline(job, timeline);
  await manager.setStage(job, 'done', {
    status: 'audio_ready',
    duration: timeline.media.duration,
    timelinePath: join(job.dir, 'timeline.json'),
    audioEngine: transcript.engine,
    transcriptSentences: transcript.sentenceCount,
  });
  await manager.log(job, `audio_ready: engine=${transcript.engine} sentences=${transcript.sentenceCount} total=${transcript.timings?.totalMs}ms`);
  return timeline;
}

export async function runCoarse(job, { ctx, config, manager, audio: audioRuntime, cloudSecrets, signal }) {
  signal?.throwIfAborted?.();
  const started = performance.now();
  const timings = {};

  await manager.setStage(job, 'probing');
  let t = performance.now();
  // S4.3: local audio parsing from the UI (audioOnly) works for both audio files and video files:
  // extract and transcribe the audio track only; no frames/cuts/sheets and no model calls.
  if (job.audioOnly) {
    let audioMedia;
    try {
      const ffmpeg = await resolveFfmpeg(config.ffmpegPath || '');
      audioMedia = await probeMedia(ffmpeg, job.input, { signal, timeoutMs: AUDIO_TIMEOUTS.probeMs });
    } catch (e) {
      if (e?.code === 'job/cancelled' || e?.code === 'env/ffmpeg-timeout') throw e;
      throw new Error(`无法读取可转写的音频：${String(e?.message ?? e).slice(0, 300)}`);
    }
    job.mediaKind = 'audio';
    return runAudioOnly(job, { config, manager, audioRuntime, media: audioMedia, cloudSecrets, signal });
  }
  const sb = await loadStoryboard();
  let probe;
  let probeError = null;
  try { probe = await sb.probeVideo(job.input); } catch (e) { probeError = e; }
  const visualOk = probe && Number(probe.duration) > 0 && Number(probe.width) > 0 && Number(probe.height) > 0;
  if (!visualOk) {
    // Not a usable video: S4.1 also accepts local audio-only files (mp3/wav/m4a/...). Confirm a
    // readable audio stream before routing to transcription; otherwise report the video error.
    let audioMedia = null;
    try {
      const ffmpeg = await resolveFfmpeg(config.ffmpegPath || '');
      audioMedia = await probeMedia(ffmpeg, job.input, { signal, timeoutMs: AUDIO_TIMEOUTS.probeMs });
    } catch (e) {
      if (e?.code === 'job/cancelled' || e?.code === 'env/ffmpeg-timeout') throw e;
      const why = probeError ? String(probeError?.message ?? probeError).slice(0, 200) : '未读到有效视频元数据（duration/width/height）';
      throw new Error(`无法读取有效的视频元数据（duration/width/height），也不是可转写的音频文件：${why}`);
    }
    job.mediaKind = 'audio';
    return runAudioOnly(job, { config, manager, audioRuntime, media: audioMedia, cloudSecrets, signal });
  }
  job.mediaKind = 'video';
  timings.probeMs = Math.round(performance.now() - t);
  job.video = {
    duration: round(probe.duration), width: Number(probe.width), height: Number(probe.height),
    fps: round(probe.fps, 2), rotation: Number(probe.rotation) || 0,
  };
  job.mediaDuration = job.video.duration;
  // 0.16.1: the provisional 600s stop deadline only applies to videos >20min. Once probe proves the
  // duration is <=20min, clear it; for >20min it stays armed from execution start (hard stop).
  if (Number(job.video.duration) <= LONG_VIDEO_MIN_SEC) manager.clearLongVideoDeadline?.(job);
  await manager.log(job, `probe ok: ${job.video.width}x${job.video.height} ${job.video.duration}s ${job.video.fps}fps`);

  // 0.17.0: the cover is normalized BEFORE sampling; c=1 only after a successful normalization
  // (cover.reservedCell). Missing/failed cover => c=0 and the exact old sampling path.
  const kit = await loadStoryboardKit();
  assertStoryboardKit(kit);
  const geometry = coarseRenderGeometry({ job, config, kit });
  const cover = await prepareCoarseCover(job, { config, manager, kit, geometry, log: (j, m) => manager.log(j, m) });
  const coverReady = cover.ready === true;
  // S3.4 duration-tier budget table (min/max hard bounds), 3x5 grid capacity, shared floor sec.
  const sampling = coarseSamplingForDuration(job.video.duration, config, { cover: coverReady ? 1 : 0 });
  await manager.log(job, `coarse sampling: duration=${job.video.duration}s tier=${sampling.tier} minFrames=${sampling.minFrames} tierMaxFrames=${sampling.tierMaxFrames} maxFrames=${sampling.maxFrames} maxSheets=${sampling.maxSheets} cells=${sampling.cellCapacity} coverReserved=${sampling.coverReserved} capacity=${sampling.capacity} floorSec=${sampling.floorSec} integralSeconds=${sampling.integralSeconds}`);
  if (sampling.capacityConflict) {
    throw new Error(`粗看配置冲突：maxSheets=${sampling.maxSheets} 共 ${sampling.cellCapacity} 格（3×5=15 格/张），${sampling.coverReserved ? `平台封面占 1 格后视频采样容量为 ${sampling.capacity} 格` : `视频采样容量为 ${sampling.capacity} 格`}，小于当前时长档 ${sampling.tier} 的最低帧数 minFrames=${sampling.minFrames}。请把 maxSheets 调到至少 ${sampling.minSheetsNeeded}（上限 4）；不会悄悄丢采样、缩格或把封面移到额外第 16 格。`);
  }

  await manager.setStage(job, 'extracting');
  t = performance.now();

  // Cut detection: must be a real runStoryboard (not planOnly) because planOnly skips the
  // default lnn scene detector and falls back to hsv (different cuts). To keep this preflight
  // cheap we cap it to maxFrames=1 / maxSheets=1: we only consume its cuts/threshold/summary;
  // its layout & sheets are discarded. Coarse layout is avu's own 3x5 grid.
  // S4.4: scene weights are downloaded under <audioDataRoot>/models/visual. Pass explicit paths so
  // a custom audioDataRoot is honoured; the storyboard pipeline falls back to HSV (with a note)
  // when the default LNN weight is missing, and errors clearly if trnn was selected without its weight.
  const visualPaths = visualModelPaths(config);
  let cutResult;
  try {
    signal?.throwIfAborted?.();
    cutResult = await sb.runStoryboard({
      input: job.input, from: 0, transcript: 'off', ocr: false, audioStrip: false,
      integral: true, integralSeconds: sampling.integralSeconds,
      maxFrames: 1, maxSheets: 1,
      strategy: 'standard', budget: sampling.budget, maxCanvasSide: sampling.maxCanvasSide,
      liquidModel: visualPaths.lnn, trnnModel: visualPaths.trnn,
      burn: 'index', pick: 'mid', signal,
      lnnPolicy: config.lnnPolicy || 'ratio',
    });
  } catch (e) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : e;
    throw new Error(`粗看切点扫描失败：${e?.message ?? e}`);
  }
  signal?.throwIfAborted?.();
  const cuts = normalizeCuts(cutResult.cuts);
  const sceneInfo = cutResult?.sceneDetector ?? null;
  if (sceneInfo) await manager.log(job, `scene detector: requested=${sceneInfo.requested} applied=${sceneInfo.applied}${sceneInfo.note ? ` | ${sceneInfo.note}` : ''}`);

  // Same mc scan as the cut chain: needed for integral marks (and optional high-score fill).
  t = performance.now();
  let scan;
  try {
    signal?.throwIfAborted?.();
    scan = await sb.scanShots({
      input: job.input, fps: job.video.fps, threshold: 'auto', start: 0, end: job.video.duration,
      minGap: 0, scoreMode: 'mc', ...(config.ffmpegPath ? { ffmpegPath: config.ffmpegPath } : {}), signal,
    });
  } catch (e) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : e;
    throw new Error(`粗看活动扫描失败：${e?.message ?? e}`);
  }
  signal?.throwIfAborted?.();
  timings.storyboardMs = Math.round(t - started);
  const stats = Array.isArray(scan?.stats) ? scan.stats : [];
  if (stats.length === 0) throw new Error('粗看活动扫描未返回逐帧分数，无法计算积分锚点。');
  let marks;
  try {
    marks = sb.integralMarks({
      duration: job.video.duration, series: stats, cuts, start: 0,
      equivSeconds: sampling.integralSeconds, fps: job.video.fps,
    });
  } catch (e) { throw new Error(`粗看积分锚点计算失败：${e?.message ?? e}`); }
  timings.scanMs = Math.round(performance.now() - t);
  await manager.log(job, `coarse anchors: cuts=${cuts.length} marks=${marks.length} (storyboard sampleMarks=${cutResult?.plan?.sampleMarks ?? '?'}) threshold=${cutResult.threshold ?? '?'} scanFps=${job.video.fps}`);

  const plan = planCoarse({
    duration: job.video.duration, cuts, marks,
    minFrames: sampling.minFrames, maxFrames: sampling.maxFrames, floorSec: sampling.floorSec,
    scores: stats, threshold: cutResult?.threshold ?? null, sourceFps: job.video.fps,
  });
  await manager.log(job, `coarse plan: frames=${plan.points.length} counts=${JSON.stringify(plan.counts)} floor=${JSON.stringify(plan.floor)} minSplit=${JSON.stringify(plan.minSplit)} anchorMerged=${plan.anchorMerged}`);

  signal?.throwIfAborted?.();
  t = performance.now();
  const rendered = await renderCoarsePoints({
    job, points: plan.points, maxSheets: sampling.maxSheets,
    config: { budget: sampling.budget, maxCanvasSide: sampling.maxCanvasSide, ffmpegPath: config.ffmpegPath },
    kit,
    cover: coverReady ? { buffer: cover.buffer, w: geometry.cellW, h: geometry.cellH } : null,
  });
  timings.renderMs = Math.round(performance.now() - t);
  const sheets = rendered.sheets;
  if (sheets.length === 0) throw new Error('粗看未产出任何拼图。');

  await mkdir(join(job.dir, 'video'), { recursive: true });
  const sheetFiles = [];
  for (const sheet of sheets) {
    const rel = `video/sheet-${sheet.sheet}.png`;
    await writeFile(join(job.dir, rel), sheet.png);
    sheetFiles.push({
      sheet: sheet.sheet, file: rel, width: sheet.width, height: sheet.height,
      cellW: sheet.cellW, cellH: sheet.cellH, cellUniform: true,
      cols: sheet.cols, rows: sheet.rows, filled: sheet.filled, capacity: sampling.grid.cellsPerSheet,
      cells: sheet.cells.map((c) => ({ cell: c.cell, width: c.width, height: c.height, frameNo: c.frameNo, ...(c.source === 'cover' ? { source: 'cover' } : {}) })),
    });
  }

  // 0.17.0: no separate cover image. If embedded, the cover is already in sheet-1 cell 1.
  const fixedFrames = [];
  timings.fixedMs = 0;
  if (coverReady) await manager.log(job, 'cover embedded: sheet-1 cell-1 frameNo=0 (not a separate image)');

  // Ordered return manifest: sheets only; imageIndex is 1-based return order.
  const coarseImages = buildCoarseImageManifest(fixedFrames, sheetFiles);
  for (const s of sheetFiles) s.imageIndex = coarseImages.find((i) => i.role === 'sheet' && i.sheet === s.sheet)?.imageIndex;

  // Unified coarse frameNo (S3.4 follow-up): platform cover 0 (if any) -> samples 1..N, time-ordered, continuous across sheets.
  const cells = rendered.frames;
  if (cells.length === 0) throw new Error('粗看没有返回任何采样帧，无法构建时间轴。');
  const shots = cells.map((c, idx) => ({
    id: `shot-${idx + 1}`, index: idx + 1, frameNo: c.frameNo, cell: c.cell, sheet: c.sheet,
    start: c.start, end: c.end, frameAt: c.frameAt,
    width: c.width, height: c.height, source: c.source,
  }));
  const frames = cells.map((c, idx) => ({
    id: `frame-${idx + 1}`, shotId: `shot-${idx + 1}`, frameNo: c.frameNo, timestamp: c.frameAt,
    sheet: c.sheet, cell: c.cell, image: `video/sheet-${c.sheet}.png`, width: c.width, height: c.height,
    requestedAt: c.requestedAt, source: c.source,
  }));

  timings.totalMs = Math.round(performance.now() - started);
  const now = new Date().toISOString();
  const coverState = cover.coverRel
    ? (coverReady ? 'ok' : 'failed')
    : (job.sourceInfo ? 'unavailable' : 'not_applicable');
  const coverManifest = coverReady
    ? { embedded: true, sheet: 1, cell: 1, frameNo: 0, file: cover.coverRel, normalizedFile: cover.normalizedFile, width: geometry.cellW, height: geometry.cellH }
    : { embedded: false, state: cover.state, ...(cover.coverRel ? { file: cover.coverRel } : {}), ...(cover.errors.length ? { errors: cover.errors } : {}) };
  const timeline = {
    schemaVersion: 'avu.timeline.v2',
    jobId: job.id,
    status: 'coarse_ready',
    createdAt: now,
    updatedAt: now,
    source: buildSource(job),
    video: { duration: job.video.duration, width: job.video.width, height: job.video.height, fps: job.video.fps },
    // S4.4: scene-detector provenance. When the LNN weight is not downloaded this records the
    // explicit HSV fallback (requested=lnn, applied=hsv, note=...模型管理下载...); omitted for plain hsv.
    ...(sceneInfo ? { sceneDetector: sceneInfo } : {}),
    coarse: {
      numbering: 'cover0-sampled1',
      layout: { kind: 'avu-grid', cols: sampling.grid.cols, rows: sampling.grid.rows, cellsPerSheet: sampling.grid.cellsPerSheet },
      budget: sampling.budget,
      sampling: {
        tier: sampling.tier, durationSec: sampling.durationSec,
        minFrames: sampling.minFrames, tierMaxFrames: sampling.tierMaxFrames, maxFrames: sampling.maxFrames,
        maxSheets: sampling.maxSheets, capacity: sampling.capacity, cellCapacity: sampling.cellCapacity, coverReserved: sampling.coverReserved,
        minSheetsNeeded: sampling.minSheetsNeeded,
        floorSec: sampling.floorSec, integralSeconds: sampling.integralSeconds,
        budget: sampling.budget, maxCanvasSide: sampling.maxCanvasSide,
        counts: plan.counts, anchorCount: plan.anchorCount, anchorMerged: plan.anchorMerged,
        floor: plan.floor, minSplit: plan.minSplit, fill: plan.fill,
      },
      floor: plan.floor,
      cover: coverManifest,
      fixed: { cover: coverState, errors: cover.errors },
      cutCount: cuts.length,
      cuts,
      marks,
      threshold: cutResult?.threshold ?? null,
      cellCount: cells.length,
      sheetCount: sheets.length,
      sheets: sheetFiles,
      images: coarseImages,
      motion: cutResult.summary ?? scan.summary ?? null,
      timings,
    },
    // frameNo: cover (if any) 0 -> samples 1..N (continuous across sheets); no separate fixed first frame.
    fixedFrames,
    shots,
    frames,
    deepViews: [],
  };
  // 0.16.1: videos >20min carry an explicit warning and the 600s stop limit; if the deadline arrived
  // during rendering, the already-rendered sheets are still finalized and audio is skipped.
  if (Number(job.video.duration) > LONG_VIDEO_MIN_SEC) {
    timeline.longVideo = {
      over20min: true, stopLimitSec: Math.round(LONG_VIDEO_STOP_MS / 1000), warning: LONG_VIDEO_WARNING,
      ...(signal?.aborted ? { stoppedAtTimeout: true, stoppedStage: job.stage } : {}),
    };
  }
  // S4.1: optional audio transcription for videos (av_analyze({audio:true})). A transcription
  // failure is reported inside timeline.transcript and never discards the completed coarse result.
  if (job.wantAudio) {
    if (signal?.aborted) {
      timeline.transcript = { status: 'failed', engine: effectiveAudioEngine(config), error: `长视频在停止时限到达后跳过音频转写；${String(LONG_VIDEO_WARNING).replace(/[。]+$/g, '')}。`, code: 'video_long_video_timeout' };
      if (timeline.longVideo) { timeline.longVideo.stoppedAtTimeout = true; timeline.longVideo.stoppedStage = job.stage; }
      timings.audioMs = 0;
      await manager.log(job, 'audio skipped: long-video stop deadline reached; visual coarse result kept');
    } else {
      await manager.setStage(job, 'transcribing');
      t = performance.now();
      try {
        // 0.16.0: platform chapters/summary (Douyin only, non-empty) are copied into the clean file
        // and the full timeline record. Local/Bilibili jobs have neither and omit both fields.
        const platformMeta = { chapters: timeline.source?.metadata?.chapters, summary: timeline.source?.metadata?.summary };
        const transcript = await transcribeMedia({ input: job.input, jobDir: job.dir, config, audio: audioRuntime, cloudSecrets, signal, platformMeta, onLog: (m) => manager.log(job, m) });
        timeline.transcript = { ...transcript, ...platformTranscriptFields(platformMeta), requestedBy: 'av_analyze.audio=true' };
      } catch (e) {
        // Failure writes no audio/transcript.json; full failure details stay in timeline.transcript.
        timeline.transcript = { status: 'failed', engine: effectiveAudioEngine(config), error: String(e?.message ?? e).slice(0, 500), ...(e?.code ? { code: e.code } : {}) };
        if (signal?.aborted && timeline.longVideo) { timeline.longVideo.stoppedAtTimeout = true; timeline.longVideo.stoppedStage = job.stage; }
        await manager.log(job, `audio transcript FAILED (visual coarse result kept): ${timeline.transcript.error}`);
      }
      timings.audioMs = Math.round(performance.now() - t);
    }
    timeline.updatedAt = new Date().toISOString();
  }

  await manager.writeTimeline(job, timeline);
  await manager.setStage(job, 'done', {
    duration: job.video.duration, width: job.video.width, height: job.video.height, fps: job.video.fps,
    sheets: sheets.length, cells: cells.length, fixedFrames: fixedFrames.length, timelinePath: join(job.dir, 'timeline.json'),
  });
  await manager.log(job, `coarse_ready: ${sheets.length} sheet(s), ${cells.length} cell(s), ${fixedFrames.length} fixed frame(s), counts=${JSON.stringify(plan.counts)}, total=${timings.totalMs}ms`);
  return timeline;
}
