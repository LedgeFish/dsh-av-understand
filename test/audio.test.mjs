import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DEFAULTS, readConfig } from '../src/config.js';
import { effectiveAudioEngine, audioDataRoot, DEFAULT_AUDIO_DATA_ROOT, parseAudioOrigins, AUDIO_ENGINES, normalizeTranscriptSegments, cleanTranscript, platformTranscriptFields, writeCleanTranscript, resolveAnalyzeAudio } from '../src/audio.js';
import { audioText, transcriptNotice, coarseText } from '../src/present.js';
import { isLikelyAudioFile } from '../src/jobs.js';

const fakeTranscript = (overrides = {}) => ({
  status: 'ok', engine: 'sensevoice', model: 'sensevoice-small-int8', language: 'zh',
  durationSec: 10, sentenceCount: 2,
  sentences: [
    { index: 1, start: 0, end: 1.2, text: '你好。' },
    { index: 2, start: 1.2, end: 3.5, text: '世界。' },
  ],
  timings: { probeMs: 1, modelMs: 1, decodeMs: 2, vadMs: 3, asrMs: 4, totalMs: 11 },
  transcriptFile: 'audio/transcript.json',
  ...overrides,
});

test('0.16.0: audio defaults/schema keys exist; local video transcription defaults ON, cloud requires explicit true', () => {
  assert.equal(DEFAULTS.audioEngine, 'sensevoice');
  assert.deepEqual([...AUDIO_ENGINES], ['sensevoice', 'paraformer']);
  assert.equal(DEFAULTS.audioMaxThreads, 4);
  assert.equal(DEFAULTS.audioChunkMaxSeconds, 30);
  assert.equal(DEFAULTS.audioVadThreshold, 0.5);
  assert.equal(DEFAULTS.audioVadMinSilenceSec, 0.5);
  assert.equal(DEFAULTS.audioVadMinSpeechSec, 0.25);
  assert.equal(DEFAULTS.audioVadMaxSpeechSec, 15);
  assert.equal(effectiveAudioEngine({}), 'sensevoice');
  assert.equal(effectiveAudioEngine({ audioEngine: 'paraformer' }), 'paraformer');
  assert.equal(effectiveAudioEngine({ audioEngine: 'bogus' }), 'sensevoice');
  const cfg = readConfig({ audioEngine: { get: () => 'paraformer' }, audioMaxThreads: { get: () => 8 } });
  assert.equal(cfg.audioEngine, 'paraformer');
  assert.equal(cfg.audioMaxThreads, 8);
  assert.equal('audioTranscribeVideos' in DEFAULTS, false, 'video audio stays an av_analyze argument, not a hidden default');
});

test('S4.1: model data root defaults to <plugin dir> (models/ inside) and origins accept overrides', () => {
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = 'C:/fake-dsh-home';
  assert.equal(DEFAULT_AUDIO_DATA_ROOT, fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, ''));
  assert.equal(audioDataRoot({}), DEFAULT_AUDIO_DATA_ROOT);
  assert.equal(audioDataRoot({ audioDataRoot: 'D:/avu-models' }), 'D:/avu-models');
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
  const defaults = parseAudioOrigins('');
  assert.ok(defaults.includes('https://modelscope.cn'));
  assert.ok(defaults.includes('https://hf-mirror.com'));
  assert.deepEqual(parseAudioOrigins('https://hf-mirror.com/'), ['https://hf-mirror.com/']);
});

test('0.16.0: audio-only text points to the clean transcript file without timestamped dialogue', () => {
  const job = { id: 'avu-test', inputName: 'a.mp3', dir: 'D:/out/a', status: 'audio_ready', stage: 'done' };
  const tl = { status: 'audio_ready', source: { kind: 'local', name: 'a.mp3' }, media: { kind: 'audio', duration: 10, container: 'mp3', audioCodec: 'mp3' }, transcript: fakeTranscript(), deepViews: [] };
  const text = audioText(job, tl);
  assert.match(text, /音频转写完成：jobId=avu-test/);
  assert.match(text, /台词：共 2 句，见 D:[\\/]out[\\/]a[\\/]audio[\\/]transcript\.json/);
  assert.match(text, /仅 index\/text/);
  assert.doesNotMatch(text, /#1 \||0\.000-1\.200s|1\.200-3\.500s/);
  assert.match(text, /本任务没有画面，不能调用 av_inspect/);
  assert.match(text, /本次产物详细数据：D:[\\/]out[\\/]a[\\/]timeline\.json/);
  assert.match(text, /只看画面\/台词理解视频无需阅读/);
  assert.doesNotMatch(text, /engine=|model=|总耗时|词级|transcript\.txt/);
});

test('S4.1: coarseText routes audio-only timelines to audio text and labels audio failures', () => {
  const baseJob = { id: 'avu-a', inputName: 'a.wav', dir: 'D:/out/a', stage: 'done', status: 'audio_ready' };
  const tl = { status: 'audio_ready', source: { kind: 'local', name: 'a.wav' }, media: { duration: 3, container: 'wav', audioCodec: 'pcm_s16le' }, transcript: fakeTranscript(), deepViews: [] };
  const text = coarseText({ ...baseJob, timeline: tl, mediaKind: 'audio' }, false);
  assert.match(text, /^音频转写完成/);
  assert.doesNotMatch(text, /粗看已完成/);
  const failed = coarseText({ id: 'avu-f', dir: 'D:/out/f', status: 'failed', stage: 'audio', mediaKind: 'audio', failedStage: 'audio', failureCode: 'x', reason: '没有语音' }, false);
  assert.match(failed, /^音频转写失败/);
  assert.match(failed, /失败阶段=audio/);
});

test('0.16.0: video timeline with transcript points at the clean file, never injects timed lines; failure keeps coarse text', () => {
  const job = { id: 'avu-v', inputName: 'v.mp4', dir: 'D:/out/v', status: 'coarse_ready', stage: 'done' };
  const baseTimeline = () => ({
    status: 'coarse_ready',
    source: { kind: 'local', name: 'v.mp4' },
    video: { duration: 10, width: 640, height: 360, fps: 30 },
    coarse: { numbering: 'cover0-sampled1', cutCount: 0, sheetCount: 0, sampling: { tier: '<=30s', durationSec: 10, minFrames: 10, maxFrames: 10, tierMaxFrames: 30, maxSheets: 4, capacity: 60, floorSec: 5, integralSeconds: 6, counts: { anchor: 0, floor: 0, min: 0, fill: 0 } }, images: [] },
    fixedFrames: [], shots: [], frames: [], deepViews: [],
  });
  const okTl = { ...baseTimeline(), transcript: fakeTranscript() };
  const ok = coarseText({ ...job, timeline: okTl }, false);
  assert.match(ok, /^粗看完成：jobId=avu-v/);
  assert.match(ok, /台词：共 2 句，见 D:[\\/]out[\\/]v[\\/]audio[\\/]transcript\.json/);
  assert.doesNotMatch(ok, /#1 \| 0\.000-1\.200s|音频台词/);
  assert.doesNotMatch(ok, /engine=|总耗时|shot-1/);
  const failTl = { ...baseTimeline(), transcript: { status: 'failed', engine: 'sensevoice', error: '模型下载失败' } };
  const fail = coarseText({ ...job, timeline: failTl }, false);
  assert.match(fail, /^粗看完成：jobId=avu-v/);
  assert.match(fail, /警告（音频转写）：失败（engine=sensevoice）：模型下载失败/);
  assert.match(fail, /粗看画面不受影响/);
  assert.match(fail, /显式传 audio:false/);
});

test('0.16.0: transcriptNotice points to clean file only, no timed sentence lines or engine/time details', () => {
  assert.equal(isLikelyAudioFile('C:/x/a.mp3'), true);
  assert.equal(isLikelyAudioFile('C:/x/a.M4A'), true);
  assert.equal(isLikelyAudioFile('C:/x/a.mp4'), false);
  const job = { id: 'avu-test', dir: 'D:/out/demo' };
  const lines = transcriptNotice(job, fakeTranscript());
  assert.match(lines[0], /台词：共 2 句，见 D:[\\/]out[\\/]demo[\\/]audio[\\/]transcript\.json/);
  assert.doesNotMatch(lines.join('\n'), /#1 \||0\.000-1\.200s|engine=|总耗时|词级|transcript\.txt/);
});

// 0.12.1: the ASR worker may still return per-token timings, but the plugin drops them.
test('0.12.1: normalizeTranscriptSegments keeps only index/start/end/text; word tokens are discarded and not needed for sentence timing', () => {
  const out = normalizeTranscriptSegments([
    { start: 0.162, end: 0.942, text: ' 们只觉得好玩。 ', words: [{ w: '们', s: 0.162, e: 0.282 }, { w: '只', s: 0.282, e: 0.402 }] },
    { start: 5.0, end: 4.9, text: 'invalid' },
    { start: 1.5, end: 2.0, text: '', words: [] },
    { start: 1.0, end: 2.5, text: '第二句。', words: [{ w: '第', s: 1.0, e: 1.2 }] },
  ], 10);
  assert.deepEqual(out, [
    { index: 1, start: 0.162, end: 0.942, text: '们只觉得好玩。' },
    { index: 2, start: 1, end: 2.5, text: '第二句。' },
  ]);
  for (const sent of out) assert.equal(Object.hasOwn(sent, 'words'), false, 'sentences must not carry word tokens');
});

test('0.16.0: clean transcript keeps only sentence index/text + optional non-empty platform chapters/summary', () => {
  const clean = cleanTranscript(fakeTranscript(), { chapters: [' 第一章 ', '', '  '], summary: ' 平台摘要 ' });
  assert.deepEqual(clean, {
    sentences: [{ index: 1, text: '你好。' }, { index: 2, text: '世界。' }],
    chapters: ['第一章'],
    summary: '平台摘要',
  });
  assert.deepEqual(Object.keys(clean.sentences[0]), ['index', 'text']);
  assert.deepEqual(platformTranscriptFields({ chapters: ['', '   '], summary: '  ' }), {});
  const local = cleanTranscript(fakeTranscript(), {});
  assert.deepEqual(Object.keys(local), ['sentences']);
  assert.equal(JSON.stringify(local).includes('engine'), false);
  assert.equal(JSON.stringify(local).includes('start'), false);
});

test('0.16.0: audio/transcript.json is written as the clean copy; full timing stays out of the file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'avu-clean-'));
  try {
    await mkdir(join(dir, 'audio'), { recursive: true });
    const written = await writeCleanTranscript(dir, fakeTranscript(), { chapters: ['第一章：开场'], summary: '平台摘要' });
    const saved = JSON.parse(await readFile(join(dir, 'audio', 'transcript.json'), 'utf8'));
    assert.deepEqual(saved, written);
    assert.deepEqual(Object.keys(saved), ['sentences', 'chapters', 'summary']);
    assert.deepEqual(Object.keys(saved.sentences[0]), ['index', 'text']);
    const raw = JSON.stringify(saved);
    for (const banned of ['engine', 'language', 'durationSec', 'timings', 'start', 'end', 'transcriptFile', 'word']) assert.equal(raw.includes(banned), false, banned + ' must not be in clean transcript');
  } finally { await rm(dir, { recursive: true, force: true }); }
  const src = await readFile(new URL('../src/audio.js', import.meta.url), 'utf8');
  assert.ok(src.includes('await writeCleanTranscript(jobDir, transcript, platformMeta);'));
  assert.equal(src.includes("writeFile(join(audioDir, 'transcript.json')"), false, 'full transcript must not be written to disk');
});

test('0.16.0: audio defaults ON only for local; cloud enabled requires explicit audio:true; false always wins', () => {
  assert.equal(resolveAnalyzeAudio(undefined, {}), true);
  assert.equal(resolveAnalyzeAudio(undefined, { cloudAsrEnabled: false }), true);
  assert.equal(resolveAnalyzeAudio(undefined, { cloudAsrEnabled: true }), false);
  assert.equal(resolveAnalyzeAudio(true, { cloudAsrEnabled: true }), true);
  assert.equal(resolveAnalyzeAudio(false, {}), false);
  assert.equal(resolveAnalyzeAudio(false, { cloudAsrEnabled: true }), false);
});

test('S4.1: vendored voice-to-text core is local and sherpa-onnx-node is avu own dependency', async () => {
  const srcDir = fileURLToPath(new URL('../src', import.meta.url));
  const files = [];
  const walk = async (dir) => { for (const e of await readdir(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p); else if (p.endsWith('.js')) files.push(p); } };
  await walk(join(srcDir, 'stt'));
  assert.ok(files.length >= 14, 'vendored stt closure files exist');
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    assert.doesNotMatch(src, /^\s*import\s+[^;]*from\s+['"]dsh-voice-to-text/m, f);
    assert.doesNotMatch(src, /^\s*import\s*\(\s*['"]dsh-voice-to-text/m, f);
  }
  const audio = await readFile(new URL('../src/audio.js', import.meta.url), 'utf8');
  assert.ok(audio.includes("from './stt/host/engine.js'"));
  for (const n of ['stt/host/engine.js', 'stt/host/model-store.js', 'stt/worker/main.js', 'stt/shared/align.js']) assert.ok(audio.includes(n), n);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies['sherpa-onnx-node'], '1.13.8');
  assert.equal(Object.hasOwn(pkg.dependencies, 'dsh-voice-to-text'), false);
  assert.equal(Object.hasOwn(pkg.dependencies, 'dsh-video-storyboard'), false);
  const manifest = JSON.parse(await readFile(new URL('../docs/S4.1-vendored-stt-manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.upstreamVersion, '0.2.2');
  assert.equal(manifest.files.length, 14);
  // H-1: the manifest is a current release manifest; locally modified vendored files must match it too.
  for (const f of manifest.files) {
    const actual = await readFile(new URL('../' + f.file, import.meta.url));
    assert.equal(actual.length, f.bytes, f.file + ' bytes must match the manifest');
    assert.equal(createHash('sha256').update(actual).digest('hex'), f.sha256, f.file + ' sha256 must match the manifest');
  }
  for (const m of manifest.modifiedFiles) {
    const actual = await readFile(new URL('../' + m.file, import.meta.url));
    assert.equal(actual.length, m.bytes, m.file + ' modified bytes');
    assert.equal(createHash('sha256').update(actual).digest('hex'), m.sha256, m.file + ' modified sha256');
    assert.notEqual(m.sha256, m.upstreamSha256, m.file + ' upstream baseline must be separate');
  }
});
