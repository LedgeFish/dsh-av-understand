// S4.5 (0.13.0): move avu task folders when the user changes outputRoot in the sidebar.
// Only directories that look like avu tasks (job.json and/or timeline.json at their root) are touched;
// other folders under the old output root are left alone, and existing destinations are never overwritten.
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export function sameOutputPath(a, b) {
  const na = resolve(String(a)); const nb = resolve(String(b));
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function isInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}

async function exists(p) { try { await stat(p); return true; } catch { return false; } }

async function dirBytes(dir) {
  let total = 0;
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) total += await dirBytes(p); else total += (await stat(p)).size;
    }
  } catch { /* best-effort size only */ }
  return total;
}

async function moveDir(src, dst) {
  try { await rename(src, dst); }
  catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    // Cross-volume move: copy (never overwrite), then remove the source.
    await cp(src, dst, { recursive: true, errorOnExist: true, force: false });
    await rm(src, { recursive: true, force: true });
  }
}

async function rewriteJson(file, mutate) {
  let raw; try { raw = await readFile(file, 'utf8'); } catch { return; }
  let obj; try { obj = JSON.parse(raw); } catch { return; }
  let changed = false;
  try { changed = mutate(obj) === true; } catch { return; }
  if (changed) await writeFile(file, JSON.stringify(obj, null, 2), 'utf8');
}

/** Does a stored path point at this task directory (same path, or the same unique folder name under an older root)? */
function matchesTaskDir(value, oldDir) {
  if (typeof value !== 'string' || !value) return false;
  if (sameOutputPath(value, oldDir)) return true;
  try { return basename(resolve(value)).toLowerCase() === basename(resolve(oldDir)).toLowerCase(); } catch { return false; }
}

/** Keep job.json / timeline.json path fields consistent with a moved task directory. */
async function rewriteTaskPaths(dir, oldDir, newDir) {
  await rewriteJson(join(dir, 'job.json'), (j) => {
    let changed = false;
    if (matchesTaskDir(j.dir, oldDir)) { j.dir = newDir; changed = true; }
    if (matchesTaskDir(dirname(String(j.timelinePath || '')), oldDir) && basename(String(j.timelinePath || '')).toLowerCase() === 'timeline.json') {
      j.timelinePath = join(newDir, 'timeline.json'); changed = true;
    }
    return changed;
  });
  await rewriteJson(join(dir, 'timeline.json'), (j) => {
    if (j.source && typeof j.source === 'object' && matchesTaskDir(j.source.artifactDir, oldDir)) {
      j.source.artifactDir = newDir; return true;
    }
    return false;
  });
}

/** Repair job.json/timeline.json path fields for every avu task folder under `root` (best effort). */
export async function repairArtifactPaths(root, { log = () => {} } = {}) {
  const base = resolve(String(root || '')); let entries = [];
  try { entries = await readdir(base, { withFileTypes: true }); } catch { return { repaired: [], failed: [] }; }
  const repaired = []; const failed = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = join(base, ent.name);
    const isTask = (await exists(join(dir, 'job.json'))) || (await exists(join(dir, 'timeline.json')));
    if (!isTask) continue;
    try {
      await rewriteJson(join(dir, 'job.json'), (j) => { let changed = false; if (typeof j.dir === 'string' && !sameOutputPath(j.dir, dir)) { j.dir = dir; changed = true; } if (typeof j.timelinePath === 'string' && !sameOutputPath(j.timelinePath, join(dir, 'timeline.json'))) { j.timelinePath = join(dir, 'timeline.json'); changed = true; } return changed; });
      await rewriteJson(join(dir, 'timeline.json'), (j) => { if (j.source && typeof j.source === 'object' && typeof j.source.artifactDir === 'string' && !sameOutputPath(j.source.artifactDir, dir)) { j.source.artifactDir = dir; return true; } return false; });
      repaired.push(dir); log(`repaired task paths: ${dir}`);
    } catch (e) { failed.push({ dir, error: String(e?.message ?? e) }); }
  }
  return { repaired, failed };
}

/**
 * Move all avu task directories from `from` to `to`.
 * - leaves non-task directories under `from` untouched
 * - records conflicts (same name under `to`) and skips them (never overwrites)
 * - on failure, attempts to move already-moved tasks back and throws
 * @returns {Promise<{oldRoot:string,newRoot:string,moved:{name:string,bytes:number,from:string,to:string}[],skipped:{name:string,reason:string}[],conflicts:{name:string,reason:string}[]}>}
 */
export async function migrateArtifacts({ from, to, log = () => {} } = {}) {
  const oldRoot = resolve(String(from || '')); const newRoot = resolve(String(to || ''));
  const result = { oldRoot, newRoot, moved: [], skipped: [], conflicts: [] };
  if (sameOutputPath(oldRoot, newRoot)) return result;
  if (isInside(newRoot, oldRoot) || isInside(oldRoot, newRoot)) {
    throw new Error(`新旧输出目录不能互相包含：${oldRoot} → ${newRoot}`);
  }
  let entries = [];
  try { entries = await readdir(oldRoot, { withFileTypes: true }); }
  catch (e) {
    if (e?.code === 'ENOENT') { await mkdir(newRoot, { recursive: true }); return result; }
    throw e;
  }
  await mkdir(newRoot, { recursive: true });
  const moved = [];
  try {
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      const src = join(oldRoot, name);
      const isTask = (await exists(join(src, 'job.json'))) || (await exists(join(src, 'timeline.json')));
      if (!isTask) { result.skipped.push({ name, reason: 'not an avu task directory' }); continue; }
      const dst = join(newRoot, name);
      if (await exists(dst)) { result.conflicts.push({ name, reason: 'destination already exists' }); continue; }
      const bytes = await dirBytes(src);
      await moveDir(src, dst);
      moved.push({ name, from: src, to: dst, bytes });
      await rewriteTaskPaths(dst, src, dst);
      log(`migrated task ${name} -> ${dst} (${bytes} bytes)`);
    }
  } catch (e) {
    const rollbackErrors = [];
    for (const m of moved.reverse()) {
      try { await moveDir(m.to, m.from); await rewriteTaskPaths(m.from, m.to, m.from); }
      catch (re) { rollbackErrors.push(`${m.name}: ${re?.message ?? re}`); }
    }
    throw new Error(`迁移旧产物失败：${e?.message ?? e}${rollbackErrors.length ? `；回滚也有失败：${rollbackErrors.join('; ')}` : '（已回滚已移动的任务）'}`);
  }
  result.moved = moved.map((m) => ({ name: m.name, bytes: m.bytes, from: m.from, to: m.to }));
  return result;
}

/** Undo a migration reported by migrateArtifacts (used if the config edit fails after ack). */
export async function rollbackArtifactMigration(moved = [], { log = () => {} } = {}) {
  const errors = [];
  for (const m of [...moved].reverse()) {
    try {
      if (await exists(m.from)) { errors.push(`${m.name}: old path already exists`); continue; }
      await moveDir(m.to, m.from);
      await rewriteTaskPaths(m.from, m.to, m.from);
      log(`rolled back task ${m.name} -> ${m.from}`);
    } catch (e) { errors.push(`${m.name}: ${e?.message ?? e}`); }
  }
  return errors;
}

/**
 * Move model files when audioDataRoot changes: <oldDataRoot>/models/* -> <newDataRoot>/models/*.
 * Audio model folders and visual/ (LNN/TRNN) move together; .gitkeep stays in the old models dir;
 * a same-name entry under the new root is never overwritten. Failures roll back moved entries.
 * @returns {Promise<{oldRoot:string,newRoot:string,moved:{name:string,bytes:number,from:string,to:string}[],skipped:{name:string,reason:string}[],conflicts:{name:string,reason:string}[]}>}
 */
export async function migrateModelStore({ from, to, log = () => {} } = {}) {
  const oldData = resolve(String(from || '')); const newData = resolve(String(to || ''));
  const oldRoot = join(oldData, 'models'); const newRoot = join(newData, 'models');
  const result = { oldRoot, newRoot, moved: [], skipped: [], conflicts: [] };
  if (sameOutputPath(oldData, newData)) return result;
  if (isInside(newData, oldData) || isInside(oldData, newData)) {
    throw new Error(`新旧模型数据根目录不能互相包含：${oldData} → ${newData}`);
  }
  let entries = [];
  try { entries = await readdir(oldRoot, { withFileTypes: true }); }
  catch (e) {
    if (e?.code === 'ENOENT') { await mkdir(newRoot, { recursive: true }); return result; }
    throw e;
  }
  await mkdir(newRoot, { recursive: true });
  const moved = [];
  try {
    for (const ent of entries) {
      if (ent.name === '.gitkeep') continue;
      const src = join(oldRoot, ent.name); const dst = join(newRoot, ent.name);
      if (await exists(dst)) { result.conflicts.push({ name: ent.name, reason: 'destination already exists' }); continue; }
      const bytes = ent.isDirectory() ? await dirBytes(src) : (await stat(src)).size;
      await moveDir(src, dst);
      moved.push({ name: ent.name, from: src, to: dst, bytes });
      log(`migrated model entry ${ent.name} -> ${dst} (${bytes} bytes)`);
    }
  } catch (e) {
    const rollbackErrors = [];
    for (const m of moved.reverse()) {
      try { await moveDir(m.to, m.from); } catch (re) { rollbackErrors.push(`${m.name}: ${re?.message ?? re}`); }
    }
    throw new Error(`迁移模型文件失败：${e?.message ?? e}${rollbackErrors.length ? `；回滚也有失败：${rollbackErrors.join('; ')}` : '（已回滚已移动的模型）'}`);
  }
  result.moved = moved.map((m) => ({ name: m.name, bytes: m.bytes, from: m.from, to: m.to }));
  return result;
}

/** Undo a model migration reported by migrateModelStore (used if the config edit fails after ack). */
export async function rollbackModelMigration(moved = [], { log = () => {} } = {}) {
  const errors = [];
  for (const m of [...moved].reverse()) {
    try {
      if (await exists(m.from)) { errors.push(`${m.name}: old path already exists`); continue; }
      await moveDir(m.to, m.from);
      log(`rolled back model entry ${m.name} -> ${m.from}`);
    } catch (e) { errors.push(`${m.name}: ${e?.message ?? e}`); }
  }
  return errors;
}
