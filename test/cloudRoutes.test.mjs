import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSettingsRoutes, API_PREFIX, RESTART_KEYS, CONFIG_KEYS } from '../src/settingsRoutes.js';
import { Config, readConfig, DEFAULTS } from '../src/config.js';
import { createCloudSecrets, CLOUD_PROVIDER_IDS } from '../src/cloudAsr.js';

function fakeCreds() {
  const records = new Map();
  return {
    records,
    async readRecord(name) { return records.get(name); },
    async modifyRecord(name, fn) { const next = await fn(records.get(name)); records.set(name, next); return next; },
    async deleteRecord(name) { records.delete(name); },
  };
}
function makeState(overrides = {}) {
  const state = {
    raw: { ...(overrides.raw || {}) }, updated: null, editCalls: 0, logs: [],
    manager: { jobs: new Map() },
    audioRuntime: { engine: { status: () => ({ state: 'ready', busy: false }) } },
    fetch: null, visualModels: null, cloudFetch: undefined,
  };
  state.creds = overrides.creds || fakeCreds();
  state.cloudSecrets = createCloudSecrets(overrides.noCredentials ? null : state.creds);
  const inherited = readConfig(Config({}));
  state.editor = {
    async edit(entry, fn) {
      state.editCalls += 1;
      const next = fn({ ...state.raw }, inherited);
      state.raw = next; state.updated = next; return readConfig(next);
    },
  };
  return state;
}
function setup(state) {
  let route = null;
  const ctx = {
    fiber: { entry: { id: 'include:av-understand' } },
    get(name) { return name === 'configEditor' ? state.editor : null; },
    effect(fn) { return fn(); },
    webServer: { register(def) { route = def; return () => {}; } },
  };
  registerSettingsRoutes(ctx, {
    getConfig: () => readConfig(state.raw), manager: state.manager, audioRuntime: state.audioRuntime,
    version: '0.14.0', log: (m) => state.logs.push(String(m)), fetch: state.fetch || undefined,
    visualModels: state.visualModels || undefined, cloudSecrets: state.cloudSecrets,
    cloudFetch: (...args) => { if (!state.cloudFetch) throw new Error('unexpected cloud fetch'); return state.cloudFetch(...args); },
  });
  assert.ok(route, 'route registered');
  return route;
}
function invoke(route, method, path, body) {
  return new Promise((resolve, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const req = { method, url: API_PREFIX + path, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; } };
    const res = {
      statusCode: 200, headersSent: false, writableEnded: false,
      setHeader() {},
      end(text) {
        res.writableEnded = true;
        let json = null; try { json = JSON.parse(text || ''); } catch { /* not json */ }
        resolve({ status: res.statusCode, text: text || '', json });
      },
    };
    route.handler(req, res).catch(reject);
  });
}

test('T2 routes: GET /cloud lists five providers with configured flags only, default off, and no stored secret value in the JSON', async () => {
  const state = makeState(); const route = setup(state);
  const initial = await invoke(route, 'GET', '/cloud');
  assert.equal(initial.status, 200);
  assert.equal(initial.json.enabled, false);
  assert.equal(initial.json.engine, null);
  assert.equal(initial.json.localEngine, 'sensevoice');
  assert.equal(initial.json.credentialsAvailable, true);
  assert.deepEqual(initial.json.providers.map((p) => p.id), [...CLOUD_PROVIDER_IDS]);
  assert.match(initial.json.notice, /默认始终本地/);
  for (const p of initial.json.providers) {
    assert.ok(p.label && p.purpose && Array.isArray(p.fields) && p.fields.length > 0, p.id + ' shape');
    assert.equal(p.configured, false);
    for (const f of p.fields) {
      assert.equal(f.configured, false);
      assert.equal(Object.hasOwn(f, 'value'), false, 'fields never expose a value');
    }
  }
  const key = 'sk-live-route-secret-987654';
  const saved = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: key } });
  assert.equal(saved.status, 200); assert.equal(saved.json.configured, true);
  assert.equal(saved.text.includes(key), false, 'PUT response never echoes the key');
  const listed = await invoke(route, 'GET', '/cloud');
  const openai = listed.json.providers.find((p) => p.id === 'openai');
  assert.equal(openai.configured, true);
  assert.deepEqual(openai.fields, [{ name: 'apiKey', label: 'API Key', secret: true, configured: true }]);
  assert.equal(listed.text.includes(key), false, 'GET /cloud never returns the stored key');
  assert.deepEqual(openai.settings, { cloudOpenaiBaseUrl: 'https://api.openai.com/v1', cloudOpenaiModel: 'gpt-4o-transcribe' });
  assert.deepEqual(openai.defaults, { cloudOpenaiBaseUrl: 'https://api.openai.com/v1', cloudOpenaiModel: 'gpt-4o-transcribe' });
  assert.equal(state.creds.records.get('dsh-av-understand/openai').payload.apiKey, key);
  const cfgText = (await invoke(route, 'GET', '/config')).text;
  assert.equal(cfgText.includes(key), false, 'GET /config must not contain credentials');
  assert.equal(state.editCalls, 0, 'GET cloud/config must not write config');
});

test('T2 routes: credentials PUT validates provider/field/empty, stores via the credential seam, and never logs values', async () => {
  const state = makeState(); const route = setup(state);
  const badProvider = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'whisper', fields: { apiKey: 'x' } });
  assert.equal(badProvider.status, 400); assert.match(badProvider.json.error.message, /未知云端引擎/);
  const badField = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: 'x', endpoint: 'https://evil' } });
  assert.equal(badField.status, 400); assert.match(badField.json.error.message, /未知凭据字段：endpoint/);
  assert.equal(state.creds.records.size, 0, 'rejected requests store nothing');
  const empty = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: '   ' } });
  assert.equal(empty.status, 400); assert.match(empty.json.error.message, /请填写至少一项凭据/);
  const key = 'sk-route-credential-424242';
  const saved = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'tencent', fields: { secretId: 'AKIDroute123456', secretKey: key } });
  assert.equal(saved.status, 200); assert.equal(saved.json.ok, true);
  assert.equal(saved.json.provider, 'tencent'); assert.equal(saved.json.configured, true);
  assert.deepEqual(saved.json.missing, []);
  assert.equal(saved.text.includes(key), false);
  assert.equal(saved.text.includes('AKIDroute123456'), false);
  assert.equal(state.creds.records.get('dsh-av-understand/tencent').payload.secretKey, key);
  const logText = state.logs.join('\n');
  assert.match(logText, /cloud credentials updated: tencent fields=secretId,secretKey/);
  assert.equal(logText.includes(key), false, 'logs must not contain credential values');
  const openai = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: 'sk-another-secret-1234' } });
  assert.equal(openai.status, 200);
  assert.equal(invoke.length > 0, true);
});

test('T2 routes: clearing credentials removes the record, logs only the provider name, and unknown providers are rejected', async () => {
  const state = makeState(); const route = setup(state);
  const key = 'sk-clear-me-123456';
  await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: key } });
  assert.equal(state.creds.records.has('dsh-av-understand/openai'), true);
  const cleared = await invoke(route, 'POST', '/cloud/credentials/clear', { provider: 'openai' });
  assert.equal(cleared.status, 200); assert.deepEqual(cleared.json, { ok: true, provider: 'openai' });
  assert.equal(state.creds.records.has('dsh-av-understand/openai'), false);
  assert.match(state.logs[state.logs.length - 1], /cloud credentials cleared: openai/);
  assert.equal(state.logs.join('\n').includes(key), false);
  const listed = await invoke(route, 'GET', '/cloud');
  assert.equal(listed.json.providers.find((p) => p.id === 'openai').configured, false);
  const bad = await invoke(route, 'POST', '/cloud/credentials/clear', { provider: 'nope' });
  assert.equal(bad.status, 400); assert.match(bad.json.error.message, /未知云端引擎/);
  const twice = await invoke(route, 'POST', '/cloud/credentials/clear', { provider: 'openai' });
  assert.equal(twice.status, 200, 'clearing an already-empty provider is idempotent');
});

test('T2 routes: POST /cloud/test probes with saved credentials, returns readable failures with HTTP 200, redacts secrets, and never calls fetch when credentials are missing', async () => {
  const state = makeState(); const route = setup(state);
  const key = 'sk-test-route-supersecret-777';
  await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: key } });
  const calls = [];
  state.cloudFetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }); };
  const ok = await invoke(route, 'POST', '/cloud/test', { provider: 'openai' });
  assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true, provider: 'openai', detail: 'HTTP 200' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + key);
  assert.equal(ok.text.includes(key), false);
  assert.equal(state.logs.join('\n').includes(key), false);
  state.cloudFetch = async () => new Response('unauthorized: key ' + key, { status: 401 });
  const failed = await invoke(route, 'POST', '/cloud/test', { provider: 'openai' });
  assert.equal(failed.status, 200); assert.equal(failed.json.ok, false); assert.equal(failed.json.provider, 'openai');
  assert.match(failed.json.message, /HTTP 401/);
  assert.match(failed.json.message, /\*\*\*/);
  assert.equal(failed.text.includes(key), false, 'test failure message is redacted');
  assert.equal(state.logs.join('\n').includes(key), false, 'failure log is redacted');
  await invoke(route, 'POST', '/cloud/credentials/clear', { provider: 'openai' });
  let missingCalls = 0;
  state.cloudFetch = async () => { missingCalls += 1; return new Response('{}', { status: 200 }); };
  const missing = await invoke(route, 'POST', '/cloud/test', { provider: 'openai' });
  assert.equal(missing.status, 200); assert.equal(missing.json.ok, false);
  assert.match(missing.json.message, /未配置凭据/);
  assert.match(missing.json.message, /API Key/);
  assert.equal(missingCalls, 0, 'failed readiness check sends no network request');
  const bad = await invoke(route, 'POST', '/cloud/test', { provider: 'nope' });
  assert.equal(bad.status, 400);
});

test('T2 routes: explicit enable/select is saved as live config and switching back to local keeps the provider selection inert', async () => {
  const state = makeState(); const route = setup(state);
  for (const k of ['cloudAsrEnabled', 'cloudEngine', 'cloudOpenaiBaseUrl', 'cloudPollSeconds']) {
    assert.ok(CONFIG_KEYS.has(k), k + ' is a schema key');
    assert.equal(RESTART_KEYS.includes(k), false, k + ' is a live setting (no plugin restart)');
  }
  // Selecting a provider alone does not upload anything: enabled remains false.
  const selectedOnly = await invoke(route, 'PUT', '/config', { cloudEngine: 'openai' });
  assert.equal(selectedOnly.status, 200); assert.equal(selectedOnly.json.restart, false);
  let cloud = (await invoke(route, 'GET', '/cloud')).json;
  assert.equal(cloud.enabled, false);
  assert.equal(cloud.engine, 'openai');
  const enabled = await invoke(route, 'PUT', '/config', { cloudAsrEnabled: true, cloudEngine: 'openai' });
  assert.equal(enabled.status, 200); assert.equal(enabled.json.ok, true); assert.equal(enabled.json.restart, false);
  assert.equal(state.updated.cloudAsrEnabled, true); assert.equal(state.updated.cloudEngine, 'openai');
  const got = await invoke(route, 'GET', '/config');
  assert.equal(got.json.config.cloudAsrEnabled, true); assert.equal(got.json.config.cloudEngine, 'openai');
  cloud = (await invoke(route, 'GET', '/cloud')).json;
  assert.equal(cloud.enabled, true); assert.equal(cloud.engine, 'openai');
  const back = await invoke(route, 'PUT', '/config', { cloudAsrEnabled: false });
  assert.equal(back.status, 200); assert.equal(back.json.restart, false);
  cloud = (await invoke(route, 'GET', '/cloud')).json;
  assert.equal(cloud.enabled, false);
  assert.equal(cloud.engine, 'openai', 'selection is remembered while cloud is off');
  assert.equal((await invoke(route, 'GET', '/config')).json.config.cloudAsrEnabled, false);
  assert.equal(DEFAULTS.cloudAsrEnabled, false);
  assert.match(state.logs.join('\n'), /config saved/);
});

test('T2 routes: when the DSH credentials service is unavailable, cloud is reported unavailable and local settings still work', async () => {
  const state = makeState({ noCredentials: true }); const route = setup(state);
  const cloud = await invoke(route, 'GET', '/cloud');
  assert.equal(cloud.status, 200); assert.equal(cloud.json.credentialsAvailable, false);
  assert.ok(cloud.json.providers.every((p) => p.configured === false));
  const put = await invoke(route, 'PUT', '/cloud/credentials', { provider: 'openai', fields: { apiKey: 'sk-x-123456' } });
  assert.equal(put.status, 500); assert.match(put.json.error.message, /凭据服务不可用/);
  const testRes = await invoke(route, 'POST', '/cloud/test', { provider: 'openai' });
  assert.equal(testRes.status, 200); assert.equal(testRes.json.ok, false);
  assert.match(testRes.json.message, /未配置凭据/);
  assert.match(testRes.json.message, /API Key/);
  const local = await invoke(route, 'PUT', '/config', { audioEngine: 'paraformer' });
  assert.equal(local.status, 200); assert.equal(local.json.restart, false);
  assert.equal(state.updated.audioEngine, 'paraformer');
});
