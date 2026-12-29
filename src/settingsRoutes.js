// S4.2 UI settings backend: configuration (through the profile configEditor) and
// audio-model management for the sidebar settings page. One prefix route on webServer.
import { readFileSync } from 'node:fs';
import { readdir, rm, stat, lstat, realpath, readFile } from 'node:fs/promises';
import { basename, join, relative, isAbsolute, resolve } from 'node:path';
import { DEFAULTS, Config, readConfig } from './config.js';
import { ModelStore } from './stt/host/model-store.js';
import { catalogEntry } from './stt/shared/models.js';
import { effectiveAudioEngine, audioDataRoot, parseAudioOrigins, DEFAULT_AUDIO_DATA_ROOT } from './audio.js';
import { VISUAL_MODELS, visualModelDir, visualModelStatus, downloadVisualModel } from './visualModels.js';
import { migrateArtifacts, rollbackArtifactMigration, migrateModelStore, rollbackModelMigration, sameOutputPath } from './artifactMigration.js';
import { CLOUD_PROVIDER_IDS, CLOUD_PROVIDER_INFO, CLOUD_CONFIG_DEFAULTS, createCloudSecrets, cloudCredentialStatus, testCloudProvider } from './cloudAsr.js';
import { mergeLogItems, buildHistoryItem, paginateLogItems, parseLogLimit, sanitizeLogText, readLogTail, isActiveStatus, isDirectChild } from './taskHistory.js';

export const API_PREFIX = '/dsh-av-understand';
export const CONFIG_KEYS = new Set(Object.keys(Config?.dict ?? {}));
export const RESTART_KEYS = Object.freeze(['outputRoot', 'browserCdpPort', 'browserProfileDir', 'browserPath', 'useAurabotBrowser', 'maxDownloadBytes', 'downloadTimeoutMs', 'ffmpegPath', 'ffprobePath', 'audioDataRoot']);

/** Audio models avu uses. required = needed by every engine; engines = which engine needs it. */
export const AUDIO_MODELS = Object.freeze([
  { kind: 'vad', id: 'silero', label: 'Silero VAD v4', purpose: '语音活动检测（VAD）：找出语音段再送识别，两种引擎都需要。', engines: ['sensevoice', 'paraformer'], required: true },
  { kind: 'sensevoice', id: 'small', label: 'SenseVoice small · int8', purpose: 'SenseVoice 引擎的识别模型：中/英/日/韩/粤，自带标点与数字规整。', engines: ['sensevoice'] },
  { kind: 'paraformer', id: 'zh-2023-09-14', label: 'Paraformer 中文 · int8', purpose: 'Paraformer 引擎的中文识别模型（2023-09-14 版）。', engines: ['paraformer'] },
  { kind: 'punctuation', id: 'ct-transformer-zh-en-2024-04-12', label: 'CT-Transformer 标点 · zh/en', purpose: 'Paraformer 引擎的标点恢复模型（Paraformer 自身不输出标点）。', engines: ['paraformer'] },
]);

class HttpError extends Error { constructor(status, message, code) { super(message); this.status = status; if (code) this.code = code; } }

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求体过大');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { throw new HttpError(400, '请求体不是合法的 JSON 对象'); }
}

/** Deep-merge a patch; null deletes a key so the field falls back to the schema default. */
export function mergeConfig(current, inherited, patch) {
  const out = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const base = { ...(inherited?.[k] ?? {}), ...(current?.[k] ?? {}) };
      out[k] = mergeConfig(base, {}, v);
    } else if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

function schemaDefaults() {
  try { const d = readConfig(Config({})); return { ...DEFAULTS, ...d }; } catch { return { ...DEFAULTS }; }
}

async function dirBytes(dir) {
  let total = 0;
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) total += await dirBytes(p); else total += (await stat(p)).size;
    }
  } catch { /* missing */ }
  return total;
}

/**
 * @param {any} ctx  @param {{ getConfig: () => any, manager: any, audioRuntime: any, version?: string, log?: (m: string) => void }} deps
 */
export function registerSettingsRoutes(ctx, { getConfig, manager, audioRuntime, history = null, version = '', log = () => {}, fetch: fetchImpl, visualModels = VISUAL_MODELS, cloudSecrets = null, cloudFetch = undefined, onConfigSaved = null, getWarnings = () => [] }) {
  // T2: cloud credentials are read only from the DSH credentials seam; this module never returns their values.
  const secrets = cloudSecrets || createCloudSecrets(ctx?.credentials || null);
  /** @type {Map<string, any>} */
  const installs = new Map();
  let installSeq = 0;
  // Low-risk memory bound: finished download statuses are only needed for recent UI polling.
  const MAX_FINISHED_INSTALLS = 100;
  const pruneInstalls = () => {
    if (installs.size <= MAX_FINISHED_INSTALLS) return;
    for (const [id, task] of installs) {
      if (installs.size <= MAX_FINISHED_INSTALLS) break;
      if (task.state !== 'running') installs.delete(id);
    }
  };
  const storeOf = (config) => new ModelStore(audioDataRoot(config), { origins: parseAudioOrigins(config.audioModelOrigins), ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const activeAudioJobs = () => [...(manager?.jobs?.values?.() ?? [])].filter((j) => (j.status === 'queued' || j.status === 'running') && (j.mediaKind === 'audio' || j.wantAudio === true));
  const activeVideoJobs = () => [...(manager?.jobs?.values?.() ?? [])].filter((j) => (j.status === 'queued' || j.status === 'running') && j.audioOnly !== true && j.mediaKind !== 'audio');
  const visualCatalog = () => (Array.isArray(visualModels) ? visualModels : VISUAL_MODELS);
  const findVisualModel = (id) => visualCatalog().find((m) => m.id === id) || null;
  const findModel = (kind, id) => (kind === 'visual' ? findVisualModel(id) : AUDIO_MODELS.find((m) => m.kind === kind && m.id === id));

  /* ------------------------------------------------------------ T2 cloud ASR (no secret values ever leave the host) */
  async function listCloud() {
    const cfg = readConfig(getConfig());
    const providers = [];
    for (const id of CLOUD_PROVIDER_IDS) {
      const info = CLOUD_PROVIDER_INFO[id];
      const st = await cloudCredentialStatus(secrets, id);
      const settings = {}; const defaults = {};
      for (const key of info.configKeys) { settings[key] = cfg[key]; defaults[key] = CLOUD_CONFIG_DEFAULTS[key]; }
      providers.push({
        id, label: info.label, purpose: info.purpose, baseUrlKey: info.baseUrlKey, configKeys: info.configKeys,
        fields: st.fields, missing: st.missing, configured: st.configured, settings, defaults,
      });
    }
    const engine = CLOUD_PROVIDER_IDS.includes(cfg.cloudEngine) ? cfg.cloudEngine : null;
    return {
      localEngine: effectiveAudioEngine(cfg), enabled: cfg.cloudAsrEnabled === true && Boolean(engine), engine,
      credentialsAvailable: secrets.available === true, providers,
      notice: '启用云端后，本次音频会发送给你选择的服务商；不启用则只在本机转写。默认始终本地；只有填写凭据并显式启用后才会发送该次音频。',
    };
  }

  async function saveCloudCredentials(body) {
    const provider = String(body?.provider || '');
    const info = CLOUD_PROVIDER_INFO[provider];
    if (!info) throw new HttpError(400, '未知云端引擎：' + provider);
    const allowed = new Set(info.fields.map((f) => f.name));
    const patch = body?.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : {};
    const clean = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!allowed.has(k)) throw new HttpError(400, '未知凭据字段：' + k);
      if (v === undefined) continue;
      const value = String(v).trim();
      if (value) clean[k] = value;
    }
    if (Object.keys(clean).length === 0) throw new HttpError(400, '请填写至少一项凭据');
    if (!secrets.available) throw new HttpError(500, '凭据服务不可用（DSH credentials 未注入）');
    await secrets.update(provider, clean);
    log(`cloud credentials updated: ${provider} fields=${Object.keys(clean).join(',')}`);
    const st = await cloudCredentialStatus(secrets, provider);
    return { ok: true, provider, configured: st.configured, fields: st.fields, missing: st.missing };
  }

  async function clearCloudCredentials(body) {
    const provider = String(body?.provider || '');
    if (!CLOUD_PROVIDER_INFO[provider]) throw new HttpError(400, '未知云端引擎：' + provider);
    await secrets.clear(provider);
    log(`cloud credentials cleared: ${provider}`);
    return { ok: true, provider };
  }

  async function runCloudTest(body) {
    const provider = String(body?.provider || '');
    if (!CLOUD_PROVIDER_INFO[provider]) throw new HttpError(400, '未知云端引擎：' + provider);
    try {
      const r = await testCloudProvider({ provider, config: readConfig(getConfig()), secrets, fetchImpl: cloudFetch });
      return { ok: true, provider, detail: r.detail || '' };
    } catch (e) {
      const message = String(e?.message ?? e).slice(0, 600);
      log(`cloud test failed: ${provider}: ${message.slice(0, 200)}`);
      return { ok: false, provider, message };
    }
  }
  async function getConfigView() {
    const config = readConfig(getConfig());
    // Read the version from disk on every request so a package.json bump shows up without a host restart.
    let currentVersion = version;
    try { currentVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || version; } catch { /* keep the loaded value */ }
    // 0.13.1: always expose the actual on-disk locations so the sidebar can show them (light grey) even
    // when the config fields are left empty / default.
    const envOutput = process.env.AVU_OUTPUT_ROOT || DEFAULTS.outputRoot;
    const envData = process.env.AVU_AUDIO_DATA_ROOT || DEFAULT_AUDIO_DATA_ROOT;
    const outputRootNow = resolve(String(config.outputRoot || envOutput));
    const dataRootNow = resolve(audioDataRoot(config));
    const modelsRootNow = resolve(dataRootNow, 'models');
    const defaultModelsRoot = resolve(envData, 'models');
    const paths = {
      outputRoot: outputRootNow, defaultOutputRoot: resolve(envOutput),
      dataRoot: dataRootNow, defaultDataRoot: resolve(envData),
      modelsRoot: modelsRootNow, visualModelsRoot: resolve(modelsRootNow, 'visual'),
      defaultModelsRoot, defaultVisualModelsRoot: resolve(defaultModelsRoot, 'visual'),
    };
    let warnings = [];
    try { warnings = getWarnings() || []; } catch { warnings = []; }
    if (!Array.isArray(warnings)) warnings = [];
    return { config, defaults: schemaDefaults(), paths, version: currentVersion, restartKeys: [...RESTART_KEYS], engines: ['sensevoice', 'paraformer'], warnings: warnings.map((w) => String(w).slice(0, 1000)) };
  }

  async function saveConfig(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, '配置补丁必须是对象');
    for (const key of Object.keys(patch)) if (!CONFIG_KEYS.has(key)) throw new HttpError(400, `未知配置项：${key}`);
    const editor = ctx.get('configEditor');
    if (!editor) throw new HttpError(500, '当前环境没有 configEditor 服务，无法保存配置');
    const entry = ctx.fiber?.entry;
    if (!entry) throw new HttpError(500, '找不到本插件的配置条目，无法保存');
    const keys = Object.keys(patch);
    const restart = keys.some((k) => RESTART_KEYS.includes(k));

    // Validate the effective next config up front so schema errors still answer 400 synchronously.
    let preview;
    try {
      const current = readConfig(getConfig());
      preview = readConfig(mergeConfig(current, {}, patch));
      if (Config) Config(preview);
    } catch (e) { throw new HttpError(400, `配置未通过校验：${String(e?.message ?? e).slice(0, 300)}`); }

    // 0.13.0: changing outputRoot moves existing avu task folders to the new root (never overwrites).
    // Running/queued tasks block the change; non-task folders under the old root are left untouched.
    let migration = null;
    if (Object.prototype.hasOwnProperty.call(patch, 'outputRoot')) {
      const currentCfg = readConfig(getConfig());
      const oldRoot = resolve(String(currentCfg.outputRoot || process.env.AVU_OUTPUT_ROOT || DEFAULTS.outputRoot));
      const newRoot = resolve(String(preview.outputRoot || process.env.AVU_OUTPUT_ROOT || DEFAULTS.outputRoot));
      if (!sameOutputPath(oldRoot, newRoot)) {
        const active = [...(manager?.jobs?.values?.() ?? [])].filter((j) => j.status === 'queued' || j.status === 'running');
        if (active.length) throw new HttpError(409, `有 ${active.length} 个任务正在运行/排队，等它们结束后再修改产物存储目录。`);
        try { migration = await migrateArtifacts({ from: oldRoot, to: newRoot, log: (m) => log(`[migrate] ${m}`) }); }
        catch (e) { throw new HttpError(500, `迁移旧产物失败，配置未保存：${String(e?.message ?? e).slice(0, 400)}`); }
      }
    }

    // 0.13.1: changing audioDataRoot moves the model store (<oldDataRoot>/models/*) to the new root,
    // including audio model folders and models/visual. Active tasks / busy ASR / running downloads block it.
    let modelMigration = null;
    if (Object.prototype.hasOwnProperty.call(patch, 'audioDataRoot')) {
      const currentCfg = readConfig(getConfig());
      const oldData = audioDataRoot(currentCfg);
      const newData = audioDataRoot(preview);
      if (!sameOutputPath(oldData, newData)) {
        const rollbackArtifactsIfNeeded = async () => {
          if (migration && migration.moved.length) await rollbackArtifactMigration(migration.moved, { log: (m) => log(m) }).catch(() => {});
          migration = null;
        };
        const active = [...(manager?.jobs?.values?.() ?? [])].filter((j) => j.status === 'queued' || j.status === 'running');
        if (active.length) { await rollbackArtifactsIfNeeded(); throw new HttpError(409, `有 ${active.length} 个任务正在运行/排队，等它们结束后再修改模型目录。`); }
        if (audioRuntime?.engine?.status?.().busy === true) { await rollbackArtifactsIfNeeded(); throw new HttpError(409, '音频转写正在使用模型，等结束后再修改模型目录。'); }
        if ([...installs.values()].some((t) => t.state === 'running')) { await rollbackArtifactsIfNeeded(); throw new HttpError(409, '有模型正在下载，等下载结束后再修改模型目录。'); }
        try { modelMigration = await migrateModelStore({ from: oldData, to: newData, log: (m) => log(`[migrate-model] ${m}`) }); }
        catch (e) {
          await rollbackArtifactsIfNeeded();
          throw new HttpError(500, `迁移旧模型失败，配置未保存：${String(e?.message ?? e).slice(0, 400)}`);
        }
      }
    }

    const edit = () => editor.edit(entry, (current, inherited) => {
      const merged = mergeConfig(current ?? {}, inherited ?? {}, patch);
      try { if (Config) Config(merged); } catch (e) { throw new HttpError(400, `配置未通过校验：${String(e?.message ?? e).slice(0, 300)}`); }
      return merged;
    });

    log(`config saved: ${keys.join(',')}${restart ? ' (plugin reload)' : ''}${migration && migration.moved.length ? `; migrated ${migration.moved.length} task(s)` : ''}${modelMigration && modelMigration.moved.length ? `; migrated ${modelMigration.moved.length} model entries` : ''}`);
    const response = {
      ok: true, config: preview, restart,
      ...(migration ? { migration: { oldRoot: migration.oldRoot, newRoot: migration.newRoot, moved: migration.moved, skipped: migration.skipped, conflicts: migration.conflicts } } : {}),
      ...(modelMigration ? { modelMigration: { oldRoot: modelMigration.oldRoot, newRoot: modelMigration.newRoot, moved: modelMigration.moved, skipped: modelMigration.skipped, conflicts: modelMigration.conflicts } } : {}),
    };
    if (restart) {
      // The edit reloads this very plugin. Awaiting it inside the HTTP handler can lose the response
      // when the old plugin instance is disposed (the settings page then looks stuck on "reloading").
      // Kick the edit off and answer first; the client polls GET /config until the new instance responds.
      void edit().catch(async (e) => {
        log(`config save failed after acknowledgement: ${String(e?.message ?? e).slice(0, 400)}`);
        if (migration && migration.moved.length) {
          const errors = await rollbackArtifactMigration(migration.moved, { log: (m) => log(m) }).catch((re) => [String(re?.message ?? re)]);
          if (errors.length) log(`migration rollback incomplete: ${errors.join('; ')}`);
        }
        if (modelMigration && modelMigration.moved.length) {
          const errors = await rollbackModelMigration(modelMigration.moved, { log: (m) => log(m) }).catch((re) => [String(re?.message ?? re)]);
          if (errors.length) log(`model migration rollback incomplete: ${errors.join('; ')}`);
        }
      });
      return response;
    }
    await edit();
    // T3: cleanup settings are live; a save triggers one cleanup scan (the plugin instance stays alive).
    try { const maybe = onConfigSaved?.(keys, response.config); if (maybe && typeof maybe.catch === 'function') maybe.catch((e) => log(`onConfigSaved failed: ${String(e?.message ?? e).slice(0, 200)}`)); }
    catch (e) { log(`onConfigSaved failed: ${String(e?.message ?? e).slice(0, 200)}`); }
    return response;
  }

  /** S4.4 visual models: downloadable on demand, verified by sha256, stored under <dataRoot>/models/visual. */
  async function listVisualModels(cfg) {
    const root = visualModelDir(cfg);
    const videoJobs = activeVideoJobs().length;
    const models = [];
    for (const m of visualCatalog()) {
      const st = await visualModelStatus(cfg, m);
      const task = [...installs.values()].reverse().find((t) => t.kind === 'visual' && t.id === m.id) || null;
      const running = task?.state === 'running';
      models.push({
        kind: 'visual', id: m.id, file: m.file, label: m.label, purpose: m.purpose,
        sizeBytes: Number(m.sizeBytes) || 0, sha256: m.sha256, url: m.url,
        installed: st.installed, installedBytes: st.installedBytes, corrupt: st.corrupt, missing: st.missing,
        dir: st.dir, path: st.path,
        usedByCurrent: m.id === 'lnn',
        removable: st.exists && !running && videoJobs === 0,
        installTaskId: task ? task.taskId : null,
        install: task ? { taskId: task.taskId, state: task.state, phase: task.phase, file: task.file, fileIndex: task.fileIndex, fileCount: task.fileCount, bytes: task.bytes, totalBytes: task.totalBytes, error: task.error } : null,
      });
    }
    return { root, models, videoJobs };
  }

  async function listModels() {
    const cfg = readConfig(getConfig());
    const engine = effectiveAudioEngine(cfg);
    const store = storeOf(cfg);
    const busy = audioRuntime?.engine?.status?.().busy === true;
    const jobs = activeAudioJobs().length;
    const models = [];
    for (const m of AUDIO_MODELS) {
      const entry = catalogEntry(m.kind, m.id);
      const st = await store.status(m.kind, m.id);
      const usedByCurrent = m.required === true || m.engines.includes(engine);
      // Latest install attempt for this model (running or failed), so the page can show progress/errors.
      const task = [...installs.values()].reverse().find((t) => t.kind === m.kind && t.id === m.id) || null;
      models.push({
        kind: m.kind, id: m.id, label: m.label, purpose: m.purpose, engines: m.engines, required: m.required === true,
        sizeBytes: entry.size, installed: st.installed, installedBytes: st.installed ? await dirBytes(st.dir) : 0, missing: st.missing,
        usedByCurrent, removable: !m.required && !usedByCurrent && !busy && jobs === 0,
        busy, activeJobs: jobs,
        installTaskId: task ? task.taskId : null,
        install: task ? { taskId: task.taskId, state: task.state, phase: task.phase, file: task.file, fileIndex: task.fileIndex, fileCount: task.fileCount, bytes: task.bytes, totalBytes: task.totalBytes, error: task.error } : null,
      });
    }
    const visual = await listVisualModels(cfg);
    return { engine, dataRoot: audioDataRoot(cfg), modelsRoot: store.root, busy, activeJobs: jobs, models, visual, videoJobs: visual.videoJobs };
  }

  function startInstall(kind, id) {
    pruneInstalls();
    const m = findModel(kind, id);
    if (!m) throw new HttpError(400, kind === 'visual' ? `未知视觉模型：${id}` : `未知音频模型：${kind}/${id}`);
    const existing = [...installs.values()].find((t) => t.state === 'running' && t.kind === kind && t.id === id);
    if (existing) return { taskId: existing.taskId };
    const cfg = readConfig(getConfig());
    const taskId = `install-${Date.now().toString(36)}-${++installSeq}`;
    if (kind === 'visual') {
      const task = {
        taskId, kind, id, label: m.label, state: 'running', phase: 'download', file: m.file, fileIndex: 0, fileCount: 1,
        bytes: 0, totalBytes: Number(m.sizeBytes) || 0, error: null, startedAt: new Date().toISOString(), finishedAt: null,
      };
      installs.set(taskId, task);
      void (async () => {
        try {
          await downloadVisualModel({ config: cfg, model: m, fetch: fetchImpl, onProgress: (p) => {
            if (task.state !== 'running') return;
            task.phase = p.phase; task.file = p.file; task.fileIndex = p.fileIndex; task.fileCount = p.fileCount;
            task.bytes = p.bytes; task.totalBytes = p.totalBytes || task.totalBytes;
          } });
          task.state = 'done'; task.bytes = task.totalBytes; task.phase = 'done';
          log(`visual model installed: ${m.id}`);
        } catch (e) {
          task.state = 'failed'; task.error = String(e?.message ?? e).slice(0, 600);
          log(`visual model install failed: ${m.id}: ${task.error}`);
        } finally { task.finishedAt = new Date().toISOString(); pruneInstalls(); }
      })();
      return { taskId };
    }
    const store = storeOf(cfg);
    const entry = catalogEntry(kind, id);
    const task = { taskId, kind, id, label: m.label, state: 'running', phase: 'probe', file: null, fileIndex: 0, fileCount: entry.files.length, bytes: 0, totalBytes: entry.size, error: null, startedAt: new Date().toISOString(), finishedAt: null };
    installs.set(taskId, task);
    void (async () => {
      try {
        await store.ensure(kind, id, { onProgress: (p) => {
          if (task.state !== 'running') return;
          task.phase = p.phase; task.file = p.file; task.fileIndex = p.fileIndex; task.fileCount = p.fileCount;
          task.bytes = p.bytes; task.totalBytes = p.totalBytes || entry.size;
        } });
        task.state = 'done'; task.bytes = task.totalBytes; task.phase = 'done';
        log(`model installed: ${kind}/${id}`);
      } catch (e) {
        task.state = 'failed'; task.error = String(e?.message ?? e).slice(0, 600);
        log(`model install failed: ${kind}/${id}: ${task.error}`);
      } finally { task.finishedAt = new Date().toISOString(); pruneInstalls(); }
    })();
    return { taskId };
  }

  async function removeModel(kind, id) {
    const m = findModel(kind, id);
    if (!m) throw new HttpError(400, kind === 'visual' ? `未知视觉模型：${id}` : `未知音频模型：${kind}/${id}`);
    const cfg = readConfig(getConfig());
    if (kind === 'visual') {
      if ([...installs.values()].some((t) => t.state === 'running' && t.kind === 'visual' && t.id === id)) throw new HttpError(409, '该模型正在下载中，不能清理。');
      const jobs = activeVideoJobs().length;
      if (jobs > 0) throw new HttpError(409, `有 ${jobs} 个视频任务正在运行/排队，任务结束后再清理视觉模型。`);
      const st = await visualModelStatus(cfg, m);
      if (!st.exists) throw new HttpError(409, '该模型当前未安装，无需清理。');
      const dir = visualModelDir(cfg);
      const rel = relative(dir, st.path);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new HttpError(500, '视觉模型文件不在 avu 模型目录内，已拒绝清理。');
      await rm(st.path, { force: true });
      await rm(st.path + '.part', { force: true });
      log(`visual model removed: ${id} (${st.path})`);
      return { ok: true, removed: { kind: 'visual', id } };
    }
    if (m.required) throw new HttpError(409, `${m.label} 是两种引擎共用的必需模型，不能清理。`);
    const engine = effectiveAudioEngine(cfg);
    if (m.engines.includes(engine)) throw new HttpError(409, `当前默认引擎（${engine}）需要「${m.label}」；请先在设置中切换到另一个引擎，再回来清理。`);
    if ([...installs.values()].some((t) => t.state === 'running' && t.kind === kind && t.id === id)) throw new HttpError(409, '该模型正在下载中，不能清理。');
    if (audioRuntime?.engine?.status?.().busy === true) throw new HttpError(409, '当前有音频转写正在进行，任务结束后再清理模型。');
    const jobs = activeAudioJobs().length;
    if (jobs > 0) throw new HttpError(409, `有 ${jobs} 个任务正在等待或使用音频模型，任务结束后再清理。`);
    const store = storeOf(cfg);
    const st = await store.status(kind, id);
    if (!st.installed) throw new HttpError(409, '该模型当前未安装，无需清理。');
    const rel = relative(store.root, st.dir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new HttpError(500, '模型目录不在 avu 模型根目录内，已拒绝清理。');
    await rm(st.dir, { recursive: true, force: true });
    log(`model removed: ${kind}/${id} (${st.dir})`);
    return { ok: true, removed: { kind, id } };
  }

  /** S4.3 local audio parsing page: submit a local file for audio-track-only transcription (no model). */
  async function startParse(body) {
    const input = String(body?.input ?? '').trim().replace(/^"|"$/g, '');
    if (!input) throw new HttpError(400, '请填写本地音频或视频文件的路径');
    if (/^https?:\/\//i.test(input)) throw new HttpError(400, '音频解析页只接受本地文件路径（不支持链接）');
    if (typeof manager?.submit !== 'function') throw new HttpError(500, '任务管理器不可用');
    let job;
    try { job = await manager.submit(input, { audioOnly: true }); }
    catch (e) { throw new HttpError(400, String(e?.message ?? e).slice(0, 400)); }
    return { jobId: job.id, status: job.status, stage: job.stage };
  }

  /* ------------------------------------------------------------ P4 (0.18.0) parse log ledger API */
  const LOG_STATUS_LABEL = { queued: '排队中', running: '进行中', failed: '失败', coarse_ready: '已完成', deep_ready: '已完成', audio_ready: '已完成', interrupted: '已中断' };
  const logOutputRoot = () => resolve(String(readConfig(getConfig()).outputRoot || process.env.AVU_OUTPUT_ROOT || DEFAULTS.outputRoot));
  const logRoots = (item) => [...new Set([logOutputRoot(), history?.outputRoot, item?.outputRoot].filter(Boolean).map((x) => resolve(String(x))))];
  function requireHistory() { if (!history) throw new HttpError(503, '日志台账不可用'); return history; }
  function managerLogItems() {
    const root = logOutputRoot();
    return [...(manager?.jobs?.values?.() ?? [])].map((job) => buildHistoryItem(job, { timeline: job.timeline || null, outputRoot: root, fallbackUpdatedAt: new Date().toISOString() })).filter(Boolean);
  }
  function mergedLogs() {
    const h = requireHistory();
    return mergeLogItems(h.listItems(), managerLogItems(), { clearedAt: h.clearedAt });
  }
  async function inspectLogArtifact(item) {
    const id = item.jobId;
    const roots = logRoots(item);
    const dirs = [];
    if (item.artifactDir) {
      const a = resolve(String(item.artifactDir));
      if (!roots.some((r) => isDirectChild(r, a))) return { state: 'unavailable', available: false, dir: null };
      dirs.push(a);
      // Output-root migration: the same task folder name under the current root may hold the moved artifact.
      for (const r of roots) { const b = join(r, basename(a)); if (isDirectChild(r, b)) dirs.push(b); }
    }
    // A recorded artifactDir outside every allowed root is unsafe/unavailable, never "cleaned".
    if (item.artifactDir && dirs.length === 0) return { state: 'unavailable', available: false, dir: null };
    let sawDir = false;
    for (const dir of [...new Set(dirs)]) {
      const st = await lstat(dir).catch(() => null);
      if (!st) continue;
      sawDir = true;
      if (!st.isDirectory() || st.isSymbolicLink()) return { state: 'unavailable', available: false, dir: null };
      let real; try { real = await realpath(dir); } catch { return { state: 'unavailable', available: false, dir: null }; }
      if (!roots.some((r) => isDirectChild(r, real))) return { state: 'unavailable', available: false, dir: null };
      const jp = join(real, 'job.json');
      const jst = await lstat(jp).catch(() => null);
      if (!jst || !jst.isFile() || jst.isSymbolicLink()) return { state: 'unavailable', available: false, dir: null };
      let job; try { job = JSON.parse(await readFile(jp, 'utf8')); } catch { return { state: 'unavailable', available: false, dir: null }; }
      if (!job || job.id !== id) return { state: 'unavailable', available: false, dir: null };
      return { state: 'available', available: true, dir: real };
    }
    return { state: sawDir ? 'unavailable' : 'cleaned', available: false, dir: null };
  }
  async function logFileAvailable(dir) {
    if (!dir) return false;
    const st = await lstat(join(dir, 'run.log')).catch(() => null);
    return Boolean(st && st.isFile() && !st.isSymbolicLink());
  }
  function publicLogItem(item, check) {
    const { artifactDir: _a, outputRoot: _o, ...rest } = item;
    return { ...rest,
      reason: rest.reason ? sanitizeLogText(rest.reason) : null,
      artifactAvailable: check.available === true,
      artifactState: check.available ? 'available' : (check.state === 'cleaned' ? 'cleaned' : 'unavailable'),
      statusLabel: LOG_STATUS_LABEL[item.status] || item.status,
    };
  }
  async function listLogs(url) {
    const h = requireHistory();
    let limit; let page;
    try {
      limit = parseLogLimit(url.searchParams.get('limit'));
      page = paginateLogItems({ items: mergedLogs(), limit, cursor: url.searchParams.get('cursor'), status: url.searchParams.get('status') || 'all' });
    } catch (e) { if (e?.code === 'invalid_limit' || e?.code === 'invalid_cursor' || e?.code === 'invalid_status') throw new HttpError(400, e.code, e.code); throw e; }
    const items = [];
    for (const item of page.items) {
      const check = await inspectLogArtifact(item);
      items.push({ ...publicLogItem(item, check), logAvailable: await logFileAvailable(check.dir) });
    }
    return { items, nextCursor: page.nextCursor, activeCount: page.activeCount, total: page.total, generatedAt: new Date().toISOString(), ...(h.degraded ? { historyDegraded: true, ...(h.corruptFile ? { corruptFile: basename(h.corruptFile) } : {}) } : {}) };
  }
  async function logDetail(id) {
    requireHistory();
    const item = mergedLogs().find((x) => x.jobId === id);
    if (!item) throw new HttpError(404, '找不到该解析任务日志');
    const check = await inspectLogArtifact(item);
    const out = publicLogItem(item, check);
    out.artifactDir = (check.available || check.state === 'cleaned') ? (item.artifactDir || check.dir || null) : null;
    let recentLog = null;
    if (check.available) {
      const lp = join(check.dir, 'run.log');
      const lst = await lstat(lp).catch(() => null);
      if (lst && lst.isFile() && !lst.isSymbolicLink()) {
        const tail = await readLogTail(lp);
        if (tail.available) recentLog = { text: tail.text, lines: tail.lines, bytes: tail.bytes, totalBytes: tail.totalBytes, truncated: tail.truncated, ...(tail.truncatedBytes ? { truncatedBytes: true } : {}), ...(tail.truncatedLines ? { truncatedLines: true } : {}) };
      }
    }
    out.logAvailable = Boolean(recentLog);
    out.recentLog = recentLog;
    return out;
  }
  async function clearLogs(body) {
    const h = requireHistory();
    if (body?.confirm !== true) throw new HttpError(400, '需要二次确认（confirm=true）才能清空日志；不会删除任务产物', 'confirmation_required');
    const result = await h.clear({ keepActive: true });
    log(`logs cleared: ${result.cleared} record(s); active kept=${result.keptActive}; artifacts untouched`);
    return { ok: true, cleared: result.cleared, keptActive: result.keptActive, persisted: result.persisted, clearedAt: result.clearedAt, activeCount: mergedLogs().filter((i) => isActiveStatus(i.status)).length, note: '仅清空日志台账/历史记录；未删除任务产物、图片、音频、timeline 或进行中的任务。' };
  }
  async function detailWithDecode(raw) { let id; try { id = decodeURIComponent(raw); } catch { throw new HttpError(400, 'jobId 编码不合法'); } return logDetail(id); }

  function parseJobView(id) {
    let job;
    try { job = manager.get(id); } catch { throw new HttpError(404, '找不到该解析任务（可能插件已重载）'); }
    const tr = job.timeline?.transcript;
    return {
      jobId: job.id, status: job.status, stage: job.stage, mediaKind: job.mediaKind || null, artifactDir: job.dir || null,
      ...(job.failedStage ? { failedStage: job.failedStage } : {}),
      ...(job.reason ? { reason: job.reason } : {}),
      ...(tr ? { transcript: {
        status: tr.status, engine: tr.engine, model: tr.model, language: tr.language,
        sentenceCount: tr.sentenceCount, durationSec: tr.durationSec,
        text: tr.text, sentences: tr.sentences, transcriptFile: tr.transcriptFile,
        timings: tr.timings, ...(tr.error ? { error: tr.error } : {}), ...(tr.code ? { code: tr.code } : {}),
      } } : {}),
    };
  }

  async function dispatch(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.slice(API_PREFIX.length).split('/').filter(Boolean);
    const method = (req.method ?? 'GET').toUpperCase();
    if (parts[0] === 'config' && parts.length === 1 && method === 'GET') { sendJson(res, 200, await getConfigView()); return; }
    if (parts[0] === 'config' && parts.length === 1 && method === 'PUT') { sendJson(res, 200, await saveConfig(await readJsonBody(req))); return; }
    if (parts[0] === 'models' && parts.length === 1 && method === 'GET') { sendJson(res, 200, await listModels()); return; }
    if (parts[0] === 'models' && parts[1] === 'install' && parts.length === 2 && method === 'POST') {
      const body = await readJsonBody(req); sendJson(res, 202, startInstall(String(body.kind || ''), String(body.id || ''))); return;
    }
    if (parts[0] === 'models' && parts[1] === 'install' && parts[2] && method === 'GET') {
      const task = installs.get(parts[2]); if (!task) throw new HttpError(404, '找不到该下载任务（可能插件已重载）');
      sendJson(res, 200, task); return;
    }
    if (parts[0] === 'models' && parts[1] === 'remove' && parts.length === 2 && method === 'POST') {
      const body = await readJsonBody(req); sendJson(res, 200, await removeModel(String(body.kind || ''), String(body.id || ''))); return;
    }
    if (parts[0] === 'cloud' && parts.length === 1 && method === 'GET') { sendJson(res, 200, await listCloud()); return; }
    if (parts[0] === 'cloud' && parts[1] === 'credentials' && parts.length === 2 && method === 'PUT') { sendJson(res, 200, await saveCloudCredentials(await readJsonBody(req))); return; }
    if (parts[0] === 'cloud' && parts[1] === 'credentials' && parts[2] === 'clear' && method === 'POST') { sendJson(res, 200, await clearCloudCredentials(await readJsonBody(req))); return; }
    if (parts[0] === 'cloud' && parts[1] === 'test' && method === 'POST') { sendJson(res, 200, await runCloudTest(await readJsonBody(req))); return; }
    if (parts[0] === 'logs' && parts.length === 1 && method === 'GET') { sendJson(res, 200, await listLogs(url)); return; }
    if (parts[0] === 'logs' && parts.length === 1 && method === 'DELETE') { sendJson(res, 200, await clearLogs(await readJsonBody(req))); return; }
    if (parts[0] === 'logs' && parts[1] && parts.length === 2 && method === 'GET') { sendJson(res, 200, await detailWithDecode(parts[1])); return; }
    if (parts[0] === 'parse' && parts.length === 1 && method === 'POST') { sendJson(res, 202, await startParse(await readJsonBody(req))); return; }
    if (parts[0] === 'parse' && parts[1] && parts.length === 2 && method === 'GET') { sendJson(res, 200, parseJobView(parts[1])); return; }
    throw new HttpError(404, '未知接口');
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: API_PREFIX,
    handler: async (req, res) => {
      try { await dispatch(req, res); }
      catch (e) {
        const status = Number(e?.status) || 500;
        if (!res.headersSent) sendJson(res, status, { error: { ...(e?.code ? { code: String(e.code) } : {}), message: String(e?.message ?? e).slice(0, 600) } });
        else { try { res.end(); } catch { /* closed */ } }
      }
    },
  }), 'avu settings routes');
  // T3: lets the artifact cleanup controller skip a round while a model download is running.
  return { isDownloading: () => [...installs.values()].some((t) => t.state === 'running') };
}
