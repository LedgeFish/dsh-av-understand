import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobManager, safeName, stamp } from '../src/jobs.js';

test('manifest, locale and icon are present and consistent', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, 'dsh-av-understand');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  const zh = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'));
  assert.ok(zh.meta.title.includes('音画理解'));
  assert.equal(zh.meta.detail, 'docs/DETAIL.md');
});

test('safeName removes Windows-forbidden characters and keeps Chinese', () => {
  assert.equal(safeName(' 老鼠：双人声/含<非法>字符? '), '老鼠：双人声 含 非法 字符');
  assert.equal(safeName('...'), 'video');
  assert.match(stamp(new Date(2026, 11, 25, 9, 8, 7)), /^20261225-090807$/);
});

test('manager rejects a missing file before creating a job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-test-'));
  try {
    const m = new JobManager({ outputRoot: join(root, 'out') });
    await m.init();
    await assert.rejects(() => m.submit(join(root, 'missing.mp4')), /找不到本地视频/);
    assert.equal(m.jobs.size, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manager creates a timestamped folder, serializes stages and persists job.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-test-'));
  try {
    const input = join(root, '小 视频.mp4');
    await writeFile(input, Buffer.from('not a real video'));
    const m = new JobManager({ outputRoot: join(root, 'out') });
    await m.init();
    const seen = [];
    m.onJob = async (job) => {
      seen.push(job.stage);
      await m.setStage(job, 'probing');
      await m.setStage(job, 'done', { note: 'test' });
    };
    const job = await m.submit(input);
    for (let i = 0; i < 200 && job.status !== 'coarse_ready'; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(job.status, 'coarse_ready');
    assert.equal(job.stage, 'done');
    assert.equal(seen[0], 'queued');
    assert.ok(job.dir.startsWith(join(root, 'out')));
    const saved = JSON.parse(await readFile(join(job.dir, 'job.json'), 'utf8'));
    assert.equal(saved.id, job.id);
    assert.equal(saved.status, 'coarse_ready');
  } finally { await rm(root, { recursive: true, force: true }); }
});