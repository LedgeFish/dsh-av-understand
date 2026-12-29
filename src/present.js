// Pure presentation helpers for av_* tool results: ordered image manifest and text mappings.
import { join } from 'node:path';

/** 0.17.0: new tasks return only coarse sheets. A platform cover is embedded in sheet-1 cell 1
 * (frameNo 0) and never appears as a separate image; legacy v2 timelines are read by coarseImagesOf. */
export function buildCoarseImageManifest(_fixedFrames, sheetFiles) {
  const images = [];
  for (const s of sheetFiles || []) {
    images.push({
      imageIndex: images.length + 1, role: 'sheet', file: s.file, sheet: s.sheet,
      width: s.width, height: s.height,
      cellW: s.cellW, cellH: s.cellH, cellUniform: s.cellUniform, cells: s.cells,
    });
  }
  return images;
}

function legacyManifest(timeline) {
  // 0.3.x timelines had no coarse.images; keep av_status readable on old artifacts if ever loaded.
  const imgs = [];
  for (const f of timeline.fixedFrames || []) imgs.push({ imageIndex: imgs.length + 1, role: f.role, file: f.image, label: f.label, isVideoFrame: f.isVideoFrame === true, frameAt: f.frameAt, width: f.width, height: f.height });
  for (const s of timeline.coarse?.sheets || []) imgs.push({ imageIndex: imgs.length + 1, role: 'sheet', file: s.file, sheet: s.sheet, width: s.width, height: s.height, cellW: s.cellW, cellH: s.cellH, cellUniform: s.cellUniform, cells: s.cells });
  return imgs;
}

export function coarseImagesOf(timeline) {
  const listed = timeline?.coarse?.images;
  return Array.isArray(listed) && listed.length ? listed : legacyManifest(timeline || {});
}

/** Human-readable coarse result; image numbers are return order, cell numbers are burned-in sheet cells. */
/** Pointer to the detailed artifact (for programmatic use); the model should not read it just to understand the video. */
function detailPointer(job) {
  return `本次产物详细数据：${join(job.dir, 'timeline.json')}（同目录还有 job.json、run.log 等；只看画面/台词理解视频无需阅读）。`;
}

/**
 * Model-facing coarse result (0.13.0): only what the model needs to look at the video.
 * Images are returned as attachment blocks separately; this text carries the ACTUAL image count of
 * this response (delivery.returnedImages), necessary warnings, the clean transcript pointer, and a
 * pointer to timeline.json for detailed data. When a repeat query returns no images, it must not
 * claim that N images were returned; the delivery note is preserved separately.
 */
export function coarseText(job, pending = false, delivery = null) {
  if (job.status === 'failed') {
    const what = job.mediaKind === 'audio' ? '音频转写' : '粗看';
    return [
      `${what}失败：jobId=${job.id}，失败阶段=${job.failedStage || job.stage}，错误类型=${job.failureCode || '未分类'}，原因=${job.reason || '未知'}${job.retryable ? '（可重试）' : ''}`,
      ...(job.hint ? [`建议：${job.hint}`] : []),
      ...(job.longVideoStop ? [`${job.longVideoStop.knownLong ? '警告（长视频）' : '警告（停止时限）'}：${job.longVideoStop.warning}（已在 ${Math.round((job.longVideoStop.limitMs || 600000) / 1000)} 秒停止时限停止，阶段：${job.longVideoStop.stage || job.failedStage || job.stage || 'unknown'}）`] : []),
      `产物目录：${job.dir}`,
    ].join('\n');
  }
  const running = job.status === 'queued' || job.status === 'running';
  if (running || pending) {
    return `任务仍在处理中：jobId=${job.id}，status=${job.status}，stage=${job.stage}。请稍后调用 av_status({jobId}) 取回结果。`;
  }
  const tl = job.timeline;
  if (!tl) return `任务状态=${job.status}，jobId=${job.id}。`;
  if (tl.status === 'audio_ready' || (!tl.video && tl.transcript)) return audioText(job, tl);

  const images = coarseImagesOf(tl);
  const sheets = images.filter((i) => i.role === 'sheet').length;
  const hasCover = images.some((i) => i.role === 'cover');
  const coverEmbedded = tl.coarse?.cover?.embedded === true;
  const lines = [`粗看完成：jobId=${job.id}`];
  if (images.length) {
    const returned = delivery && Number.isFinite(Number(delivery.returnedImages)) ? Number(delivery.returnedImages) : images.length;
    if (returned === images.length) {
      lines.push(`视频拼图：返回 ${images.length} 张图片（${sheets} 张粗看拼图${hasCover ? ' + 1 张平台封面（非视频帧）' : ''}，按图片顺序）。`);
    } else if (returned === 0) {
      lines.push('视频拼图：本次未附图（完整图片清单/图号映射见 timeline.json）。');
    } else {
      lines.push(`视频拼图：本次附图 ${returned}/${images.length} 张（未附图部分见说明；完整图片清单见 timeline.json）。`);
    }
    if (delivery?.note) lines.push(String(delivery.note));
  }
  if (coverEmbedded) lines.push('平台封面（非视频帧）已拼在 sheet-1 第 1 格（编号 0），不单独返回；视频采样帧从编号 1 开始。');
  if (tl.sceneDetector?.note) lines.push(`警告（场景检测）：${tl.sceneDetector.note}`);
  if (tl.longVideo?.warning) lines.push(`警告（长视频）：${tl.longVideo.warning}${tl.longVideo.stoppedAtTimeout ? '（已在停止时限到达时停止后续阶段；已生成的粗看结果保留）' : ''}`);
  if (tl.transcript) lines.push(...transcriptNotice(job, tl.transcript));
  lines.push(detailPointer(job));
  lines.push('需要更仔细看某段画面时，再调用 av_inspect({jobId, ...})。');
  return lines.join('\n');
}

/** 0.16.0: no timestamped dialogue injection. Success only points at the clean transcript file. */
export function transcriptNotice(job, t) {
  if (!t) return [];
  if (t.status === 'failed') {
    if (t.code === 'video_long_video_timeout') {
      return ['警告（音频转写）：长视频在停止时限到达后未转写，未写清洁 transcript；已生成的粗看画面保留。'];
    }
    const error = String(t.error || '未知原因').replace(/[。]+$/g, '');
    return [`警告（音频转写）：失败（engine=${t.engine || '?'}）：${error}。粗看画面不受影响；可在模型管理检查引擎/模型，或显式传 audio:false 跳过音频。`];
  }
  const sentences = Array.isArray(t.sentences) ? t.sentences : [];
  const count = t.sentenceCount ?? sentences.length;
  const file = join(job?.dir || '.', 'audio', 'transcript.json');
  return [`台词：共 ${count} 句，见 ${file}（仅 index/text；平台 chapters/summary 若有也在此文件）。`];
}

/** S4.1 audio-only result text (no pictures, no coarse timeline). */
export function audioText(job, tl) {
  const t = tl.transcript || {};
  const lines = [
    `音频转写完成：jobId=${job.id}`,
    ...transcriptNotice(job, t),
    '本任务没有画面，不能调用 av_inspect。',
    detailPointer(job),
  ];
  return lines.join('\n');
}

/** Model-facing inspect result (0.13.0): image count, necessary warnings, and the artifact pointer only. */
export function inspectText(job, view, { imageNote = '' } = {}) {
  const images = view.images || [];
  const lines = [`精看完成：jobId=${job.id}（${view.id}，返回 ${images.length} 张放大拼图，按图片顺序）。`];
  if (imageNote) lines.push(`警告：${imageNote}`);
  const count = job.timeline?.deepViews?.length ?? 0;
  lines.push(`已追加到精看记录（deepViews 共 ${count} 条），粗看结果未被覆盖。`);
  lines.push(detailPointer(job));
  lines.push('需要继续看其他片段时，可再次调用 av_inspect({jobId, ...})。');
  return lines.join('\n');
}
