// Pure presentation helpers for av_* tool results: ordered image manifest and text mappings.
import { join } from 'node:path';

/** Ordered images returned to the calling model: cover (if any) -> first -> coarse sheets. */
export function buildCoarseImageManifest(fixedFrames, sheetFiles) {
  const images = [];
  for (const f of fixedFrames || []) {
    images.push({
      imageIndex: images.length + 1, role: f.role, file: f.image, label: f.label,
      isVideoFrame: f.isVideoFrame === true, frameAt: f.frameAt,
      width: f.width, height: f.height,
    });
  }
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
 * Images are returned as attachment blocks separately; this text carries the image count, necessary
 * warnings, the audio lines (when transcription was requested), and a pointer to timeline.json for
 * any detailed data. Shot lists, budgets, frameNo tables, hot-comment status etc. stay in the artifact.
 */
export function coarseText(job, pending = false) {
  if (job.status === 'failed') {
    const what = job.mediaKind === 'audio' ? '音频转写' : '粗看';
    return [
      `${what}失败：jobId=${job.id}，失败阶段=${job.failedStage || job.stage}，错误类型=${job.failureCode || '未分类'}，原因=${job.reason || '未知'}${job.retryable ? '（可重试）' : ''}`,
      ...(job.hint ? [`建议：${job.hint}`] : []),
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
  const lines = [`粗看完成：jobId=${job.id}`];
  if (images.length) {
    lines.push(`视频拼图：返回 ${images.length} 张图片（${sheets} 张粗看拼图${hasCover ? ' + 1 张平台封面（非视频帧）' : ''}，按图片顺序）。`);
  }
  if (tl.sceneDetector?.note) lines.push(`警告（场景检测）：${tl.sceneDetector.note}`);
  if (tl.transcript) lines.push(...transcriptLines(tl.transcript));
  lines.push(detailPointer(job));
  lines.push('需要更仔细看某段画面时，再调用 av_inspect({jobId, ...})。');
  return lines.join('\n');
}

/** S4.1 audio: sentence-level transcript lines for tool text (no captions/answers are generated). */
export function transcriptLines(t) {
  if (!t || t.status === 'failed') {
    return [`警告（音频转写）：失败（engine=${t?.engine || '?'}）：${t?.error || '未知原因'}。粗看画面不受影响；可去掉 audio:true 或修复后重试。`];
  }
  const sentences = Array.isArray(t.sentences) ? t.sentences : [];
  const lines = [`音频台词（句级时间，秒；共 ${t.sentenceCount ?? sentences.length} 句）：`];
  for (const s of sentences) lines.push(`- #${s.index} | ${Number(s.start).toFixed(3)}-${Number(s.end).toFixed(3)}s | ${s.text}`);
  if (sentences.length === 0 && t.text) lines.push(String(t.text));
  return lines;
}

/** S4.1 audio-only result text (no pictures, no coarse timeline). */
export function audioText(job, tl) {
  const t = tl.transcript || {};
  const lines = [
    `音频转写完成：jobId=${job.id}`,
    ...transcriptLines(t),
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
