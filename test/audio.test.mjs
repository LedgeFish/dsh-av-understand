import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DEFAULTS, readConfig } from '../src/config.js';
import { effectiveAudioEngine, audioDataRoot, DEFAULT_AUDIO_DATA_ROOT, parseAudioOrigins, AUDIO_ENGINES, normalizeTranscriptSegments } from '../src/audio.js';
import { audioText, transcriptLines, coarseText } from '../src/present.js';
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

test('S4.1: audio defaults and schema keys exist; video transcription stays opt-in', () => {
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

test('S4.1: audio-only text lists sentences as seconds and has no picture instructions', () => {
  const job = { id: 'avu-test', inputName: 'a.mp3', dir: 'D:/out/a', status: 'audio_ready', stage: 'done' };
  const tl = { status: 'audio_ready', source: { kind: 'local', name: 'a.mp3' }, media: { kind: 'audio', duration: 10, container: 'mp3', audioCodec: 'mp3' }, transcript: fakeTranscript(), deepViews: [] };
  const text = audioText(job, tl);
  assert.match(text, /音频转写完成：jobId=avu-test/);
  assert.match(text, /音频台词（句级时间，秒；共 2 句）/);
  assert.match(text, /#1 \| 0\.000-1\.200s \| 你好。/);
  assert.match(text, /#2 \| 1\.200-3\.500s \| 世界。/);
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

test('S4.1: video timeline with transcript appends the audio block; a failed audio block keeps coarse text', () => {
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
  assert.match(ok, /音频台词（句级时间，秒；共 2 句）/);
  assert.match(ok, /#1 \| 0\.000-1\.200s \| 你好。/);
  assert.doesNotMatch(ok, /engine=|总耗时|shot-1/);
  const failTl = { ...baseTimeline(), transcript: { status: 'failed', engine: 'sensevoice', error: '模型下载失败' } };
  const fail = coarseText({ ...job, timeline: failTl }, false);
  assert.match(fail, /^粗看完成：jobId=avu-v/);
  assert.match(fail, /警告（音频转写）：失败（engine=sensevoice）：模型下载失败/);
  assert.match(fail, /粗看画面不受影响/);
});

test('S4.1/0.12.1: audio extension hints and transcriptLines have sentence-level text only (no word counts)', () => {
  assert.equal(isLikelyAudioFile('C:/x/a.mp3'), true);
  assert.equal(isLikelyAudioFile('C:/x/a.M4A'), true);
  assert.equal(isLikelyAudioFile('C:/x/a.mp4'), false);
  const lines = transcriptLines(fakeTranscript());
  assert.match(lines[0], /音频台词（句级时间，秒；共 2 句）/);
  assert.doesNotMatch(lines[0], /词级|词数/);
  assert.match(lines.join('\n'), /#1 \| 0\.000-1\.200s \| 你好。/);
  assert.doesNotMatch(lines.join('\n'), /transcript\.(json|txt)|engine=|总耗时/);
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