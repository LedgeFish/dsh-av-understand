// P4 (0.18.0): independent, compact task history ledger for the home-page parse log.
// It lives outside outputRoot so T3 artifact cleanup never removes it. JobManager is the only
// producer; TaskHistoryStore is the single serialized writer (temp file + atomic rename).
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, stat, lstat, rm, open } from 'node:fs/promises';

export const TASK_HISTORY_VERSION = 1;
export const DEFAULT_HISTORY_LIMIT = 1000;
export const ACTIVE_STATUSES = Object.freeze(['queued', 'running']);
export const DONE_STATUSES = Object.freeze(['coarse_ready', 'deep_ready', 'audio_ready']);
export const TERMINAL_STATUSES = Object.freeze([...DONE_STATUSES, 'failed', 'interrupted']);
export const LOG_TAIL_MAX_BYTES = 65_536;
export const LOG_TAIL_MAX_LINES = 200;

export function defaultTaskHistoryPath(env = process.env) {
  const home = env.DSH_HOME || join(env.USERPROFILE || env.HOME || homedir(), '.dsh');
  return join(home, 'plugins-data', 'avu', 'task-history.json');
}

export function isActiveStatus(s) { return ACTIVE_STATUSES.includes(s); }
export function isTerminalStatus(s) { return TERMINAL_STATUSES.includes(s); }
function finiteNum(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function cleanIso(v) { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
function truncate(v, n) { const s = String(v ?? ''); return s.length > n ? s.slice(0, n) : s; }

function logStatusFilter(status) {
  const s = String(status ?? 'all').trim().toLowerCase();
  if (!['all', 'active', 'failed', 'done', 'interrupted'].includes(s)) return null;
  return s;
}
export function statusBucket(status) {
  if (ACTIVE_STATUSES.includes(status)) return 'active';
  if (status === 'failed') return 'failed';
  if (DONE_STATUSES.includes(status)) return 'done';
  if (status === 'interrupted') return 'interrupted';
  return 'unknown';
}
export function statusFilterMatches(status, filter = 'all') {
  const f = String(filter ?? 'all').toLowerCase();
  if (f === 'all') return true;
  return statusBucket(status) === f;
}

/** Only whitelisted, compact fields leave a job; never copy inputRaw/share text/transcript text. */
export function buildHistoryItem(job, { timeline = null, outputRoot = null, fallbackUpdatedAt = null } = {}) {
  if (!job || !job.id) return null;
  const tl = timeline || job.timeline || null;
  const tr = tl?.transcript || null;
  const status = String(job.status || 'queued');
  const nowIso = new Date().toISOString();
  const createdAt = cleanIso(job.createdAt) || cleanIso(tl?.createdAt) || cleanIso(fallbackUpdatedAt) || nowIso;
  const updatedAt = cleanIso(job.updatedAt) || cleanIso(tl?.updatedAt) || cleanIso(fallbackUpdatedAt) || createdAt;
  const terminal = isTerminalStatus(status);
  const duration = finiteNum(job.video?.duration ?? job.mediaDuration ?? job.duration);
  const sheetsRaw = job.sheets ?? tl?.coarse?.sheetCount;
  const sheetCount = finiteNum(sheetsRaw);
  const platform = job.platform || null;
  const label = job.sourceInfo?.title || job.sourceInfo?.name || job.inputName || job.title
    || (job.inputKind === 'url' ? (platform ? `链接（${platform}）` : '链接任务') : '本地文件');
  return {
    jobId: String(job.id),
    createdAt, updatedAt,
    inputKind: job.inputKind === 'url' ? 'url' : 'local',
    platform,
    mediaKind: job.mediaKind || (job.audioOnly ? 'audio' : 'video'),
    sourceLabel: truncate(label, 300),
    status, stage: job.stage || null,
    failedStage: job.failedStage || null,
    failureCode: job.failureCode || null,
    reason: job.reason ? truncate(job.reason, 500) : null,
    durationSec: duration === null ? null : +duration.toFixed(3),
    sheetCount: sheetCount === null ? null : Math.max(0, Math.round(sheetCount)),
    hasTranscript: tr?.status === 'ok',
    artifactDir: job.dir || job.artifactDir || null,
    outputRoot: outputRoot ? resolve(String(outputRoot)) : null,
    endedAt: terminal ? (cleanIso(job.endedAt) || updatedAt) : null,
  };
}

function mergePreferNewer(map, item) {
  if (!item?.jobId) return false;
  const old = map.get(item.jobId);
  const tNew = Date.parse(item.updatedAt); const tOld = old ? Date.parse(old.updatedAt) : -Infinity;
  const prefer = !old || tNew > tOld || (tNew === tOld && isTerminalStatus(item.status) && !isTerminalStatus(old.status));
  if (!prefer) return false;
  map.set(item.jobId, item); return true;
}
function isDirectChild(root, dir) {
  try { const r = resolve(root); const d = resolve(dir); return d !== r && dirname(d) === r; }
  catch { return false; }
}

export class TaskHistoryStore {
  constructor({ filePath, outputRoot, maxEntries = DEFAULT_HISTORY_LIMIT, logger = () => {}, now = () => new Date(), fs: fsOverride = {} } = {}) {
    if (!filePath) throw new Error('TaskHistoryStore: filePath is required');
    if (!outputRoot) throw new Error('TaskHistoryStore: outputRoot is required');
    this.filePath = resolve(filePath);
    this.outputRoot = resolve(outputRoot);
    this.maxEntries = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : DEFAULT_HISTORY_LIMIT;
    this.logger = logger;
    this.now = now;
    this.items = new Map();
    this.clearedAt = null;
    this.degraded = false;
    this.corruptFile = null;
    this.dirty = false;
    this._pending = null;
    this._chain = Promise.resolve();
    this.fs = { mkdir, readFile, writeFile, rename, readdir, stat, lstat, rm, open, realpath: async (p) => p, ...fsOverride };
  }

  _nowIso() { const d = this.now(); return (d instanceof Date ? d : new Date(d)).toISOString(); }

  async _readJson(file) {
    let raw;
    try { raw = await this.fs.readFile(file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
    try { return JSON.parse(raw); } catch { const err = new Error('invalid_json'); err.code = 'EJSON'; throw err; }
  }

  async _preserveCorrupt(reason) {
    const stamp = this._nowIso().replace(/[:.]/g, '-');
    const dest = `${this.filePath}.corrupt-${stamp}-${randomUUID().slice(0, 6)}`;
    try { await this.fs.rename(this.filePath, dest); this.corruptFile = dest; this.logger(`history corrupted (${reason}); preserved at ${dest}`); }
    catch (e) { this.logger(`history corrupted (${reason}); could not preserve: ${String(e?.message ?? e)}`); }
    this.degraded = true;
  }

  async _load() {
    let parsed;
    try { parsed = await this._readJson(this.filePath); }
    catch (e) { if (e?.code === 'EJSON') { await this._preserveCorrupt('invalid json'); return; } this.logger(`history read failed: ${String(e?.message ?? e)}`); this.degraded = true; return; }
    if (parsed === null) return;
    let list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) { list = parsed.items; this.clearedAt = cleanIso(parsed.clearedAt); }
    if (!list) { await this._preserveCorrupt('invalid structure'); return; }
    for (const item of list) {
      if (!item || typeof item !== 'object' || typeof item.jobId !== 'string' || !item.jobId) continue;
      const clean = { ...item };
      if (!cleanIso(clean.updatedAt)) clean.updatedAt = cleanIso(clean.createdAt) || this._nowIso();
      if (!cleanIso(clean.createdAt)) clean.createdAt = clean.updatedAt;
      this.items.set(clean.jobId, clean);
    }
  }

  async _readDirItem(dir, root) {
    if (!isDirectChild(root, dir)) return null;
    const st = await this.fs.lstat(dir).catch(() => null);
    if (!st || !st.isDirectory() || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) return null;
    let real = resolve(dir);
    try { real = await this.fs.realpath(dir); } catch { /* keep lexical */ }
    if (!isDirectChild(root, real)) return null;
    const job = await this._readJson(join(dir, 'job.json')).catch(() => null);
    if (!job || !job.id) return null;
    if (basename(dir) && !String(job.dir || '').trim()) { /* old jobs may not carry dir */ }
    const timeline = await this._readJson(join(dir, 'timeline.json')).catch(() => null);
    const mtime = (await this.fs.stat(join(dir, 'job.json')).catch(() => null))?.mtime;
    return buildHistoryItem(job, { timeline, outputRoot: root, fallbackUpdatedAt: mtime ? new Date(mtime).toISOString() : null });
  }

  async backfillFromOutputRoot() {
    let entries = [];
    try { entries = await this.fs.readdir(this.outputRoot, { withFileTypes: true }); } catch { return 0; }
    let added = 0;
    for (const e of entries) {
      if (!e.isDirectory() || (typeof e.isSymbolicLink === 'function' && e.isSymbolicLink())) continue;
      const item = await this._readDirItem(join(this.outputRoot, e.name), this.outputRoot);
      if (item && mergePreferNewer(this.items, item)) { added += 1; this.dirty = true; }
    }
    return added;
  }

  async reconcileActive(activeIds = []) {
    const active = new Set(activeIds || []);
    let changed = 0;
    for (const [id, item] of [...this.items]) {
      if (!isActiveStatus(item.status) || active.has(id)) continue;
      let disk = null;
      for (const root of [...new Set([this.outputRoot, item.outputRoot].filter(Boolean).map((x) => resolve(x)))]) {
        let dir = item.artifactDir ? resolve(item.artifactDir) : null;
        if (!dir || !isDirectChild(root, dir)) { if (item.artifactDir) dir = join(root, basename(item.artifactDir)); else dir = null; }
        if (!dir) continue;
        const candidate = await this._readDirItem(dir, root);
        if (candidate && candidate.jobId === id) { disk = candidate; break; }
      }
      if (disk && isTerminalStatus(disk.status)) { mergePreferNewer(this.items, disk); changed += 1; continue; }
      const now = this._nowIso();
      this.items.set(id, { ...item, status: 'interrupted', stage: item.stage || 'interrupted', failureCode: 'interrupted', reason: '插件已重载/崩溃，任务已中断', endedAt: now, updatedAt: now });
      changed += 1; this.dirty = true;
    }
    return changed;
  }

  prune() {
    const terminal = [...this.items.values()].filter((i) => !isActiveStatus(i.status)).sort((a, b) => {
      const dt = Date.parse(b.updatedAt) - Date.parse(a.updatedAt); return dt || b.jobId.localeCompare(a.jobId);
    });
    if (terminal.length <= this.maxEntries) return 0;
    let removed = 0;
    for (const item of terminal.slice(this.maxEntries)) { if (this.items.delete(item.jobId)) removed += 1; }
    if (removed) this.dirty = true;
    return removed;
  }

  record(job, { timeline = null } = {}) {
    const item = buildHistoryItem(job, { timeline, outputRoot: this.outputRoot, fallbackUpdatedAt: this._nowIso() });
    if (!item) return Promise.resolve(false);
    mergePreferNewer(this.items, item);
    this.prune();
    this.dirty = true;
    return this.flush();
  }

  _schedule() {
    if (this._pending) return this._pending;
    this._pending = this._chain.then(() => this._flushLoop()).finally(() => { this._pending = null; });
    this._chain = this._pending.catch(() => {});
    return this._pending;
  }

  async _flushLoop() {
    while (this.dirty) {
      this.dirty = false;
      const ok = await this._writeSnapshot();
      if (!ok) { this.dirty = true; return false; }
    }
    return true;
  }

  async _writeSnapshot() {
    const tmp = `${this.filePath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    const payload = { version: TASK_HISTORY_VERSION, updatedAt: this._nowIso(), clearedAt: this.clearedAt, items: [...this.items.values()].sort((a, b) => { const dt = Date.parse(b.updatedAt) - Date.parse(a.updatedAt); return dt || b.jobId.localeCompare(a.jobId); }) };
    try {
      await this.fs.mkdir(dirname(this.filePath), { recursive: true });
      await this.fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
      await this.fs.rename(tmp, this.filePath);
      return true;
    } catch (e) {
      try { await this.fs.rm(tmp, { force: true }); } catch { /* ignore */ }
      this.logger(`history write failed (will retry): ${String(e?.message ?? e)}`);
      return false;
    }
  }

  async flush() {
    let ok = await this._schedule();
    if (!ok && this.dirty) ok = await this._schedule();
    return ok;
  }

  async init({ activeIds = [] } = {}) {
    await this._load();
    await this.backfillFromOutputRoot();
    await this.reconcileActive(activeIds);
    this.prune();
    await this.flush();
    return this;
  }

  listItems() { return [...this.items.values()].map((x) => ({ ...x })); }
  getItem(id) { const x = this.items.get(String(id || '')); return x ? { ...x } : null; }
  get degradedState() { return this.degraded; }

  async clear({ keepActive = true } = {}) {
    const removed = [];
    for (const [id, item] of [...this.items]) {
      if (keepActive && isActiveStatus(item.status)) continue;
      removed.push(id); this.items.delete(id);
    }
    this.clearedAt = this._nowIso();
    this.dirty = true;
    const persisted = await this.flush();
    return { cleared: removed.length, keptActive: this.items.size, persisted, clearedAt: this.clearedAt };
  }
}

export function mergeLogItems(historyItems = [], managerItems = [], { clearedAt = null } = {}) {
  const map = new Map();
  for (const item of historyItems) if (item?.jobId) map.set(item.jobId, { ...item });
  const clearedMs = clearedAt ? Date.parse(clearedAt) : NaN;
  for (const item of managerItems) {
    if (!item?.jobId) continue;
    if (!isActiveStatus(item.status) && Number.isFinite(clearedMs) && Date.parse(item.updatedAt) <= clearedMs) continue;
    map.set(item.jobId, { ...item });
  }
  return [...map.values()];
}

export function encodeLogCursor(item) {
  return Buffer.from(JSON.stringify({ v: 1, updatedAt: item.updatedAt, jobId: item.jobId }), 'utf8').toString('base64url');
}
export function decodeLogCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  try {
    const o = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (!o || o.v !== 1 || typeof o.updatedAt !== 'string' || typeof o.jobId !== 'string' || !Number.isFinite(Date.parse(o.updatedAt))) throw new Error('bad cursor');
    return { updatedAt: o.updatedAt, jobId: o.jobId };
  } catch { const e = new Error('invalid_cursor'); e.code = 'invalid_cursor'; throw e; }
}

export function parseLogLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return 20;
  if (!/^\d+$/.test(String(raw).trim())) { const e = new Error('invalid_limit'); e.code = 'invalid_limit'; throw e; }
  const n = Number(raw); if (!(n > 0)) { const e = new Error('invalid_limit'); e.code = 'invalid_limit'; throw e; }
  return Math.min(100, n);
}

export function paginateLogItems({ items = [], limit = 20, cursor = null, status = 'all' } = {}) {
  if (!logStatusFilter(status)) { const e = new Error('invalid_status'); e.code = 'invalid_status'; throw e; }
  const cur = decodeLogCursor(cursor);
  const all = [...items];
  const filtered = all.filter((i) => statusFilterMatches(i.status, status)).sort((a, b) => {
    const dt = Date.parse(b.updatedAt) - Date.parse(a.updatedAt); return dt || b.jobId.localeCompare(a.jobId);
  });
  const after = cur ? filtered.filter((i) => Date.parse(i.updatedAt) < Date.parse(cur.updatedAt) || (Date.parse(i.updatedAt) === Date.parse(cur.updatedAt) && i.jobId < cur.jobId)) : filtered;
  const page = after.slice(0, limit);
  const nextCursor = page.length === limit && after.length > limit ? encodeLogCursor(page[page.length - 1]) : null;
  return { items: page, total: filtered.length, nextCursor, activeCount: all.filter((i) => isActiveStatus(i.status)).length };
}

export function sanitizeLogText(input) {
  let s = String(input ?? '');
  // URLs: drop userinfo, query and fragment before any log line is shown.
  s = s.replace(/https?:\/\/[^\s<>"']+/gi, (raw) => {
    try { const u = new URL(raw); u.username = ''; u.password = ''; u.search = ''; u.hash = ''; return u.toString(); }
    catch { return '[url]'; }
  });
  s = s.replace(/\b(Authorization|Cookie|Set-Cookie|Proxy-Authorization)\s*[:=]\s*[^\r\n]+/gi, '$1: [redacted]');
  s = s.replace(/\b(Bearer)\s+[A-Za-z0-9._~+\/-]+/gi, '$1 [redacted]');
  s = s.replace(/\b([A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|passwd|token)[A-Za-z0-9_-]*)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '[redacted]');
  // Local paths can appear in run.log/reason; keep diagnostics useful without revealing them verbatim.
  s = s.replace(/\b[A-Za-z]:\\[^\s"'<>|]+/g, '[path]');
  s = s.replace(/\\\\[^\s"'<>|]+/g, '[path]');
  s = s.replace(/(?:\/Users|\/home)\/[^\s"'<>]+/g, '[path]');
  return s;
}

export async function readLogTail(filePath, { maxBytes = LOG_TAIL_MAX_BYTES, maxLines = LOG_TAIL_MAX_LINES, fs: fsOverride = {} } = {}) {
  const fsp = { ...{ open }, ...fsOverride };
  let handle;
  try {
    handle = await fsp.open(filePath, 'r');
    const st = await handle.stat();
    if (!st.isFile()) return { available: false, reason: 'not_file' };
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    if (len > 0) await handle.read(buf, 0, len, start);
    let bytes = buf; let cut = start > 0;
    if (cut) { const nl = buf.indexOf(0x0a); if (nl >= 0 && nl + 1 < buf.length) bytes = buf.subarray(nl + 1); }
    let text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    let lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const linesTruncated = lines.length > maxLines;
    if (linesTruncated) lines = lines.slice(-maxLines);
    const sanitized = lines.map((l) => sanitizeLogText(l)).join('\n');
    return { available: true, text: sanitized, lines: lines.length, bytes: Buffer.byteLength(sanitized, 'utf8'), totalBytes: st.size, bytesRead: bytes.length, truncated: cut || linesTruncated, ...(cut ? { truncatedBytes: true } : {}), ...(linesTruncated ? { truncatedLines: true } : {}) };
  } catch (e) {
    if (e?.code === 'ENOENT') return { available: false, reason: 'missing' };
    return { available: false, reason: 'read_failed' };
  } finally { try { await handle?.close(); } catch { /* ignore */ } }
}

export { logStatusFilter, isDirectChild, mergePreferNewer };
