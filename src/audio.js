// S4.1 audio inlining + T2 cloud ASR (0.14.0): avu transcribes a local media file's audio track
// with its own vendored voice-to-text 0.2.2 ASR core (Silero VAD -> chunks -> Paraformer/SenseVoice)
// or, only when explicitly enabled by the user, one of the five cloud ASR providers
// (src/cloudAsr.js). No diarization, no model calls.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { EngineClient } from './stt/host/engine.js';
import { ModelStore } from './stt/host/model-store.js';
import { decodeToWav, probeMedia, resolveFfmpeg } from './stt/host/ffmpeg.js';
import { nodeSpawnFn } from './stt/host/process.js';
import { buildChunks, guessLanguage } from './stt/shared/align.js';
import { catalogEntry, MODEL_ORIGINS } from './stt/shared/models.js';
import { resolveTranscriptionEngine, assertCloudReady, transcribeCloud } from './cloudAsr.js';

export const AUDIO_ENGINES = Object.freeze(['sensevoice', 'paraformer']);
export const AUDIO_MODELS = Object.freeze({ sensevoice: 'sensevoice-small-int8', paraformer: 'paraformer-zh-2023-09-14' });

// H-1 (0.15.1): per-stage safety bounds. They are deliberately generous for large local files but
// guarantee that a stuck ffmpeg/worker cannot hold the serial job queue forever.
export const AUDIO_TIMEOUTS = Object.freeze({
  probeMs: 60_000,
  decodeMs: 30 * 60_000,
  vadMs: 10 * 60_000,
  asrMs: 30 * 60_000,
});

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 3) => { const n = Number(v); return Number.isFinite(n) ? +n.toFixed(d) : 0; };

export function effectiveAudioEngine(config = {}) {
  return AUDIO_ENGINES.includes(config.audioEngine) ? config.audioEngine : 'sensevoice';
}

/**
 * 0.16.0 audio default at the av_analyze tool layer: local videos default ON; if cloud ASR is
 * explicitly enabled, omitted audio means no transcription/upload (explicit audio:true still uploads).
 * Explicit false always wins. JobManager and /parse keep their own explicit semantics.
 */
export function resolveAnalyzeAudio(audioArg, config = {}) {
  if (audioArg === false) return false;
  if (audioArg === true) return true;
  return config?.cloudAsrEnabled !== true;
}

/** Platform-only optional fields for transcript views; empty arrays/strings are omitted, never invented. */
export function platformTranscriptFields(platformMeta = {}) {
  const out = {};
  const chapters = Array.isArray(platformMeta?.chapters)
    ? platformMeta.chapters.map((c) => String(c ?? '').trim()).filter(Boolean)
    : [];
  if (chapters.length) out.chapters = chapters;
  const summary = typeof platformMeta?.summary === 'string' ? platformMeta.summary.trim() : '';
  if (summary) out.summary = summary;
  return out;
}

/** Clean model-reading transcript: sentences only {index,text} plus optional non-empty platform fields. */
export function cleanTranscript(transcript, platformMeta = {}) {
  return {
    sentences: (Array.isArray(transcript?.sentences) ? transcript.sentences : [])
      .map((s) => ({ index: s.index, text: String(s.text ?? '') })),
    ...platformTranscriptFields(platformMeta),
  };
}

/** Write the only audio/transcript.json artifact (model-readable clean copy); full record stays in memory/timeline. */
export async function writeCleanTranscript(jobDir, transcript, platformMeta = {}) {
  const clean = cleanTranscript(transcript, platformMeta);
  await writeFile(join(jobDir, 'audio', 'transcript.json'), JSON.stringify(clean, null, 2), 'utf8');
  return clean;
}

/** avu's own model data root: <plugin dir> (its models/ subfolder stores model dirs). */
export const DEFAULT_AUDIO_DATA_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
export function audioDataRoot(config = {}) {
  const explicit = String(config.audioDataRoot || process.env.AVU_AUDIO_DATA_ROOT || '').trim();
  if (explicit) return explicit;
  return DEFAULT_AUDIO_DATA_ROOT;
}

export function parseAudioOrigins(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  const urls = list.map((s) => String(s).trim()).filter(Boolean);
  return urls.length ? urls : [...MODEL_ORIGINS];
}

/** Shared ASR worker for this plugin instance. Native inference runs in a child process. */
export function createAudioRuntime({ log } = {}) {
  const workerPath = fileURLToPath(new URL('./stt/worker/main.js', import.meta.url));
  const spawn = (argv, options = {}) => nodeSpawnFn(argv, { ...options, env: { ...process.env, ...(options.env || {}) } });
  const engine = new EngineClient({ spawn, workerPath, cwd: dirname(workerPath), log: (m) => { try { log?.(`[audio] ${m}`); } catch { /* logging is optional */ } }, idleMs: 10 * 60_000 });
  return { engine, workerPath, dispose: () => engine.stop() };
}

/** First existing file among names in dir. */
async function firstFile(dir, names) {
  for (const name of names) {
    try { const s = await import('node:fs/promises').then((fs) => fs.stat(join(dir, name))); if (s.isFile()) return name; } catch { /* next */ }
  }
  throw new Error(`音频模型文件缺失：${dir} 下找不到 ${names.join(' 或 ')}`);
}

/**
 * Normalize ASR segments to sentence-level records (index/start/end/text only).
 * Per-word/subword tokens returned by the worker are intentionally dropped (0.12.1):
 * they are not used by avu and only bloated transcript.json. Sentence start/end are
 * already provided by the worker, so removing tokens does not change timing.
 * @param {any[]} segments @param {number} durationSec
 * @returns {{index:number,start:number,end:number,text:string}[]}
 */
export function normalizeTranscriptSegments(segments, durationSec) {
  return (Array.isArray(segments) ? segments : [])
    .map((s) => ({
      start: round(clamp(num(s.start, 0), 0, durationSec), 3),
      end: round(clamp(num(s.end, 0), 0, durationSec), 3),
      text: String(s.text ?? '').trim(),
    }))
    .filter((s) => s.text && s.end > s.start)
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((s, i) => ({ index: i + 1, ...s }));
}

/**
 * Decode and transcribe the first audio stream of `input`.
 * @returns {Promise<object>} full transcript record; audio/transcript.json receives the clean copy
 */
export async function transcribeMedia({ input, jobDir, config = {}, audio, onLog, signal, cloudSecrets, platformMeta = {} } = {}) {
  if (!audio?.engine) throw new Error('音频运行时未初始化：无法转写。');
  const started = performance.now();
  const timings = {};
  const log = (m) => { try { onLog?.(m); } catch { /* optional */ } };
  signal?.throwIfAborted?.();
  // T2: explicit cloud opt-in only. Default config resolves to the local engine; cloud upload happens
  // only when cloudAsrEnabled === true and a valid cloudEngine is selected.
  const route = resolveTranscriptionEngine(config);
  const engineName = route.kind === 'cloud' ? route.provider : route.engine;
  if (route.kind === 'cloud') {
    // Check credential completeness before any audio upload / local decode work; never send a partial request.
    await assertCloudReady(route.provider, cloudSecrets);
    log(`audio engine: cloud/${route.provider} (explicitly enabled)`);
  }
  const dataRoot = audioDataRoot(config);
  const models = new ModelStore(dataRoot, { origins: parseAudioOrigins(config.audioModelOrigins), log: (m) => log(`model: ${m}`) });
  const ffmpeg = await resolveFfmpeg(config.ffmpegPath || '');

  let t = performance.now();
  const media = await probeMedia(ffmpeg, input, { signal, timeoutMs: AUDIO_TIMEOUTS.probeMs });
  timings.probeMs = Math.round(performance.now() - t);
  log(`audio probe ok: ${media.durationSeconds}s ${media.container}/${media.audioCodec}`);

  // Install (if needed) every model this engine uses. Existing installs are only size-checked.
  t = performance.now();
  // Cloud mode still uses local Silero VAD to split speech into chunks; local ASR models are not needed.
  const entries = [catalogEntry('vad', 'silero')];
  if (route.kind === 'local') {
    if (engineName === 'paraformer') entries.push(catalogEntry('paraformer', 'zh-2023-09-14'), catalogEntry('punctuation', 'ct-transformer-zh-en-2024-04-12'));
    else entries.push(catalogEntry('sensevoice', 'small'));
  }
  const dirs = {};
  for (const entry of entries) {
    const key = `${entry.kind}/${entry.id}`;
    if (!(await models.status(entry.kind, entry.id)).installed) log(`audio model install start: ${entry.label} (${Math.round(entry.size / 1048576)} MB)`);
    dirs[key] = await models.ensure(entry.kind, entry.id, { signal });
  }
  timings.modelMs = Math.round(performance.now() - t);

  const audioDir = join(jobDir, 'audio');
  await mkdir(audioDir, { recursive: true });
  const wavPath = join(audioDir, 'audio-16k.wav');
  t = performance.now();
  await decodeToWav(ffmpeg, input, wavPath, { durationSeconds: media.durationSeconds, signal, timeoutMs: AUDIO_TIMEOUTS.decodeMs });
  timings.decodeMs = Math.round(performance.now() - t);

  try {
    // Silero VAD finds speech spans; chunks merge them up to the ASR chunk limit.
    t = performance.now();
    const vad = await audio.engine.request('/vad', {
      model: join(dirs['vad/silero'], 'silero_vad.onnx'), wavPath,
      threshold: clamp(num(config.audioVadThreshold, 0.5), 0.05, 0.95),
      minSilence: clamp(num(config.audioVadMinSilenceSec, 0.5), 0.1, 2),
      minSpeech: clamp(num(config.audioVadMinSpeechSec, 0.25), 0.05, 1),
      maxSpeech: clamp(num(config.audioVadMaxSpeechSec, 15), 5, 60),
    }, { signal, timeoutMs: AUDIO_TIMEOUTS.vadMs });
    timings.vadMs = Math.round(performance.now() - t);
    const spans = Array.isArray(vad.spans) ? vad.spans : [];
    if (spans.length === 0) throw Object.assign(new Error('音频转写未检测到语音（VAD 无语音段），可能是无人声或静音文件。'), { code: 'env/no-audio-stream' });
    const chunks = buildChunks(spans, [], { maxSeconds: clamp(num(config.audioChunkMaxSeconds, 30), 10, 60), mergeGapSeconds: 1 });
    if (chunks.length === 0) throw Object.assign(new Error('音频转写未生成任何识别分块。'), { code: 'env/no-audio-stream' });

    t = performance.now();
    let rawSegments; let resultModel; let resultLanguage;
    if (route.kind === 'cloud') {
      const cloud = await transcribeCloud({
        provider: route.provider, config, secrets: cloudSecrets, chunks, wavPath,
        signal, onLog: log,
      });
      timings.asrMs = Math.round(performance.now() - t);
      rawSegments = cloud.segments;
      resultModel = cloud.model || route.provider;
      resultLanguage = cloud.language || '';
    } else {
      const body = { wavPath, engine: engineName, numThreads: clamp(Math.round(num(config.audioMaxThreads, 4)), 1, 32), units: chunks, chunkSeconds: 15 };
      if (engineName === 'paraformer') {
        const dir = dirs['paraformer/zh-2023-09-14'];
        const pdir = dirs['punctuation/ct-transformer-zh-en-2024-04-12'];
        body.files = { model: join(dir, 'model.int8.onnx'), tokens: join(dir, 'tokens.txt') };
        body.punctModel = join(pdir, await firstFile(pdir, ['model.int8.onnx', 'model.onnx']));
      } else {
        const dir = dirs['sensevoice/small'];
        body.files = { model: join(dir, 'model.int8.onnx'), tokens: join(dir, 'tokens.txt') };
      }
      const res = await audio.engine.request('/asr', body, { signal, timeoutMs: AUDIO_TIMEOUTS.asrMs });
      timings.asrMs = Math.round(performance.now() - t);
      rawSegments = res.segments;
      resultModel = AUDIO_MODELS[engineName] || engineName;
      resultLanguage = engineName === 'paraformer' ? 'zh' : '';
    }

    const durationSec = round(media.durationSeconds);
    const sentences = normalizeTranscriptSegments(rawSegments, durationSec);
    if (sentences.length === 0) throw new Error('音频转写完成但未返回任何带时间戳的文本（识别结果为空）。');
    const fullText = sentences.map((s) => s.text).join('');
    timings.totalMs = Math.round(performance.now() - started);
    const transcript = {
      status: 'ok',
      engine: engineName,
      model: resultModel,
      language: resultLanguage || guessLanguage(fullText) || 'auto',
      durationSec,
      container: media.container,
      audioCodec: media.audioCodec,
      dataRoot,
      speechSpanCount: spans.length,
      chunkCount: chunks.length,
      sentenceCount: sentences.length,
      text: fullText,
      sentences,
      transcriptFile: 'audio/transcript.json',
      timings,
    };
    // 0.16.0: audio/transcript.json is the clean, model-readable copy (sentence index/text + optional
    // platform chapters/summary). The full timestamped record is returned for timeline.transcript and
    // is not written a second time; no transcript.txt and no word tokens.
    await writeCleanTranscript(jobDir, transcript, platformMeta);
    log(`audio transcript ok: engine=${engineName} sentences=${sentences.length} total=${timings.totalMs}ms`);
    return transcript;
  } finally {
    // The 16 kHz wav is only an intermediate (about 2 MB/min); transcript.json is the artifact.
    await rm(wavPath, { force: true }).catch(() => {});
  }
}
