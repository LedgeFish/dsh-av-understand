import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobManager } from '../src/jobs.js';
import { DEFAULT_OUTPUT_ROOT, DEFAULTS, Config, readConfig } from '../src/config.js';
import { audioText, transcriptNotice } from '../src/present.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('0.11.0: default artifact root is <plugin dir>/results and is the schema default', () => {
  assert.equal(DEFAULT_OUTPUT_ROOT, join(PACKAGE_ROOT, 'results'));
  assert.equal(DEFAULTS.outputRoot, DEFAULT_OUTPUT_ROOT);
  assert.equal(readConfig(Config({})).outputRoot, DEFAULT_OUTPUT_ROOT);
  assert.equal(readConfig({ outputRoot: 'D:/custom' }).outputRoot, 'D:/custom');
});

test('0.11.0 job layout: <name>_<stamp>/ has video/ + audio/ and root run.log/job.json/timeline.json (no legacy dirs)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-layout-'));
  try {
    const input = join(root, 'clip.mp4'); await writeFile(input, 'fake-bytes');
    const outputRoot = join(root, 'results');
    const manager = new JobManager({ outputRoot });
    manager.onJob = async () => {};
    await manager.init();
    const job = await manager.submit(input, { audioOnly: true });
    assert.match(job.dir, new RegExp('clip_\\d{8}-\\d{6}'));
    assert.equal(dirname(job.dir), outputRoot, 'job folder lives directly under results/');
    assert.equal(job.audioOnly, true);
    assert.equal(job.wantAudio, undefined);
    assert.ok(existsSync(join(job.dir, 'video')));
    assert.ok(existsSync(join(job.dir, 'audio')));
    for (const legacy of ['sheets', 'logs', 'inspect', 'fixed']) assert.equal(existsSync(join(job.dir, legacy)), false, legacy + '/ must not be created');
    await manager.log(job, 'unit test log line');
    assert.ok(existsSync(join(job.dir, 'run.log')));
    assert.match(await readFile(join(job.dir, 'run.log'), 'utf8'), /unit test log line/);
    await manager.writeTimeline(job, { schemaVersion: 'avu.timeline.v2', status: 'audio_ready' });
    assert.ok(existsSync(join(job.dir, 'timeline.json')));
    assert.ok(existsSync(join(job.dir, 'job.json')));
    assert.equal(JSON.parse(await readFile(join(job.dir, 'timeline.json'), 'utf8')).status, 'audio_ready');
    const savedJob = JSON.parse(await readFile(join(job.dir, 'job.json'), 'utf8'));
    assert.equal(savedJob.audioOnly, true);
    // wantAudio (video with audio:true) stays distinct from audioOnly
    const input2 = join(root, 'clip2.mp4'); await writeFile(input2, 'fake-bytes');
    const job2 = await manager.submit(input2, { audio: true });
    assert.equal(job2.wantAudio, true); assert.equal(job2.audioOnly, undefined);
    await manager.submit(input2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.16.0: audio text points at clean transcript.json (no timed lines, no transcript.txt/word text)', () => {
  const t = { status: 'ok', engine: 'sensevoice', model: 'sensevoice-small-int8', language: 'zh', durationSec: 5, sentenceCount: 1, sentences: [{ index: 1, start: 0, end: 1, text: '你好。' }], timings: { totalMs: 12 }, transcriptFile: 'audio/transcript.json' };
  const job = { id: 'avu-x', dir: 'D:/results/demo', status: 'audio_ready', stage: 'done' };
  const lines = transcriptNotice(job, t);
  assert.match(lines.join('\n'), /台词：共 1 句，见 D:[\\/]results[\\/]demo[\\/]audio[\\/]transcript\.json/);
  assert.doesNotMatch(lines.join('\n'), /#1 \||0\.000-1\.000s|你好。/);
  const tl = { status: 'audio_ready', source: { kind: 'local', name: 'a.mp3' }, media: { duration: 5, container: 'mp3', audioCodec: 'mp3' }, transcript: t, deepViews: [] };
  const text = audioText(job, tl).replaceAll('\\', '/');
  assert.ok(text.includes('D:/results/demo/timeline.json'));
  assert.ok(text.includes('D:/results/demo/audio/transcript.json'));
  assert.equal(text.includes('#1 | 0.000-1.000s | 你好。'), false);
  assert.equal(text.includes('transcript.txt'), false, 'no transcript.txt is produced or referenced any more');
  assert.equal(text.includes('D:/results/demo/transcript.txt'), false);
  assert.equal(text.includes('词级'), false);
});
