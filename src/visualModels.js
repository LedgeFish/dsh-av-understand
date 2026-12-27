// S4.4: visual model catalog and on-demand download.
// The LNN/TRNN weights are no longer bundled in src/storyboard/ (nor in the npm package).
// They are downloaded from a fixed, pinned upstream URL into <audioDataRoot>/models/visual/
// and verified by size + sha256 before they are moved into place.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import tls from 'node:tls';
import { audioDataRoot } from './audio.js';
import { ModelStore } from './stt/host/model-store.js';

export const VISUAL_MODEL_KIND = 'visual';
export const VISUAL_MODEL_REPO = 'SAOS-3624/dsh-video-storyboard';
/** Upstream commit pinned for this plugin version (the weights are fetched from exactly this tree). */
export const VISUAL_MODEL_COMMIT = '3d9e74df8d9d567b4dcfd2833238d6f8402ea05d';
export const VISUAL_MODEL_BASE_URL = `https://raw.githubusercontent.com/${VISUAL_MODEL_REPO}/${VISUAL_MODEL_COMMIT}/src/storyboard/`;

/** Downloadable visual weights. Order: LNN (default scene detector), TRNN (explicit sceneDetector). */
export const VISUAL_MODELS = Object.freeze([
  Object.freeze({
    kind: VISUAL_MODEL_KIND,
    id: 'lnn',
    file: 'lnn-model.json',
    label: 'LNN 场景/切点模型',
    purpose: '默认取帧算法 lnn 使用的场景/切点模型（LNN/CfC cut 头）。未下载时粗看自动回退 HSV 并提示；下载后恢复 lnn 切点。',
    sizeBytes: 210134,
    sha256: '0a87e1d60c5a35217d86d27e835a743463600afd0a4508d19d61bddc9eac5928',
    url: VISUAL_MODEL_BASE_URL + 'lnn-model.json',
  }),
  Object.freeze({
    kind: VISUAL_MODEL_KIND,
    id: 'trnn',
    file: 'trnn-model.json',
    label: 'TRNN 文字重识别模型',
    purpose: '显式选择 sceneDetector=trnn 时使用的文字重识别模型。未下载时会给出可操作错误（先下载，或改用 hsv / lnn）；下载后生效。',
    sizeBytes: 447731,
    sha256: '4fbdd908dc109eaf9d881088f038c610e4a7894e34eec8c37b37d93ed084866b',
    url: VISUAL_MODEL_BASE_URL + 'trnn-model.json',
  }),
]);

export function visualModelById(id) {
  const key = String(id ?? '').trim();
  return VISUAL_MODELS.find((m) => m.id === key) || null;
}

/** Where visual weights live: <audioDataRoot>/models/visual (audioDataRoot defaults to the plugin dir). */
export function visualModelDir(config = {}) {
  return join(audioDataRoot(config), 'models', 'visual');
}

export function visualModelPath(config, modelOrId) {
  const m = typeof modelOrId === 'object' && modelOrId ? modelOrId : visualModelById(modelOrId);
  if (!m || !m.file) throw new Error(`未知视觉模型：${modelOrId}`);
  return join(visualModelDir(config), m.file);
}

export function visualModelPaths(config = {}) {
  return { lnn: visualModelPath(config, 'lnn'), trnn: visualModelPath(config, 'trnn'), dir: visualModelDir(config) };
}

export function sha256Of(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

let systemCaApplied = false;
/**
 * Node's bundled CA store can lack the OS roots that GitHub raw needs ("unable to verify the
 * first certificate"). Merge the system roots into the default store once, before downloading.
 * On Node builds without tls.getCACertificates this is a no-op and the normal fetch error is shown.
 */
export function useSystemCAs() {
  if (systemCaApplied) return;
  systemCaApplied = true;
  try {
    if (typeof tls.getCACertificates === 'function' && typeof tls.setDefaultCACertificates === 'function') {
      const system = tls.getCACertificates('system');
      if (Array.isArray(system) && system.length) {
        const merged = [...new Set([...tls.getCACertificates('default'), ...system])];
        tls.setDefaultCACertificates(merged);
      }
    }
  } catch { /* older Node: keep the default trust store */ }
}

/**
 * Inspect one visual model on disk. Installed = file exists, size matches and sha256 matches.
 * A wrong-size or wrong-hash file is reported as corrupt (not installed) so the UI can offer
 * download / retry / cleanup instead of pretending the model is usable.
 * @returns {Promise<{installed:boolean, exists:boolean, corrupt:boolean, size:number, installedBytes:number, dir:string, path:string, missing:string[], expectedSize:number, expectedSha256:string, actualSha256:string|null}>}
 */
export async function visualModelStatus(config, modelOrId) {
  const m = typeof modelOrId === 'object' && modelOrId ? modelOrId : visualModelById(modelOrId);
  if (!m || !m.file) throw new Error(`未知视觉模型：${modelOrId}`);
  const dir = visualModelDir(config);
  const path = join(dir, m.file);
  let size = 0; let exists = false;
  try { const s = await stat(path); if (s.isFile()) { exists = true; size = s.size; } } catch { /* not installed */ }
  let actualSha256 = null;
  let installed = false;
  if (exists && size === m.sizeBytes) {
    try { actualSha256 = sha256Of(await readFile(path)); installed = actualSha256 === m.sha256; } catch { installed = false; }
  }
  return {
    installed, exists, corrupt: exists && !installed, size, installedBytes: exists ? size : 0,
    dir, path, missing: installed ? [] : [m.file],
    expectedSize: m.sizeBytes, expectedSha256: m.sha256, actualSha256,
  };
}

/**
 * Download one visual model into <audioDataRoot>/models/visual/<file>.
 * Uses the audio ModelStore's single-file downloader: HTTPS only, streamed progress, .part temp
 * file, size + sha256 verification, and only then an atomic rename. A failed download never
 * replaces or removes an existing model file.
 * @param {{config?:object, model?:object|string, onProgress?:(p:object)=>void, signal?:AbortSignal, fetch?:typeof fetch}} options
 */
export async function downloadVisualModel({ config = {}, model, onProgress, signal, fetch: fetchImpl } = {}) {
  const m = typeof model === 'object' && model ? model : visualModelById(model);
  if (!m || !m.file || !m.url) throw new Error(`未知视觉模型：${model}`);
  if (!String(m.url).startsWith('https://')) throw new Error(`视觉模型下载地址必须是 https：${m.url}`);
  useSystemCAs();
  const dir = visualModelDir(config);
  await mkdir(dir, { recursive: true });
  const target = join(dir, m.file);
  const store = new ModelStore(audioDataRoot(config), { ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  await store.download(m.url, target, m.sizeBytes, m.sha256, (bytes) => {
    try { onProgress?.({ phase: 'download', file: m.file, fileIndex: 0, fileCount: 1, bytes, totalBytes: m.sizeBytes }); } catch { /* progress is optional */ }
  }, signal);
  const after = await visualModelStatus(config, m);
  if (!after.installed) {
    throw new Error(`视觉模型下载后校验失败：${m.file}（期望 sha256 ${m.sha256}，实际 ${after.actualSha256 ?? '未知'}）`);
  }
  return { path: target, bytes: after.size };
}
