import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskHistoryStore, buildHistoryItem, mergeLogItems, paginateLogItems, parseLogLimit, readLogTail, sanitizeLogText, encodeLogCursor, isDirectChild } from '../src/taskHistory.js';
import { registerSettingsRoutes, API_PREFIX } from '../src/settingsRoutes.js';
import { JobManager } from '../src/jobs.js';

const job = (id, extra = {}) => ({ id, inputKind: 'local', inputName: id + '.mp4', mediaKind: 'video', status: 'running', stage: 'extracting', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:01.000Z', dir: join(extra.root || 'C:/out', id), ...extra });

test('0.18.0 history: concurrent updates serialize and the final terminal state is not lost', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-hist-'));
  try {
    const out = join(root, 'out'); await mkdir(out, { recursive: true });
    const store = new TaskHistoryStore({ filePath: join(root, 'data', 'task-history.json'), outputRoot: out, now: () => new Date('2026-12-29T00:00:00.000Z') });
    await store.init();
    const j = { id: 'avu-race', inputKind: 'local', inputName: 'a.mp4', mediaKind: 'audio', status: 'queued', stage: 'queued', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', dir: join(out, 'avu-race') };
    const ps = [];
    for (let i = 0; i < 50; i += 1) { j.status = i === 49 ? 'audio_ready' : 'running'; j.stage = i === 49 ? 'done' : 'decoding'; j.updatedAt = new Date(Date.UTC(2026, 11, 29, 0, 0, i)).toISOString(); ps.push(store.record(j, { timeline: i === 49 ? { transcript: { status: 'ok' } } : null })); }
    await Promise.all(ps); await store.flush();
    const item = store.getItem('avu-race');
    assert.equal(item.status, 'audio_ready');
    assert.equal(item.hasTranscript, true);
    assert.equal(item.endedAt, '2026-12-29T00:00:49.000Z');
    const disk = JSON.parse(await readFile(join(root, 'data', 'task-history.json'), 'utf8'));
    assert.equal(disk.items.find((x) => x.jobId === 'avu-race').status, 'audio_ready');
    assert.equal(item.inputRaw, undefined, 'raw share text is never stored');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 history: maxEntries prunes terminal only, active records are never pruned', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-hist-prune-'));
  try {
    const out = join(root, 'out'); await mkdir(out);
    const store = new TaskHistoryStore({ filePath: join(root, 'task-history.json'), outputRoot: out, maxEntries: 3 }); await store.init();
    for (let i = 0; i < 6; i += 1) await store.record({ id: 'done-' + i, status: 'coarse_ready', stage: 'done', createdAt: '2026-12-29T00:00:0' + i + '.000Z', updatedAt: '2026-12-29T00:00:0' + i + '.000Z', dir: join(out, 'done-' + i) });
    await store.record({ id: 'active', status: 'running', stage: 'extracting', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', dir: join(out, 'active') });
    const ids = store.listItems().map((x) => x.jobId);
    assert.equal(ids.filter((x) => x.startsWith('done-')).length, 3);
    assert.equal(ids.includes('active'), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 history: temp+rename write failure leaves the old snapshot intact and retries later', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-hist-fail-'));
  try {
    const out = join(root, 'out'); await mkdir(out); const file = join(root, 'task-history.json');
    let fail = false; const base = new TaskHistoryStore({ filePath: file, outputRoot: out }); await base.init();
    await base.record({ id: 'old', status: 'failed', stage: 'x', reason: 'old', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:01.000Z', dir: join(out, 'old') });
    const before = await readFile(file, 'utf8');
    const store = new TaskHistoryStore({ filePath: file, outputRoot: out, fs: { writeFile: async (...a) => { if (fail) throw new Error('disk full'); return writeFile(...a); } } }); await store.init();
    fail = true;
    const ok = await store.record({ id: 'new', status: 'failed', stage: 'x', reason: 'new', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:02.000Z', dir: join(out, 'new') });
    assert.equal(ok, false);
    assert.equal(await readFile(file, 'utf8'), before, 'old snapshot survives a failed write');
    assert.equal(store.getItem('new').status, 'failed', 'in-memory state still has the update');
    fail = false;
    assert.equal(await store.flush(), true);
    const after = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(after.items.some((x) => x.jobId === 'new'), 'dirty state retried later');
    assert.equal((await readdir(root)).some((n) => n.endsWith('.tmp')), false, 'temp file cleaned');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 history: corrupt/truncated file is preserved as .corrupt-* and rebuilt by idempotent backfill', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-hist-corrupt-'));
  try {
    const out = join(root, 'out'); const dir = join(out, 'job-a'); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'job.json'), JSON.stringify({ id: 'avu-a', status: 'coarse_ready', stage: 'done', inputKind: 'local', inputName: 'a.mp4', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:09.000Z', dir }));
    await writeFile(join(dir, 'timeline.json'), JSON.stringify({ status: 'coarse_ready', coarse: { sheetCount: 2, images: [{ role: 'sheet' }] }, transcript: { status: 'ok', sentenceCount: 3 } }));
    const file = join(root, 'task-history.json'); await writeFile(file, '{broken json');
    const store = new TaskHistoryStore({ filePath: file, outputRoot: out }); await store.init();
    assert.equal(store.degraded, true);
    const corrupt = (await readdir(root)).filter((n) => n.startsWith('task-history.json.corrupt-'));
    assert.equal(corrupt.length, 1);
    assert.equal(await readFile(join(root, corrupt[0]), 'utf8'), '{broken json');
    const item = store.getItem('avu-a');
    assert.equal(item.status, 'coarse_ready');
    assert.equal(item.sheetCount, 2);
    assert.equal(item.hasTranscript, true);
    const before = store.listItems().length; await store.init();
    assert.equal(store.listItems().length, before, 'backfill is idempotent');
    assert.equal((await readdir(root)).filter((n) => n.includes('.corrupt-')).length, 1, 'no second corrupt copy on idempotent load');
    const disk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(disk.items.some((x) => x.jobId === 'avu-a'), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 history: reload reconciles active records with disk terminal or marks interrupted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-hist-reload-'));
  try {
    const out = join(root, 'out'); const doneDir = join(out, 'job-done'); const deadDir = join(root, 'gone');
    await mkdir(doneDir, { recursive: true });
    await writeFile(join(doneDir, 'job.json'), JSON.stringify({ id: 'avu-done', status: 'coarse_ready', stage: 'done', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:01:00.000Z', dir: doneDir }));
    const file = join(root, 'task-history.json');
    await writeFile(file, JSON.stringify({ version: 1, items: [
      { jobId: 'avu-done', status: 'running', stage: 'extracting', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:10.000Z', artifactDir: doneDir, outputRoot: out },
      { jobId: 'avu-gone', status: 'queued', stage: 'queued', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:10.000Z', artifactDir: deadDir, outputRoot: out },
    ] }));
    const store = new TaskHistoryStore({ filePath: file, outputRoot: out }); await store.init({ activeIds: [] });
    assert.equal(store.getItem('avu-done').status, 'coarse_ready');
    assert.match(store.getItem('avu-done').endedAt, /^2026-12-29T00:01:00/);
    const dead = store.getItem('avu-gone');
    assert.equal(dead.status, 'interrupted');
    assert.equal(dead.failureCode, 'interrupted');
    assert.match(dead.reason, /中断/);
    assert.ok(dead.endedAt);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 history: stable (updatedAt,jobId) cursor pagination, status filters, merge active override and invalid params', () => {
  const items = [
    { jobId: 'a', updatedAt: '2026-12-29T00:00:10.000Z', status: 'coarse_ready' },
    { jobId: 'b', updatedAt: '2026-12-29T00:00:10.000Z', status: 'failed' },
    { jobId: 'c', updatedAt: '2026-12-29T00:00:09.000Z', status: 'running' },
  ];
  const p1 = paginateLogItems({ items, limit: 2 });
  assert.deepEqual(p1.items.map((x) => x.jobId), ['b', 'a']); assert.equal(p1.total, 3);
  const p2 = paginateLogItems({ items, limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.items.map((x) => x.jobId), ['c']); assert.equal(p2.nextCursor, null);
  assert.equal(paginateLogItems({ items, status: 'done' }).total, 1);
  assert.equal(paginateLogItems({ items, status: 'active' }).activeCount, 1);
  assert.equal(paginateLogItems({ items, status: 'failed' }).total, 1);
  assert.throws(() => paginateLogItems({ items, cursor: 'not-a-cursor' }), /invalid_cursor/);
  assert.throws(() => paginateLogItems({ items, status: 'weird' }), /invalid_status/);
  assert.throws(() => parseLogLimit('x'), /invalid_limit/);
  assert.equal(parseLogLimit('999'), 100);
  const merged = mergeLogItems([{ jobId: 'x', status: 'failed', updatedAt: '2026-12-29T00:00:00.000Z' }], [{ jobId: 'x', status: 'running', updatedAt: '2026-12-29T00:00:05.000Z' }], { clearedAt: null });
  assert.equal(merged.find((x) => x.jobId === 'x').status, 'running', 'active manager state overrides history');
  const afterClear = mergeLogItems([], [{ jobId: 'old', status: 'coarse_ready', updatedAt: '2026-12-29T00:00:00.000Z' }, { jobId: 'new', status: 'coarse_ready', updatedAt: '2026-12-29T00:00:09.000Z' }], { clearedAt: '2026-12-29T00:00:05.000Z' });
  assert.deepEqual(afterClear.map((x) => x.jobId), ['new'], 'terminal manager jobs before clear do not reappear');
  assert.ok(isDirectChild('C:/out', 'C:/out/job-a')); assert.equal(isDirectChild('C:/out', 'C:/out2/job-a'), false); assert.equal(isDirectChild('C:/out', 'C:/out'), false);
});

test('0.18.0 log sanitizer and tail reader: credentials/URL query/userinfo removed; 64KB/200-line tail only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-log-tail-'));
  try {
    const s = sanitizeLogText('Authorization: Bearer abc.def.ghi\nCookie: secret=1; api_key=xyz\napi_key=xyz\nhttps://user:pass@example.com/a/b?token=1#frag');
    assert.doesNotMatch(s, /abc\.def\.ghi|secret=1|api_key=xyz|token=1|user:pass|#frag/);
    assert.match(s, /https:\/\/example\.com\/a\/b/);
    const file = join(root, 'run.log');
    const big = Array.from({ length: 1000 }, (_, i) => 'line-' + i + ' ' + 'x'.repeat(120)).join('\n') + '\n';
    await writeFile(file, big);
    const t = await readLogTail(file);
    assert.equal(t.available, true); assert.equal(t.lines, 200); assert.equal(t.truncated, true);
    assert.ok(Buffer.byteLength(t.text, 'utf8') <= 65536);
    assert.ok(!t.text.includes('line-0 '), 'head is not returned');
    assert.match(t.text, /line-999/);
    const missing = await readLogTail(join(root, 'none.log'));
    assert.deepEqual(missing, { available: false, reason: 'missing' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

function routeHarness(history, manager, outputRoot) {
  let route = null;
  const ctx = { effect(fn) { const d = fn(); return d; }, webServer: { register(def) { route = def; return () => {}; } }, get() { return null; } };
  registerSettingsRoutes(ctx, { getConfig: () => ({ outputRoot }), manager, audioRuntime: { engine: { status: () => ({ state: 'ready' }) } }, history, version: '0.18.0', log: () => {} });
  return (method, path, body) => new Promise((resolve, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = { method, url: API_PREFIX + path, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; } };
    const res = { statusCode: 200, headersSent: false, writableEnded: false, setHeader() {}, end(text) { res.writableEnded = true; let json = null; try { json = JSON.parse(text || ''); } catch {} resolve({ status: res.statusCode, json, text: text || '' }); } };
    route.handler(req, res).catch(reject);
  });
}

test('0.18.0 logs API: pagination/filter/cursor errors, merged active override, path/job-id/symlink guards, detail tail and clear without deleting artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-logs-api-'));
  try {
    const out = join(root, 'out'); await mkdir(out, { recursive: true });
    const aside = join(root, 'aside'); await mkdir(aside);
    const mk = async (id, status, extra = {}) => {
      const dir = join(out, id); await mkdir(dir, { recursive: true });
      const job = { id, status, stage: status === 'failed' ? 'decoding' : 'done', inputKind: 'local', inputName: id + '.mp4', mediaKind: 'audio', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:0' + (extra.n ?? 1) + '.000Z', dir, ...(extra.job || {}) };
      await writeFile(join(dir, 'job.json'), JSON.stringify(job));
      return { dir, job };
    };
    const file = join(root, 'data', 'task-history.json');
    const history = new TaskHistoryStore({ filePath: file, outputRoot: out, now: () => new Date('2026-12-30T00:00:00.000Z') }); await history.init();
    const a = await mk('avu-a', 'coarse_ready', { n: 1, job: { reason: 'failed at https://u:p@x.test/v?token=abc Authorization: Bearer sekret' } });
    await writeFile(join(a.dir, 'run.log'), 'ok line\n' + Array.from({ length: 260 }, (_, i) => 'row-' + i).join('\n') + '\nhttps://user:pass@example.com/a/b?token=1#frag\nAuthorization: Bearer topsecret\n');
    await history.record(a.job, { timeline: { transcript: { status: 'ok', text: 'SECRET TRANSCRIPT BODY', sentences: [{ text: 'SECRET TRANSCRIPT BODY' }] } } });
    const b = await mk('avu-b', 'audio_ready', { n: 2 });
    await history.record(b.job); await rm(b.dir, { recursive: true, force: true });
    const cDir = join(aside, 'avu-c'); await mkdir(cDir, { recursive: true }); await writeFile(join(cDir, 'job.json'), JSON.stringify({ id: 'avu-c', status: 'failed' }));
    await history.record({ id: 'avu-c', status: 'failed', stage: 'x', dir: cDir, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:03.000Z' });
    const d = await mk('avu-d', 'failed', { n: 4 });
    await writeFile(join(d.dir, 'job.json'), JSON.stringify({ ...d.job, id: 'wrong-id' }));
    await history.record(d.job);
    let symlinkTested = false;
    try {
      const e = await mk('avu-e-real', 'coarse_ready'); await writeFile(join(e.dir, 'run.log'), 'e\n');
      await symlink(e.dir, join(out, 'avu-e-link'), 'junction');
      await history.record({ id: 'avu-e', status: 'coarse_ready', stage: 'done', dir: join(out, 'avu-e-link'), createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:05.000Z' });
      symlinkTested = true;
    } catch { /* symlink creation not permitted on this host: the same lstat/realpath guard is code-reviewed and tested through outside-root cases */ }
    const manager = { jobs: new Map([
      ['avu-active', { id: 'avu-active', status: 'running', stage: 'decoding', inputKind: 'local', inputName: 'live.mp3', mediaKind: 'audio', createdAt: '2026-12-29T00:01:00.000Z', updatedAt: '2026-12-29T00:01:05.000Z', dir: join(out, 'avu-active') }],
      ['avu-a', { ...a.job, status: 'failed', updatedAt: '2026-12-29T00:00:09.000Z', reason: 'live override' }],
    ]) };
    const invoke = routeHarness(history, manager, out);
    let r = await invoke('GET', '/logs?limit=2');
    assert.equal(r.status, 200); assert.equal(r.json.items.length, 2); assert.ok(r.json.total >= 6); assert.ok(r.json.nextCursor);
    const ids = r.json.items.map((x) => x.jobId); assert.equal(new Set(ids).size, ids.length);
    const active = r.json.items.find((x) => x.jobId === 'avu-active'); assert.equal(active.status, 'running'); assert.equal(active.artifactDir, undefined, 'list has no artifactDir');
    const overridden = (await invoke('GET', '/logs?limit=100')).json.items.find((x) => x.jobId === 'avu-a');
    assert.equal(overridden.status, 'failed'); assert.equal(overridden.reason, 'live override', 'live manager state wins over history');
    assert.doesNotMatch(r.text, /SECRET TRANSCRIPT BODY|SECRET|token=abc|u:p@/);
    r = await invoke('GET', '/logs?status=failed&limit=100');
    assert.equal(r.json.items.every((x) => x.status === 'failed'), true); assert.ok(r.json.items.some((x) => x.jobId === 'avu-d'));
    assert.equal((await invoke('GET', '/logs?cursor=bad')).status, 400);
    assert.equal((await invoke('GET', '/logs?cursor=bad')).json.error.code, 'invalid_cursor');
    assert.equal((await invoke('GET', '/logs?limit=x')).json.error.code, 'invalid_limit');
    assert.equal((await invoke('GET', '/logs?status=weird')).json.error.code, 'invalid_status');
    r = await invoke('GET', '/logs/avu-a');
    assert.equal(r.status, 200); assert.equal(r.json.artifactAvailable, true); assert.equal(r.json.artifactDir, a.dir); assert.equal(r.json.logAvailable, true); assert.ok(r.json.recentLog);
    assert.equal(r.json.recentLog.lines, 200); assert.equal(r.json.recentLog.truncated, true);
    assert.doesNotMatch(r.json.recentLog.text, /user:pass|token=1|#frag|topsecret/);
    assert.match(r.json.recentLog.text, /https:\/\/example\.com\/a\/b/);
    assert.doesNotMatch(r.text, /SECRET TRANSCRIPT BODY|topsecret|token=1/);
    assert.doesNotMatch(r.json.reason || '', /u:p@|token=abc|sekret/);
    r = await invoke('GET', '/logs/avu-b'); assert.equal(r.json.artifactState, 'cleaned'); assert.equal(r.json.artifactAvailable, false); assert.equal(r.json.recentLog, null); assert.equal(r.json.logAvailable, false);
    r = await invoke('GET', '/logs/avu-c'); assert.equal(r.json.artifactAvailable, false); assert.equal(r.json.artifactDir, null);
    r = await invoke('GET', '/logs/avu-d'); assert.equal(r.json.artifactAvailable, false); assert.equal(r.json.logAvailable, false);
    if (symlinkTested) { r = await invoke('GET', '/logs/avu-e'); assert.equal(r.json.artifactAvailable, false, 'junction/symlink artifact dir is not read'); }
    assert.equal((await invoke('GET', '/logs/no-such')).status, 404);
    assert.equal((await invoke('GET', '/logs/' + encodeURIComponent('../avu-a'))).status, 404);
    assert.equal((await invoke('GET', '/logs/avu-a/extra')).status, 404);
    r = await invoke('DELETE', '/logs', {});
    assert.equal(r.status, 400); assert.equal(r.json.error.code, 'confirmation_required');
    assert.equal(await stat(join(a.dir, 'run.log')).then(() => true), true, 'artifact survives rejected clear');
    r = await invoke('DELETE', '/logs', { confirm: true });
    assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.ok(r.json.cleared >= 4); assert.equal(r.json.activeCount, 1);
    assert.equal(await stat(join(a.dir, 'run.log')).then(() => true), true, 'clear never deletes artifacts');
    r = await invoke('GET', '/logs?limit=100');
    assert.equal(r.json.total, 1, 'only the active task remains after clear'); assert.equal(r.json.items[0].jobId, 'avu-active');
    const disk = JSON.parse(await readFile(file, 'utf8')); assert.equal(disk.items.filter((x) => x.jobId !== 'avu-active').length, 0);
    history.degraded = true; r = await invoke('GET', '/logs'); assert.equal(r.json.historyDegraded, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.0 UI: AudioParseView embeds LogsPanel (no new tab), polls active tasks with in-flight guard, and clears only after confirmation', async () => {
  const src = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(src, /function LogsPanel\(props\)/);
  assert.match(src, /h\(LogsPanel, \{ refreshKey: logRefresh \}\)/);
  assert.match(src, /const DEFAULT_TAB = 'audio-parse'/);
  assert.match(src, /\/logs\?limit=20&status=/);
  assert.match(src, /inflight = useRef\(false\)/);
  assert.match(src, /if \(inflight\.current\) \{ if \(reset\) pendingReset\.current = true; return; \}/);
  assert.match(src, /setInterval\(function \(\) \{ if \(!stop\) load\(true\); \}, 2000\)/);
  assert.match(src, /clearInterval\(timer\)/);
  assert.match(src, /apiSend\('DELETE', '\/logs', \{ confirm: true \}\)/);
  assert.match(src, /不会删除任务产物、图片、音频或 timeline/);
  assert.match(src, /加载更多/);
  assert.match(src, /没有匹配记录/);
  assert.match(src, /历史台账已损坏\/已重建/);
  assert.match(src, /产物已清理/);
  assert.match(src, /'aria-expanded': open/);
  const index = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  assert.match(index, /await history\.init\(\{ activeIds: \[\] \}\)/);
  assert.match(index, /await manager\.init\(\)[\s\S]*history\.init[\s\S]*registerSettingsRoutes\(ctx, \{[\s\S]*\bhistory\b/);
  assert.match(index, /history\.flush\(\)/);
});

test('0.18.0 history: JobManager.persist feeds the single history store through queue -> terminal, without blocking the job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avu-job-history-'));
  try {
    const out = join(root, 'out'); await mkdir(out, { recursive: true });
    const file = join(root, 'data', 'task-history.json');
    const history = new TaskHistoryStore({ filePath: file, outputRoot: out }); await history.init();
    const manager = new JobManager({ outputRoot: out, history });
    await manager.init();
    manager.onJob = async (job) => { await manager.setStage(job, 'probing'); await manager.setStage(job, 'done'); };
    const input = join(root, 'a.mp4'); await writeFile(input, 'fake');
    const job = await manager.submit(input);
    for (let i = 0; i < 300 && (job.status !== 'coarse_ready' || manager.running); i += 1) await new Promise((r) => setTimeout(r, 10));
    await history.flush();
    const item = history.getItem(job.id);
    assert.ok(item);
    assert.equal(item.status, 'coarse_ready');
    assert.equal(item.stage, 'done');
    assert.equal(item.artifactDir, job.dir);
    assert.ok(item.endedAt);
    const disk = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(disk.items.some((x) => x.jobId === job.id && x.status === 'coarse_ready'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('0.18.1 render smoke: executing AvuPage -> AudioParseView -> LogsPanel with a sample log row throws no ReferenceError and renders the panel', async () => {
  let loaded = null;
  const previousWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(mod) { loaded = mod; } } };
  const sampleItem = {
    jobId: 'avu-smoke-1', status: 'coarse_ready', statusLabel: '已完成', inputKind: 'local', platform: null,
    mediaKind: 'audio', sourceLabel: 'smoke.mp3', updatedAt: '2026-12-29T00:00:00.000Z', stage: 'done',
    failureCode: null, reason: null, durationSec: 1.2, sheetCount: null, hasTranscript: true,
    artifactState: 'available', artifactAvailable: true, artifactAvailable: true, logAvailable: false,
  };
  const sampleData = { items: [sampleItem], nextCursor: null, total: 1, activeCount: 0, generatedAt: '2026-12-29T00:00:00.000Z', historyDegraded: false, corruptFile: null };
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type({ ...(props || {}), children });
      return { type, props: { ...(props || {}), children } };
    },
    useState(initial) {
      // LogsPanel's data state is an object with an items array: seed one row so the map callback runs too.
      if (initial && typeof initial === 'object' && Array.isArray(initial.items)) return [sampleData, function () {}];
      return [initial, function () {}];
    },
    useEffect() {},
    useRef(value) { return { current: value }; },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
  };
  try {
    await import('../client.js?render-smoke=' + Math.random());
    assert.ok(loaded, 'client.js registered with the module loader');
    const mod = loaded.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name); });
    let mainComponent = null;
    mod.apply({ slots: {
      inject(name, factory) { factory(); },
      register(options, component) { if (options.name === 'main') mainComponent = component; },
    } });
    assert.equal(typeof mainComponent, 'function');
    let tree;
    assert.doesNotThrow(() => { tree = mainComponent({}); }, 'render must not throw ReferenceError/TypeError');
    const texts = [];
    (function walk(node) {
      if (node == null || typeof node === 'boolean') return;
      if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return; }
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node === 'object' && node.props) { (node.props.children || []).forEach(walk); }
    })(tree);
    const all = texts.join('');
    assert.match(all, /本地音频解析/);
    assert.match(all, /解析日志/);
    assert.match(all, /smoke\.mp3/);
    assert.match(all, /产物可查看/);
    assert.match(all, /清空日志/);
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
  }
});


test('0.18.2 interaction smoke: successful start refreshes logs, shows active row and starts 2s polling; terminal stops it; failed submit does not refresh', async () => {
  let loaded = null;
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const previousSetInterval = globalThis.setInterval;
  const previousClearInterval = globalThis.clearInterval;
  globalThis.window = { __ModuleLoader__: { load(mod) { loaded = mod; } } };
  try {
    await import('../client.js?interaction-smoke=' + Math.random());
    assert.ok(loaded);
    const activeItem = {
      jobId: 'avu-smoke-active', status: 'running', statusLabel: '进行中', inputKind: 'local', platform: null,
      mediaKind: 'audio', sourceLabel: 'smoke-active.mp3', updatedAt: '2026-12-29T00:00:00.000Z', stage: 'decoding',
      failureCode: null, reason: null, durationSec: null, sheetCount: null, hasTranscript: false,
      artifactState: 'available', artifactAvailable: true, logAvailable: false,
    };
    const doneItem = { ...activeItem, jobId: 'avu-smoke-done', status: 'coarse_ready', statusLabel: '已完成', sourceLabel: 'smoke-done.mp3', hasTranscript: true, artifactState: 'cleaned', artifactAvailable: false };
    function jsonRes(status, data) { return { ok: status >= 200 && status < 300, status, async json() { return data; } }; }
    function harness({ failSubmit = false } = {}) {
      const instances = new Map();
      const intervals = [];
      let pendingEffects = [];
      let current = null;
      let hookIndex = 0;
      let scheduled = false;
      let renderError = null;
      let tree = null;
      let mainComponent = null;
      let logsCalls = 0;
      let submitted = false;
      let logsMode = 'active';
      const seen = new Set();
      const requestRender = function () {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(function () { scheduled = false; try { render(); } catch (e) { renderError = e; } });
      };
      const React = {
        createElement(type, props, ...children) { return { $$type: type, props: { ...(props || {}), children } }; },
        useState(initial) {
          const inst = current; const i = hookIndex++;
          if (!(i in inst.hooks)) inst.hooks[i] = typeof initial === 'function' ? initial() : initial;
          const set = function (v) {
            const next = typeof v === 'function' ? v(inst.hooks[i]) : v;
            if (next !== inst.hooks[i]) { inst.hooks[i] = next; requestRender(); }
          };
          return [inst.hooks[i], set];
        },
        useEffect(fn, deps) {
          const inst = current; const i = hookIndex++;
          if (!inst.effects[i]) inst.effects[i] = { initialized: false, deps: undefined, nextDeps: undefined, cleanup: null, fn: null };
          inst.effects[i].fn = fn; inst.effects[i].nextDeps = deps;
        },
        useRef(v) { const inst = current; const i = hookIndex++; if (!inst.refs[i]) inst.refs[i] = { current: v }; return inst.refs[i]; },
        useMemo(fn) { return fn(); },
        useCallback(fn) { return fn; },
      };
      const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
      function resolve(node, path) {
        if (node === null || node === undefined || typeof node === 'boolean') return null;
        if (typeof node === 'string' || typeof node === 'number') return node;
        if (Array.isArray(node)) return node.map((n, i) => resolve(n, path + '.' + i));
        if (node.$$type && typeof node.$$type === 'function') {
          let inst = instances.get(path);
          if (!inst || inst.type !== node.$$type) { inst = { type: node.$$type, hooks: [], refs: [], effects: [] }; instances.set(path, inst); }
          seen.add(path);
          const prevCurrent = current; const prevIndex = hookIndex;
          current = inst; hookIndex = 0;
          let child;
          try { child = node.$$type(node.props); }
          finally { current = prevCurrent; hookIndex = prevIndex; }
          pendingEffects.push(inst);
          return resolve(child, path + '.c');
        }
        const children = (node.props && node.props.children) || [];
        return { type: node.$$type, props: { ...(node.props || {}), children: children.map((c, i) => resolve(c, path + '.' + i)) } };
      }
      function render() {
        pendingEffects = []; seen.clear();
        const nextTree = resolve({ $$type: mainComponent, props: { children: [] } }, 'root');
        tree = nextTree;
        const effects = pendingEffects; pendingEffects = [];
        for (const inst of effects) {
          for (const e of inst.effects) {
            if (!e || typeof e.fn !== 'function') continue;
            const changed = !e.initialized || !sameDeps(e.deps, e.nextDeps);
            if (!changed) continue;
            if (e.initialized && typeof e.cleanup === 'function') { try { e.cleanup(); } catch (err) { /* cleanup should not break render */ } }
            e.initialized = true; e.deps = e.nextDeps;
            const c = e.fn(); e.cleanup = typeof c === 'function' ? c : null;
          }
        }
        for (const [path, inst] of [...instances]) {
          if (seen.has(path)) continue;
          for (const e of inst.effects) { if (e && typeof e.cleanup === 'function') { try { e.cleanup(); } catch (err) { /* ignore */ } } }
          instances.delete(path);
        }
      }
      async function flush() {
        for (let i = 0; i < 24; i += 1) {
          await Promise.resolve();
          await new Promise((r) => setTimeout(r, 0));
          if (renderError) throw renderError;
        }
        if (renderError) throw renderError;
      }
      function findHost(predicate) {
        let found = null;
        (function walk(node) {
          if (found || node === null || node === undefined || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(walk); return; }
          if (node.type && typeof node.type === 'string' && predicate(node)) { found = node; return; }
          if (node.props && Array.isArray(node.props.children)) node.props.children.forEach(walk);
        })(tree);
        return found;
      }
      function textOf(node) {
        if (node === null || node === undefined || typeof node === 'boolean') return '';
        if (typeof node === 'string' || typeof node === 'number') return String(node);
        if (Array.isArray(node)) return node.map(textOf).join('');
        return node.props && node.props.children ? node.props.children.map(textOf).join('') : '';
      }
      function findButton(label) { return findHost((n) => n.type === 'button' && textOf(n).trim() === label); }
      globalThis.fetch = async function (url, opts = {}) {
        const u = String(url);
        const method = String(opts.method || 'GET').toUpperCase();
        if (u.includes('/parse') && !u.includes('/parse/') && method === 'POST') {
          if (failSubmit) return jsonRes(400, { error: { message: 'smoke submit failed' } });
          submitted = true;
          return jsonRes(202, { jobId: 'avu-smoke-active', status: 'queued', stage: 'queued' });
        }
        if (u.includes('/parse/')) return jsonRes(200, { jobId: 'avu-smoke-active', status: 'queued', stage: 'queued' });
        if (u.includes('/logs?')) {
          logsCalls += 1;
          if (!submitted) return jsonRes(200, { items: [], nextCursor: null, activeCount: 0, total: 0, generatedAt: '2026-12-29T00:00:00.000Z' });
          if (logsMode === 'terminal') return jsonRes(200, { items: [doneItem], nextCursor: null, activeCount: 0, total: 1, generatedAt: '2026-12-29T00:00:01.000Z' });
          return jsonRes(200, { items: [activeItem], nextCursor: null, activeCount: 1, total: 1, generatedAt: '2026-12-29T00:00:00.000Z' });
        }
        if (u.includes('/config')) return jsonRes(200, { version: '0.18.2' });
        return jsonRes(404, { error: { message: 'unexpected request ' + u } });
      };
      globalThis.setInterval = function (fn, ms) { const handle = { fn, ms, active: true }; intervals.push(handle); return handle; };
      globalThis.clearInterval = function (handle) { if (handle && typeof handle === 'object') handle.active = false; else if (previousClearInterval) previousClearInterval(handle); };
      const mod = loaded.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name); });
      mod.apply({ slots: { inject(name, factory) { factory(); }, register(options, component) { if (options.name === 'main') mainComponent = component; } } });
      render();
      if (renderError) throw renderError;
      return {
        flush, render,
        get text() { return textOf(tree); },
        get logsCalls() { return logsCalls; },
        get intervals() { return intervals; },
        setLogsMode(v) { logsMode = v; },
        input() { return findHost((n) => n.type === 'input' && String(n.props.className || '').includes('avu-parse-input')); },
        button(label) { return findButton(label); },
      };
    }

    // Success path: idle -> submit -> log refresh -> active row -> one 2s interval -> terminal refresh stops it.
    const ok = harness();
    await ok.flush();
    assert.equal(ok.text.includes('还没有解析任务'), true, 'initial empty state');
    assert.equal(ok.intervals.filter((x) => x.ms === 2000 && x.active).length, 0, 'idle has no 2s polling');
    const input = ok.input();
    assert.ok(input);
    input.props.onChange({ target: { value: 'D:/clips/smoke-active.mp3' } });
    await ok.flush();
    const startBtn = ok.button('开始解析');
    assert.ok(startBtn);
    startBtn.props.onClick();
    await ok.flush();
    assert.ok(ok.logsCalls >= 2, 'successful submit triggers a log refresh without a manual refresh click');
    assert.match(ok.text, /smoke-active\.mp3/);
    assert.match(ok.text, /进行中 1/);
    assert.equal(ok.intervals.filter((x) => x.ms === 2000 && x.active).length, 1, 'activeCount>0 creates exactly one 2s polling interval');
    const logsBeforeTerminal = ok.logsCalls;
    ok.setLogsMode('terminal');
    const refreshBtn = ok.button('刷新');
    assert.ok(refreshBtn);
    refreshBtn.props.onClick();
    await ok.flush();
    assert.ok(ok.logsCalls > logsBeforeTerminal);
    assert.equal(ok.intervals.filter((x) => x.ms === 2000 && x.active).length, 0, 'terminal response stops 2s polling');
    assert.match(ok.text, /smoke-done\.mp3/);
    assert.match(ok.text, /已完成/);

    // Failure path: failed submit must not refresh logs, must not show a new active row, must not start 2s polling.
    const bad = harness({ failSubmit: true });
    await bad.flush();
    const badCalls = bad.logsCalls;
    bad.input().props.onChange({ target: { value: 'D:/clips/fail.mp3' } });
    await bad.flush();
    bad.button('开始解析').props.onClick();
    await bad.flush();
    assert.equal(bad.logsCalls, badCalls, 'failed submit does not trigger log refresh');
    assert.match(bad.text, /提交解析失败/);
    assert.equal(bad.intervals.filter((x) => x.ms === 2000 && x.active).length, 0);
    assert.equal(bad.text.includes('smoke-active.mp3'), false);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.setInterval = previousSetInterval;
    globalThis.clearInterval = previousClearInterval;
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
  }
});
