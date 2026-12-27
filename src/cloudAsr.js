/**
 * Cloud ASR adapters for avu (T2 / 0.14.0).
 * Adapted from dsh-voice-to-text 0.2.2 (MIT, Copyright (c) iTraceur) host/providers/cloud.js and
 * host/uploaders.js. Speaker diarization, user-owned object storage and upload queues are removed.
 * Direct audio delivery per provider:
 *   openai      multipart /audio/transcriptions
 *   dashscope   Aliyun temporary OSS upload policy (provider-built-in; no user bucket) + async task
 *   volcengine  bigmodel flash (auc_turbo) synchronous endpoint with base64 audio
 *   tencent     CreateRecTask SourceType=1 (base64 audio, <5MB per request) + polling
 *   xfyun       /v2/upload fileStream (binary body) + /v2/getResult polling
 * avu sends only the decoded 16 kHz mono WAV slices for the current task, only when the user has
 * explicitly enabled cloud ASR and selected this provider.
 */
import { createHmac, createHash, randomUUID, randomBytes } from 'node:crypto';
import { SECRET_SCOPES } from './stt/shared/constants.js';

export const CLOUD_PLUGIN_ID = 'dsh-av-understand';
export const CLOUD_PROVIDER_IDS = Object.freeze(['dashscope', 'tencent', 'xfyun', 'volcengine', 'openai']);
export const CLOUD_CONFIG_DEFAULTS = Object.freeze({
  cloudAsrEnabled: false,
  cloudEngine: '',
  cloudOpenaiBaseUrl: 'https://api.openai.com/v1',
  cloudOpenaiModel: 'gpt-4o-transcribe',
  cloudDashscopeBaseUrl: 'https://dashscope.aliyuncs.com',
  cloudDashscopeModel: 'paraformer-v2',
  cloudVolcengineBaseUrl: 'https://openspeech.bytedance.com',
  cloudTencentBaseUrl: 'https://asr.tencentcloudapi.com',
  cloudTencentEngineType: '16k_zh',
  cloudXfyunBaseUrl: 'https://office-api-ist-dx.iflyaisol.com',
  cloudXfyunLanguage: 'autodialect',
  cloudPollSeconds: 5,
});
export const CLOUD_CONFIG_KEYS = Object.freeze(Object.keys(CLOUD_CONFIG_DEFAULTS));

export const CLOUD_PROVIDER_INFO = Object.freeze({
  dashscope: Object.freeze({
    label: '阿里云百炼（DashScope）',
    purpose: 'Paraformer v2 录音文件识别（异步）；自动用阿里云临时 OSS 上传该段音频，不需要自备对象存储。',
    baseUrlKey: 'cloudDashscopeBaseUrl', configKeys: ['cloudDashscopeBaseUrl', 'cloudDashscopeModel'],
    fields: SECRET_SCOPES.dashscope.fields,
  }),
  tencent: Object.freeze({
    label: '腾讯云 ASR',
    purpose: '录音文件识别（CreateRecTask，SourceType=1 直接上传 base64 音频，每段小于 5MB）+ 轮询。',
    baseUrlKey: 'cloudTencentBaseUrl', configKeys: ['cloudTencentBaseUrl', 'cloudTencentEngineType'],
    fields: SECRET_SCOPES.tencent.fields,
  }),
  xfyun: Object.freeze({
    label: '讯飞语音',
    purpose: '录音文件转写大模型 /v2：fileStream 直接上传音频文件流，再轮询 /v2/getResult。',
    baseUrlKey: 'cloudXfyunBaseUrl', configKeys: ['cloudXfyunBaseUrl', 'cloudXfyunLanguage'],
    fields: SECRET_SCOPES.xfyun.fields,
  }),
  volcengine: Object.freeze({
    label: '火山引擎',
    purpose: '豆包大模型录音文件识别极速版（auc_turbo，同步接口）：base64 音频直接提交，返回句级时间戳。',
    baseUrlKey: 'cloudVolcengineBaseUrl', configKeys: ['cloudVolcengineBaseUrl'],
    fields: SECRET_SCOPES.volcengine.fields,
  }),
  openai: Object.freeze({
    label: 'OpenAI 兼容接口',
    purpose: 'POST /audio/transcriptions（multipart 文件）；可自定义 https Base URL 与模型。',
    baseUrlKey: 'cloudOpenaiBaseUrl', configKeys: ['cloudOpenaiBaseUrl', 'cloudOpenaiModel'],
    fields: SECRET_SCOPES.openai.fields,
  }),
});

export function stripTrailingSlash(s) { let v = String(s || ''); while (v.endsWith('/')) v = v.slice(0, -1); return v; }
export function assertHttpsBaseUrl(url, provider) {
  if (!String(url || '').startsWith('https://')) throw new Error(provider + ' 的 Base URL 必须是 https:// 地址');
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    const onAbort = () => { clearTimeout(t); reject(signal?.reason || new Error('已取消')); };
    if (signal) { if (signal.aborted) { clearTimeout(t); reject(signal.reason || new Error('已取消')); return; } signal.addEventListener('abort', onAbort, { once: true }); }
  });
}
function redact(text, values = []) {
  let s = String(text ?? '');
  for (const v of values) { if (typeof v === 'string' && v.length >= 4) s = s.split(v).join('***'); }
  return s;
}
function safeMessage(e, label, values) {
  const m = redact(String(e && e.message ? e.message : e), values);
  return m.startsWith(label) ? m : label + '：' + m;
}
async function errorText(res, what, values) {
  let body = ''; try { body = await res.text(); } catch { /* ignore */ }
  return what + '：HTTP ' + res.status + (body ? '：' + redact(body.slice(0, 300), values) : '');
}

/* ------------------------------------------------------------------ credentials (DSH credential seam) */
export function createCloudSecrets(credentials, pluginId = CLOUD_PLUGIN_ID) {
  const key = (id) => pluginId + '/' + id;
  const payloadOf = (rec) => (rec && rec.kind === 'grant' && rec.payload && typeof rec.payload === 'object' ? rec.payload : {});
  const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
  return {
    available: Boolean(credentials),
    async get(id, field) {
      if (!credentials) return undefined;
      const value = payloadOf(await credentials.readRecord(key(id)))[field];
      return clean(value) || undefined;
    },
    async fields(id) {
      if (!credentials) return [];
      const payload = payloadOf(await credentials.readRecord(key(id)));
      return Object.keys(payload).filter((f) => clean(payload[f]) !== '');
    },
    async update(id, patch) {
      if (!credentials) throw new Error('凭据服务不可用（DSH credentials 未注入）');
      const next = { ...payloadOf(await credentials.readRecord(key(id))) };
      for (const [field, value] of Object.entries(patch || {})) {
        if (value === undefined) continue;
        if (clean(value) === '') delete next[field]; else next[field] = clean(value);
      }
      if (Object.keys(next).length === 0) { await credentials.deleteRecord(key(id)); return; }
      await credentials.modifyRecord(key(id), async () => ({ kind: 'grant', payload: next }));
    },
    async clear(id) { if (credentials) await credentials.deleteRecord(key(id)); },
  };
}

export async function cloudCredentialStatus(secrets, provider) {
  const info = CLOUD_PROVIDER_INFO[provider];
  if (!info) throw new Error('未知云端引擎：' + provider);
  const present = secrets ? await secrets.fields(provider).catch(() => []) : [];
  const fields = info.fields.map((f) => ({ name: f.name, label: f.label, secret: f.secret === true, configured: present.includes(f.name) }));
  const missing = fields.filter((f) => !f.configured).map((f) => f.label);
  return { fields, missing, configured: missing.length === 0 };
}

export async function assertCloudReady(provider, secrets) {
  const info = CLOUD_PROVIDER_INFO[provider];
  if (!info) throw new Error('未知云端引擎：' + provider);
  if (!secrets) throw new Error('凭据服务不可用（DSH credentials 未注入）');
  const st = await cloudCredentialStatus(secrets, provider);
  if (st.missing.length > 0) {
    const e = new Error('云端 ASR「' + info.label + '」未配置凭据：缺少 ' + st.missing.join('、') + '。请在 模型管理 → 云端引擎 填写并保存凭据后重试，或切回本地引擎。');
    e.code = 'cloud/credentials-missing';
    throw e;
  }
}

/** Decide local vs cloud solely from the explicit config. Default is always local. */
export function resolveTranscriptionEngine(config = {}) {
  if (config.cloudAsrEnabled === true) {
    const provider = String(config.cloudEngine || '');
    if (!CLOUD_PROVIDER_IDS.includes(provider)) {
      const e = new Error('已启用云端 ASR，但未选择有效的云端引擎。请到 模型管理 → 云端引擎 选择并启用，或关闭云端开关。');
      e.code = 'cloud/not-configured';
      throw e;
    }
    return { kind: 'cloud', provider };
  }
  const engine = config.audioEngine === 'paraformer' ? 'paraformer' : 'sensevoice';
  return { kind: 'local', engine };
}

async function requireSecret(secrets, provider, field, label, values) {
  const v = await secrets.get(provider, field);
  if (!v) throw new Error('缺少 ' + label + ' 凭据');
  values.push(v);
  return v;
}

/* ------------------------------------------------------------------ OpenAI-compatible (multipart) */
async function openaiAdapter({ wav, durationSec, config, secrets, fetchImpl, signal }) {
  const values = [];
  const apiKey = await requireSecret(secrets, 'openai', 'apiKey', 'API Key', values);
  const baseUrl = stripTrailingSlash(config.cloudOpenaiBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudOpenaiBaseUrl);
  assertHttpsBaseUrl(baseUrl, 'OpenAI 兼容接口');
  const model = String(config.cloudOpenaiModel || CLOUD_CONFIG_DEFAULTS.cloudOpenaiModel).trim() || 'gpt-4o-transcribe';
  const responseFormat = model.startsWith('gpt-4o') ? 'json' : 'verbose_json';
  const form = new FormData();
  form.set('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
  form.set('model', model);
  form.set('response_format', responseFormat);
  let res;
  try { res = await fetchImpl(baseUrl + '/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: form, signal }); }
  catch (e) { throw new Error(safeMessage(e, 'OpenAI 兼容接口网络错误', values)); }
  if (!res.ok) throw new Error(await errorText(res, 'OpenAI 兼容接口转写失败', values));
  const data = await res.json().catch(() => ({}));
  const segments = [];
  if (Array.isArray(data.segments) && data.segments.length) {
    for (const s of data.segments) segments.push({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text || '').trim() });
  } else if (data.text) segments.push({ start: 0, end: durationSec, text: String(data.text).trim() });
  return { segments: segments.filter((s) => s.text).map((s) => ({ ...s, end: s.end > 0 ? s.end : durationSec })), model, language: '' };
}

/* ------------------------------------------------------------------ DashScope (temporary OSS + async task) */
export function dashscopeBase(url) { return stripTrailingSlash(url).replace(/\/api\/v1$/, ''); }
async function dashscopeAdapter({ wav, durationSec, config, secrets, fetchImpl, signal, index }) {
  const values = [];
  const apiKey = await requireSecret(secrets, 'dashscope', 'apiKey', 'API Key', values);
  const baseUrl = dashscopeBase(config.cloudDashscopeBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudDashscopeBaseUrl);
  assertHttpsBaseUrl(baseUrl, '阿里云百炼');
  const model = String(config.cloudDashscopeModel || CLOUD_CONFIG_DEFAULTS.cloudDashscopeModel).trim() || 'paraformer-v2';
  // 1) provider-built-in temporary OSS upload (no user object storage)
  let policyRes;
  try { policyRes = await fetchImpl(baseUrl + '/api/v1/uploads?action=getPolicy&model=' + encodeURIComponent(model), { headers: { Authorization: 'Bearer ' + apiKey }, signal }); }
  catch (e) { throw new Error(safeMessage(e, '百炼上传策略请求失败', values)); }
  const policyJson = await policyRes.json().catch(() => ({}));
  if (!policyRes.ok || !policyJson.data || !policyJson.data.policy) throw new Error('百炼上传策略请求失败：HTTP ' + policyRes.status + ' ' + redact(JSON.stringify(policyJson).slice(0, 200), values));
  const p = policyJson.data;
  const uploadHost = String(p.upload_host || '');
  if (!uploadHost.startsWith('https://')) throw new Error('百炼上传地址不是 https');
  const fileName = 'avu-' + Date.now() + '-' + index + '.wav';
  const key = String(p.upload_dir || '') + '/' + fileName;
  const form = new FormData();
  form.set('OSSAccessKeyId', p.oss_access_key_id || '');
  form.set('Signature', p.signature || '');
  form.set('policy', p.policy || '');
  form.set('key', key);
  form.set('x-oss-object-acl', 'private');
  form.set('x-oss-forbid-overwrite', 'true');
  form.set('file', new Blob([wav], { type: 'audio/wav' }), fileName);
  let up;
  try { up = await fetchImpl(uploadHost, { method: 'POST', body: form, signal }); }
  catch (e) { throw new Error(safeMessage(e, '百炼临时 OSS 上传失败', values)); }
  if (!up.ok) throw new Error(await errorText(up, '百炼临时 OSS 上传失败', values));
  await up.body?.cancel().catch(() => {});
  const fileUrl = 'oss://' + key;
  // 2) submit async task
  const params = { channel_id: [0] };
  let submit;
  try {
    submit = await fetchImpl(baseUrl + '/api/v1/services/audio/asr/transcription', {
      method: 'POST', signal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
      body: JSON.stringify({ model, input: { file_urls: [fileUrl] }, parameters: params }),
    });
  } catch (e) { throw new Error(safeMessage(e, '百炼提交失败', values)); }
  const body = await submit.json().catch(() => ({}));
  if (!submit.ok || !body.output || !body.output.task_id) throw new Error('百炼提交失败：HTTP ' + submit.status + ' ' + redact(String(body.message || ''), values));
  const taskId = body.output.task_id;
  // 3) poll
  const pollSeconds = Math.max(0.01, Number(config.cloudPollSeconds) || 5);
  const deadline = Date.now() + 15 * 60 * 1000;
  let transcriptionUrl = null;
  for (;;) {
    signal?.throwIfAborted?.();
    let poll;
    try { poll = await fetchImpl(baseUrl + '/api/v1/tasks/' + encodeURIComponent(taskId), { headers: { Authorization: 'Bearer ' + apiKey }, signal }); }
    catch (e) { throw new Error(safeMessage(e, '百炼任务查询失败', values)); }
    const task = await poll.json().catch(() => ({}));
    const status = task && task.output ? task.output.task_status : undefined;
    if (status === 'SUCCEEDED') { transcriptionUrl = task.output.results && task.output.results[0] ? task.output.results[0].transcription_url : null; break; }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') throw new Error('百炼任务失败（' + status + '）：' + redact(String(task.output && task.output.message || ''), values));
    if (!poll.ok) throw new Error(await errorText(poll, '百炼任务查询失败', values));
    if (Date.now() > deadline) throw new Error('百炼转写超时（15 分钟）');
    await sleep(pollSeconds * 1000, signal);
  }
  if (!transcriptionUrl) throw new Error('百炼未返回 transcription_url');
  let tr;
  try { tr = await fetchImpl(transcriptionUrl, { signal }); } catch (e) { throw new Error(safeMessage(e, '百炼结果下载失败', values)); }
  if (!tr.ok) throw new Error(await errorText(tr, '百炼结果下载失败', values));
  const raw = await tr.json().catch(() => ({}));
  const segments = [];
  for (const t of raw.transcripts || []) {
    if (Array.isArray(t.sentences) && t.sentences.length) {
      for (const s of t.sentences) { const text = String(s.text || '').trim(); if (text) segments.push({ start: (Number(s.begin_time) || 0) / 1000, end: (Number(s.end_time) || 0) / 1000, text }); }
    } else if (t.text) segments.push({ start: 0, end: durationSec, text: String(t.text).trim() });
  }
  return { segments, model, language: '' };
}

/* ------------------------------------------------------------------ Volcengine bigmodel flash (sync, base64) */
async function volcengineAdapter({ wav, durationSec, config, secrets, fetchImpl, signal }) {
  const values = [];
  const apiKey = await requireSecret(secrets, 'volcengine', 'apiKey', 'API Key', values);
  const baseUrl = stripTrailingSlash(config.cloudVolcengineBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudVolcengineBaseUrl);
  assertHttpsBaseUrl(baseUrl, '火山引擎');
  const model = 'bigmodel';
  let res;
  try {
    res = await fetchImpl(baseUrl + '/api/v3/auc/bigmodel/recognize/flash', {
      method: 'POST', signal,
      headers: { 'X-Api-Key': apiKey, 'X-Api-Resource-Id': 'volc.bigasr.auc_turbo', 'X-Api-Request-Id': randomUUID(), 'X-Api-Sequence': '-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: { uid: 'dsh-av-understand' }, audio: { data: wav.toString('base64') }, request: { model_name: model, enable_itn: true, enable_punc: true, show_utterances: true } }),
    });
  } catch (e) { throw new Error(safeMessage(e, '火山引擎网络错误', values)); }
  const status = res.headers.get('x-api-status-code');
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (status && status !== '20000000')) throw new Error('火山引擎识别失败（HTTP ' + res.status + (status ? ' / ' + status : '') + '）：' + redact(String((data && data.message) || res.headers.get('x-api-message') || ''), values));
  const result = data && data.result ? data.result : data;
  const segments = [];
  for (const u of Array.isArray(result.utterances) ? result.utterances : []) { const text = String(u.text || '').trim(); if (text) segments.push({ start: (Number(u.start_time) || 0) / 1000, end: (Number(u.end_time) || 0) / 1000, text }); }
  if (!segments.length && result.text) segments.push({ start: 0, end: durationSec, text: String(result.text).trim() });
  return { segments, model, language: '' };
}

/* ------------------------------------------------------------------ Tencent Cloud ASR (TC3, SourceType=1) */
const TENCENT_HOST = 'asr.tencentcloudapi.com';
const TENCENT_VERSION = '2019-06-14';
const TENCENT_CONTENT_TYPE = 'application/json; charset=utf-8';
const TENCENT_SIGNED_HEADERS = 'content-type;host;x-tc-action;x-tc-timestamp;x-tc-version';
export function tc3Sign({ secretId, secretKey, timestamp, payload, action, service = 'asr', host = TENCENT_HOST }) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const canonical = ['POST', '/', '', 'content-type:' + TENCENT_CONTENT_TYPE + '\nhost:' + host + '\nx-tc-action:' + action.toLowerCase() + '\nx-tc-timestamp:' + timestamp + '\nx-tc-version:' + TENCENT_VERSION + '\n', TENCENT_SIGNED_HEADERS, createHash('sha256').update(payload).digest('hex')].join('\n');
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), date + '/' + service + '/tc3_request', createHash('sha256').update(canonical).digest('hex')].join('\n');
  let key = createHmac('sha256', 'TC3' + secretKey).update(date).digest();
  key = createHmac('sha256', key).update(service).digest();
  key = createHmac('sha256', key).update('tc3_request').digest();
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return 'TC3-HMAC-SHA256 Credential=' + secretId + '/' + date + '/' + service + '/tc3_request, SignedHeaders=' + TENCENT_SIGNED_HEADERS + ', Signature=' + signature;
}
async function tencentAdapter({ wav, durationSec, config, secrets, fetchImpl, signal }) {
  const values = [];
  const secretId = await requireSecret(secrets, 'tencent', 'secretId', 'Secret ID', values);
  const secretKey = await requireSecret(secrets, 'tencent', 'secretKey', 'Secret Key', values);
  const baseUrl = stripTrailingSlash(config.cloudTencentBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudTencentBaseUrl);
  assertHttpsBaseUrl(baseUrl, '腾讯云 ASR');
  const host = new URL(baseUrl + '/').host;
  const region = 'ap-shanghai';
  const call = async (action, body) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify(body);
    let res;
    try {
      res = await fetchImpl(baseUrl + '/', { method: 'POST', signal, body: payload, headers: { 'Content-Type': TENCENT_CONTENT_TYPE, 'X-TC-Action': action, 'X-TC-Version': TENCENT_VERSION, 'X-TC-Timestamp': String(timestamp), 'X-TC-Region': region, Authorization: tc3Sign({ secretId, secretKey, timestamp, payload, action, host }) } });
    } catch (e) { throw new Error(safeMessage(e, '腾讯云 ' + action + ' 网络错误', values)); }
    const data = await res.json().catch(() => ({}));
    const resp = data && data.Response ? data.Response : {};
    if (resp.Error) {
      if (resp.Error.Code === 'FailedOperation.UserHasNoAmount') throw new Error('腾讯云资源包已用尽，请改用其他引擎或充值');
      throw new Error('腾讯云 ' + action + ' 失败：' + redact(String(resp.Error.Code || '') + ' ' + String(resp.Error.Message || ''), values));
    }
    if (!res.ok) throw new Error(await errorText(res, '腾讯云 ' + action + ' 失败', values));
    return resp;
  };
  const engineType = String(config.cloudTencentEngineType || CLOUD_CONFIG_DEFAULTS.cloudTencentEngineType).trim() || '16k_zh';
  const submitted = await call('CreateRecTask', { EngineModelType: engineType, ChannelNum: 1, ResTextFormat: 3, SourceType: 1, Data: wav.toString('base64'), DataLen: wav.length, SpeakerDiarization: 0 });
  const taskId = submitted.Data && submitted.Data.TaskId;
  if (!taskId) throw new Error('腾讯云 CreateRecTask 未返回 TaskId');
  const pollSeconds = Math.max(0.01, Number(config.cloudPollSeconds) || 5);
  const deadline = Date.now() + 15 * 60 * 1000;
  for (;;) {
    signal?.throwIfAborted?.();
    const data = (await call('DescribeTaskStatus', { TaskId: taskId })).Data || {};
    if (data.Status === 2) {
      const segments = [];
      for (const s of Array.isArray(data.ResultDetail) ? data.ResultDetail : []) { const text = String(s.FinalSentence || '').trim(); if (text) segments.push({ start: (Number(s.StartMs) || 0) / 1000, end: (Number(s.EndMs) || 0) / 1000, text }); }
      if (!segments.length && data.Result) segments.push({ start: 0, end: durationSec, text: String(data.Result).trim() });
      return { segments, model: engineType, language: '' };
    }
    if (data.Status === 3) throw new Error('腾讯云转写任务失败：' + redact(String(data.Msg || '未知错误'), values));
    if (Date.now() > deadline) throw new Error('腾讯云转写超时（15 分钟）');
    await sleep(pollSeconds * 1000, signal);
  }
}

/* ------------------------------------------------------------------ Xfyun LLM recording ASR (fileStream + polling) */
function pad2(n) { return String(n).padStart(2, '0'); }
function xfyunDateTime() {
  const d = new Date(); const off = -d.getTimezoneOffset(); const sign = off >= 0 ? '+' : '-'; const oh = Math.trunc(Math.abs(off) / 60); const om = Math.abs(off) % 60;
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + sign + pad2(oh) + pad2(om);
}
export function xfyunSignature(params, secret) {
  const base = Object.keys(params).filter((k) => k !== 'signature' && params[k] !== '' && params[k] != null).sort().map((k) => k + '=' + encodeURIComponent(String(params[k]))).join('&');
  return createHmac('sha1', secret).update(base, 'utf8').digest('base64');
}
const XF_RANDOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function xfyunRandom() { return Array.from(randomBytes(16), (b) => XF_RANDOM_ALPHABET[b % 62]).join(''); }
async function xfyunAdapter({ wav, durationSec, config, secrets, fetchImpl, signal }) {
  const values = [];
  const appId = await requireSecret(secrets, 'xfyun', 'appId', 'APPID', values);
  const accessKeyId = await requireSecret(secrets, 'xfyun', 'accessKeyId', 'Access Key ID', values);
  const accessKeySecret = await requireSecret(secrets, 'xfyun', 'accessKeySecret', 'Access Key Secret', values);
  const baseUrl = stripTrailingSlash(config.cloudXfyunBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudXfyunBaseUrl);
  assertHttpsBaseUrl(baseUrl, '讯飞语音');
  const language = String(config.cloudXfyunLanguage || CLOUD_CONFIG_DEFAULTS.cloudXfyunLanguage).trim() || 'autodialect';
  const rand = xfyunRandom();
  const call = async (path, params, body, contentType) => {
    const qs = Object.keys(params).sort().map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
    let res;
    try { res = await fetchImpl(baseUrl + path + '?' + qs, { method: 'POST', headers: { 'Content-Type': contentType, signature: xfyunSignature(params, accessKeySecret) }, body, signal }); }
    catch (e) { throw new Error(safeMessage(e, '讯飞网络错误', values)); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(await errorText(res, '讯飞请求失败', values));
    if (String(data.code) !== '000000') throw new Error('讯飞' + (path === '/v2/upload' ? '上传' : '查询') + '失败（' + String(data.code ?? '') + '）：' + redact(String(data.descInfo || ''), values));
    return data;
  };
  const uploadParams = {
    appId, accessKeyId, dateTime: xfyunDateTime(), signatureRandom: rand,
    fileSize: String(wav.length), fileName: 'avu-audio.wav', durationCheckDisable: 'true',
    language, standardWav: '1',
  };
  const uploaded = await call('/v2/upload', uploadParams, wav, 'application/octet-stream');
  const orderId = uploaded.content && uploaded.content.orderId;
  if (!orderId) throw new Error('讯飞上传未返回 orderId');
  const pollSeconds = Math.max(0.01, Number(config.cloudPollSeconds) || 5);
  const deadline = Date.now() + 15 * 60 * 1000;
  for (;;) {
    signal?.throwIfAborted?.();
    const data = await call('/v2/getResult', { accessKeyId, dateTime: xfyunDateTime(), signatureRandom: rand, orderId, resultType: 'transfer' }, '{}', 'application/json');
    const order = data.content && data.content.orderInfo ? data.content.orderInfo : {};
    const st = Number(order.status);
    if (st === -1) throw new Error('讯飞转写任务失败（failType ' + String(order.failType ?? '?') + '）：' + redact(String(data.descInfo || ''), values));
    if (st !== 4) {
      if (Date.now() > deadline) throw new Error('讯飞转写超时（15 分钟）');
      await sleep(pollSeconds * 1000, signal);
      continue;
    }
    let lattice = [];
    try { lattice = JSON.parse(String(data.content && data.content.orderResult ? data.content.orderResult : '')).lattice || []; } catch { lattice = []; }
    const segments = [];
    for (const x of lattice) {
      let stt = x.json_1best;
      try { stt = typeof stt === 'string' ? JSON.parse(stt) : stt; } catch { stt = null; }
      const stObj = stt && stt.st ? stt.st : null;
      if (!stObj) continue;
      const text = (stObj.rt || []).flatMap((rt) => rt.ws || []).flatMap((w) => w.cw || []).filter((c) => c.wp !== 'g').map((c) => String(c.w || '')).join('').trim();
      if (text) segments.push({ start: (Number(stObj.bg) || 0) / 1000, end: (Number(stObj.ed) || 0) / 1000, text });
    }
    if (!segments.length) throw new Error('讯飞任务完成但没有可解析的文字（orderResult 结构可能变化）');
    return { segments, model: 'lfasr-llm', language: '' };
  }
}

const ADAPTERS = Object.freeze({ openai: openaiAdapter, dashscope: dashscopeAdapter, volcengine: volcengineAdapter, tencent: tencentAdapter, xfyun: xfyunAdapter });

/**
 * Transcribe decoded 16 kHz WAV chunks with the selected cloud provider.
 * Each chunk is an in-memory WAV buffer; provider-relative sentence timestamps are offset by chunk.start.
 * @returns {Promise<{provider:string, model:string, language:string, segments:{start:number,end:number,text:string}[]}>}
 */
export async function transcribeCloud({ provider, config = {}, secrets, chunks = [], wavPath, fetchImpl = fetch, signal, onLog, onProgress } = {}) {
  const info = CLOUD_PROVIDER_INFO[provider];
  if (!info) throw new Error('未知云端引擎：' + provider);
  await assertCloudReady(provider, secrets);
  const adapter = ADAPTERS[provider];
  const all = []; let model = ''; let language = '';
  const total = chunks.length;
  for (let i = 0; i < total; i += 1) {
    signal?.throwIfAborted?.();
    const chunk = chunks[i];
    const wav = await readWavSliceLazy(wavPath, chunk.start, chunk.end);
    const durationSec = Math.max(0, chunk.end - chunk.start);
    const part = await adapter({ wav, durationSec, config, secrets, fetchImpl, signal, index: i });
    model = part.model || model; language = part.language || language;
    for (const s of part.segments || []) {
      const relStart = Math.max(0, Number(s.start) || 0);
      const relEnd = Math.min(durationSec, Math.max(Number(s.end) || 0, relStart));
      const text = String(s.text || '').trim();
      if (text && relEnd > relStart) all.push({ start: chunk.start + relStart, end: chunk.start + relEnd, text });
    }
    try { onLog?.(`cloud ${provider}: chunk ${i + 1}/${total} -> ${(part.segments || []).length} sentence(s)` + (model ? ` [${model}]` : '')); } catch { /* optional */ }
    try { onProgress?.((i + 1) / total, { chunk: i + 1, total }); } catch { /* optional */ }
  }
  if (!all.length) throw new Error('云端转写完成但未返回任何文本（' + info.label + '）');
  all.sort((a, b) => a.start - b.start || a.end - b.end);
  return { provider, model, language, segments: all };
}

/** Connection test (same policy as the original plugin): authenticated cheap call where one exists. */
export async function testCloudProvider({ provider, config = {}, secrets, fetchImpl = fetch } = {}) {
  const info = CLOUD_PROVIDER_INFO[provider];
  if (!info) throw new Error('未知云端引擎：' + provider);
  await assertCloudReady(provider, secrets);
  const values = [];
  if (provider === 'openai') {
    const apiKey = await requireSecret(secrets, 'openai', 'apiKey', 'API Key', values);
    const baseUrl = stripTrailingSlash(config.cloudOpenaiBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudOpenaiBaseUrl);
    assertHttpsBaseUrl(baseUrl, 'OpenAI 兼容接口');
    let res;
    try { res = await fetchImpl(baseUrl + '/models', { headers: { Authorization: 'Bearer ' + apiKey } }); }
    catch (e) { throw new Error(safeMessage(e, 'OpenAI 兼容接口网络错误', values)); }
    if (!res.ok) throw new Error(await errorText(res, 'OpenAI 兼容接口连接测试失败', values));
    await res.body?.cancel().catch(() => {});
    return { ok: true, detail: 'HTTP ' + res.status };
  }
  if (provider === 'dashscope') {
    const apiKey = await requireSecret(secrets, 'dashscope', 'apiKey', 'API Key', values);
    const baseUrl = dashscopeBase(config.cloudDashscopeBaseUrl || CLOUD_CONFIG_DEFAULTS.cloudDashscopeBaseUrl);
    assertHttpsBaseUrl(baseUrl, '阿里云百炼');
    const model = String(config.cloudDashscopeModel || CLOUD_CONFIG_DEFAULTS.cloudDashscopeModel).trim() || 'paraformer-v2';
    let res;
    try { res = await fetchImpl(baseUrl + '/api/v1/uploads?action=getPolicy&model=' + encodeURIComponent(model), { headers: { Authorization: 'Bearer ' + apiKey } }); }
    catch (e) { throw new Error(safeMessage(e, '阿里云百炼网络错误', values)); }
    if (!res.ok) throw new Error(await errorText(res, '阿里云百炼连接测试失败', values));
    await res.body?.cancel().catch(() => {});
    return { ok: true, detail: 'HTTP ' + res.status };
  }
  return { ok: true, detail: '凭据已填写（该服务商没有无副作用的连通性检查，实际提交转写时验证）' };
}

// Imported from the vendored STT shared WAV reader (kept at the bottom to make the provider code easier to read).
import { readWavSlice as readWavSliceLazy } from './stt/shared/wav.js';
