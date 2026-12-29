// Job queue and artifact layout for dsh-av-understand.
// One av_analyze call owns one timestamped artifact folder; jobs run serially.

import { mkdir, writeFile, appendFile, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { detectPlatform, extractLastUrl, parseShareText } from './links.js';
import { LONG_VIDEO_MIN_SEC, LONG_VIDEO_STOP_MS, LONG_VIDEO_WARNING } from './waitBudget.js';

const pad = (n) => String(n).padStart(2, '0');
// S4.1: audio-only local files go straight to transcription. Extension is only a hint; the
// actual stream layout is confirmed by ffprobe/ffmpeg during the job.
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma', '.amr', '.aiff', '.aif', '.mka', '.webm']);
export function isLikelyAudioFile(file) { return AUDIO_EXTENSIONS.has(extname(String(file || '')).toLowerCase()); }
export function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function safeName(name) {
  const cleaned = String(name || 'video')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 60);
  return cleaned || 'video';
}

function summarize(job) {
  const { attachments, timeline, ...rest } = job;
  return rest;
}

export class JobManager {
  constructor({ outputRoot, logger, onJob, maxFinishedJobs, longVideoStopMs, history = null } = {}) {
    if (!outputRoot) throw new Error('avu: outputRoot is required');
    this.outputRoot = resolve(outputRoot);
    this.logger = logger || (() => {});
    this.onJob = onJob;
    this.jobs = new Map();
    this.queue = [];
    this.running = false;
    /** @type {Map<string, AbortController>} per-job cancellation signal, cleaned when the job ends */
    this.controllers = new Map();
    /** @type {Map<string, ReturnType<typeof setTimeout>>} per-job execution deadline timers */
    this.deadlines = new Map();
    this.longVideoStopMs = Number.isFinite(longVideoStopMs) && longVideoStopMs > 0 ? Math.floor(longVideoStopMs) : LONG_VIDEO_STOP_MS;
    // Low-risk memory bound: keep plenty of terminal jobs for av_status/av_inspect, but never grow forever.
    this.maxFinishedJobs = Number.isFinite(maxFinishedJobs) && maxFinishedJobs >= 0 ? Math.floor(maxFinishedJobs) : 500;
    /** P4: optional independent task-history store; JobManager is its only producer. */
    this.history = history;
  }

  async init() { await mkdir(this.outputRoot, { recursive: true }); }

  async submit(input, options = {}) {
    const raw = String(input ?? '').trim().replace(/^"|"$/g, '');
    if (!raw) throw new Error('input 不能为空：请传入本地视频路径，或抖音/B站分享链接或分享文案。');
    // Platform share texts end with the actual link; the surrounding text carries title/tags.
    const share = parseShareText(raw);
    const url = share?.url ?? extractLastUrl(raw);
    const platform = share?.platform ?? (url ? detectPlatform(url) : null);

    // Local path: file must exist. URL (supported or not): fail inside the job with a classified error.
    let videoPath = null;
    if (!url) {
      videoPath = resolve(raw);
      if (!existsSync(videoPath)) throw new Error(`找不到本地视频：${videoPath}（也不是可识别的 http/https 链接）`);
      const info = await stat(videoPath);
      if (!info.isFile()) throw new Error(`不是文件：${videoPath}`);
      if (info.size === 0) throw new Error(`视频文件为空：${videoPath}`);
    }

    const base = url
      ? safeName(platform === 'douyin' ? '抖音' : platform === 'bilibili' ? '哔哩哔哩' : '链接')
      : safeName(basename(videoPath, extname(videoPath)));
    const rootStamp = stamp();
    let dir;
    let suffix = 0;
    for (;;) {
      const leaf = suffix === 0 ? `${base}_${rootStamp}` : `${base}_${rootStamp}-${suffix + 1}`;
      dir = join(this.outputRoot, leaf);
      try { await mkdir(dir); break; } catch (e) { if (e?.code !== 'EEXIST' || suffix > 50) throw e; suffix += 1; }
    }
    // Artifact layout (0.11.0): video/ holds sheet-N and inspect-N mosaics; audio/ holds the
    // transcript files; run.log, job.json and timeline.json live directly in the job root.
    await mkdir(join(dir, 'video'), { recursive: true });
    await mkdir(join(dir, 'audio'), { recursive: true });

    const now = new Date();
    const job = {
      id: `avu-${stamp(now)}-${randomUUID().slice(0, 8)}`,
      input: url || videoPath,
      inputRaw: raw,
      inputName: url ? (url.split('/').pop() || 'link') : basename(videoPath),
      inputKind: url ? 'url' : 'local',
      ...(url ? { inputUrl: url, platform: platform || 'unknown' } : {}),
      ...(url && share ? { inputShare: { title: share.shareTitle, tags: share.shareTags } } : {}),
      dir,
      status: 'queued',
      stage: 'queued',
      mediaKind: url ? 'video' : (isLikelyAudioFile(videoPath) ? 'audio' : 'video'),
      ...(options?.audio === true ? { wantAudio: true } : {}),
      ...(options?.audioOnly === true ? { audioOnly: true } : {}),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      attempt: 1,
      sequence: this.jobs.size + 1,
    };
    this.jobs.set(job.id, job);
    // M-1: persist is the commit point. If it fails, remove the job and its just-created folder so
    // there is no queued zombie that would block cleanup/migration forever.
    try {
      await this.persist(job);
    } catch (e) {
      this.jobs.delete(job.id);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    await this.log(job, url ? `queued url(${platform || 'unknown'}) ${url}` : `queued local ${videoPath}`);
    this.controllers.set(job.id, new AbortController());
    this.queue.push(job);
    void this.drain();
    return job;
  }

  get(id) {
    const job = this.jobs.get(String(id || ''));
    if (!job) throw new Error(`未找到任务 ${id}；可能 jobId 写错或插件已重载。`);
    return job;
  }

  /** Arm the hard execution deadline for long videos. It starts when the job actually starts running. */
  armLongVideoDeadline(job, ms = this.longVideoStopMs) {
    this.clearLongVideoDeadline(job);
    const limit = Number(ms);
    if (!(limit > 0)) return;
    const timer = setTimeout(() => {
      this.deadlines.delete(job.id);
      const controller = this.controllers.get(job.id);
      if (!controller || controller.signal.aborted) return;
      const duration = Number(job.video?.duration ?? job.mediaDuration);
      const durationKnown = Number.isFinite(duration) && duration > 0;
      const knownLong = durationKnown && duration > LONG_VIDEO_MIN_SEC;
      const seconds = Math.round(limit / 1000);
      // 0.17.0: only claim ">20min" when the duration has actually been measured. Before probe (or for
      // a measured short video whose provisional timer fired) the wording must stay neutral.
      const warning = knownLong
        ? LONG_VIDEO_WARNING
        : (durationKnown
          ? '任务在停止时限到达时已停止（视频时长未超过20min，停止来自长视频保护计时器）。'
          : '任务在停止时限到达时已停止；视频是否超过20min尚未确认。');
      const message = knownLong
        ? `视频时长大于20min（${duration.toFixed(1)}s），解析在 ${seconds} 秒停止时限到达，已停止；${LONG_VIDEO_WARNING}`
        : `解析在 ${seconds} 秒停止时限到达，已停止；${warning}`;
      const err = Object.assign(new Error(message), {
        code: 'video_long_video_timeout', retryable: false,
        hint: knownLong
          ? '长视频在停止时限到达时停止；已生成的粗看画面会保留，尚未生成的阶段不再继续。如需完整结果可缩短素材后重试，或先关闭 audio 以节省时间。'
          : '任务在停止时限到达时停止；已生成的粗看画面会保留，尚未生成的阶段不再继续。',
      });
      job.longVideoStop = { at: new Date().toISOString(), limitMs: limit, stage: job.stage, knownLong, warning, message };
      controller.abort(err);
      void this.log(job, `long-video stop deadline reached (${seconds}s) at stage=${job.stage}; aborting job`);
    }, limit);
    if (typeof timer.unref === 'function') timer.unref();
    this.deadlines.set(job.id, timer);
  }

  clearLongVideoDeadline(job) {
    const id = typeof job === 'string' ? job : job?.id;
    const timer = this.deadlines.get(id);
    if (timer == null) return;
    try { clearTimeout(timer); } catch { /* ignore */ }
    this.deadlines.delete(id);
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        const controller = this.controllers.get(job.id);
        // Provisional hard stop for long videos. runCoarse clears this once probe proves duration <=20min
        // (or runAudioOnly clears it for audio-only jobs). It covers slow URL resolution/download too.
        this.armLongVideoDeadline(job);
        try {
          await this.onJob(job, { signal: controller?.signal });
        } catch (e) {
          const stage = job.failedStage || job.stage || 'unknown';
          job.status = 'failed';
          job.failedStage = stage;
          job.reason = String(e?.message ?? e);
          if (typeof e?.code === 'string' && /^[a-z_]+$/.test(e.code)) job.failureCode = e.code;
          if (e?.retryable === true) job.retryable = true;
          if (e?.hint) job.hint = String(e.hint);
          job.updatedAt = new Date().toISOString();
          await this.log(job, `FAILED at ${stage}${job.failureCode ? ` [${job.failureCode}]` : ''}: ${job.reason}`);
          await this.persist(job).catch(() => {});
        } finally {
          this.clearLongVideoDeadline(job);
          this.controllers.delete(job.id);
        }
      }
    } finally {
      this.running = false;
      this.pruneFinishedJobs();
      if (this.queue.length > 0) void this.drain();
    }
  }

  /** Keep only the most recent terminal jobs (insertion order = oldest first). Active/queued jobs are never removed. */
  pruneFinishedJobs(max = this.maxFinishedJobs) {
    const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : this.maxFinishedJobs;
    const terminal = new Set(['coarse_ready', 'deep_ready', 'audio_ready', 'failed']);
    const finished = [...this.jobs.values()].filter((j) => terminal.has(j.status));
    let excess = finished.length - limit;
    if (excess <= 0) return;
    for (const job of finished) {
      if (excess <= 0) break;
      this.jobs.delete(job.id);
      excess -= 1;
    }
  }

  async setStage(job, stage, extra = {}) {
    const { status: explicitStatus, ...rest } = extra;
    job.stage = stage;
    job.status = explicitStatus || (stage === 'done' ? 'coarse_ready' : 'running');
    Object.assign(job, rest);
    job.updatedAt = new Date().toISOString();
    await this.log(job, `stage=${stage}${extra.note ? ` (${extra.note})` : ''}`);
    await this.persist(job);
  }

  async persist(job) {
    await writeFile(join(job.dir, 'job.json'), JSON.stringify(summarize(job), null, 2), 'utf8');
    // P4: record after the job commit point. The history store has its own serialized writer and never
    // throws into the job path; a failed history write leaves dirty state for the next update.
    try { const p = this.history?.record?.(job, { timeline: job.timeline || null }); if (p && typeof p.catch === 'function') p.catch(() => {}); }
    catch (e) { try { this.logger(`[avu history] record failed: ${String(e?.message ?? e)}`); } catch { /* ignore */ } }
  }

  async writeTimeline(job, timeline) {
    job.timeline = timeline;
    job.updatedAt = new Date().toISOString();
    await writeFile(join(job.dir, 'timeline.json'), JSON.stringify(timeline, null, 2), 'utf8');
    await this.persist(job);
  }

  async log(job, message) {
    const line = `[${new Date().toISOString()}] ${message}\n`;
    try { await appendFile(join(job.dir, 'run.log'), line, 'utf8'); } catch { /* logging must not fail a job */ }
    try { this.logger(`[avu ${job.id}] ${message}`); } catch { /* ignore */ }
  }
}
