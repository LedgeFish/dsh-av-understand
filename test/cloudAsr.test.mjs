import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { DEFAULTS } from '../src/config.js';
import { encodeWav, readWavSlice } from '../src/stt/shared/wav.js';
import {
  CLOUD_PROVIDER_IDS, CLOUD_PROVIDER_INFO, CLOUD_CONFIG_DEFAULTS, createCloudSecrets, cloudCredentialStatus,
  assertCloudReady, resolveTranscriptionEngine, transcribeCloud, testCloudProvider, tc3Sign, xfyunSignature, dashscopeBase,
} from '../src/cloudAsr.js';

function fakeCreds() {
  const records = new Map();
  return {
    records,
    async readRecord(name) { return records.get(name); },
    async modifyRecord(name, fn) { const next = await fn(records.get(name)); records.set(name, next); return next; },
    async deleteRecord(name) { records.delete(name); },
  };
}
function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
}
async function withWav(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'avu-cloud-'));
  const wav = encodeWav(Buffer.alloc(16000 * 2 * 4, 1), 16000); // 4 s, 16 kHz mono 16-bit
  const wavPath = join(dir, 'audio.wav');
  await writeFile(wavPath, wav);
  try { await fn({ wavPath, wav }); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function secretsWith(values) {
  const creds = fakeCreds();
  const secrets = createCloudSecrets(creds);
  for (const [provider, fields] of Object.entries(values)) await secrets.update(provider, fields);
  return { creds, secrets };
}
const ALL_SECRETS = {
  openai: { apiKey: 'sk-test-openai-123456' },
  dashscope: { apiKey: 'sk-test-dashscope-123456' },
  volcengine: { apiKey: 'test-volc-key-123456' },
  tencent: { secretId: 'AKIDtestTencent123456', secretKey: 'tencent-secret-123456' },
  xfyun: { appId: 'app-test-1234', accessKeyId: 'xf-ak-123456', accessKeySecret: 'xf-sk-123456' },
};

test('T2: five cloud providers are declared; defaults stay local and never enable cloud implicitly', () => {
  assert.deepEqual([...CLOUD_PROVIDER_IDS], ['dashscope', 'tencent', 'xfyun', 'volcengine', 'openai']);
  for (const id of CLOUD_PROVIDER_IDS) {
    const info = CLOUD_PROVIDER_INFO[id];
    assert.ok(info && info.label && info.purpose, id + ' needs label/purpose');
    assert.ok(info.baseUrlKey && info.configKeys.includes(info.baseUrlKey), id + ' needs a base URL key');
    assert.ok(Array.isArray(info.fields) && info.fields.length > 0, id + ' needs credential fields');
  }
  assert.equal(DEFAULTS.cloudAsrEnabled, false);
  assert.equal(DEFAULTS.cloudEngine, '');
  assert.equal(DEFAULTS.cloudPollSeconds, 5);
  assert.equal(CLOUD_CONFIG_DEFAULTS.cloudAsrEnabled, false);
  assert.equal(resolveTranscriptionEngine({}).kind, 'local');
  assert.deepEqual(resolveTranscriptionEngine({}), { kind: 'local', engine: 'sensevoice' });
  // Selecting a cloud engine without the explicit switch must still use the local engine.
  assert.deepEqual(resolveTranscriptionEngine({ cloudAsrEnabled: false, cloudEngine: 'openai', audioEngine: 'paraformer' }), { kind: 'local', engine: 'paraformer' });
  assert.deepEqual(resolveTranscriptionEngine({ cloudAsrEnabled: true, cloudEngine: 'openai', audioEngine: 'paraformer' }), { kind: 'cloud', provider: 'openai' });
  assert.throws(() => resolveTranscriptionEngine({ cloudAsrEnabled: true, cloudEngine: '' }), (e) => e.code === 'cloud/not-configured' && /未选择有效/.test(e.message));
  assert.throws(() => resolveTranscriptionEngine({ cloudAsrEnabled: true, cloudEngine: 'whisper' }), (e) => e.code === 'cloud/not-configured');
});

test('T2: cloud engine switch is the only place audio.js chooses cloud, and only after the explicit route', async () => {
  const src = await readFile(new URL('../src/audio.js', import.meta.url), 'utf8');
  assert.match(src, /const route = resolveTranscriptionEngine\(config\)/);
  assert.match(src, /route\.kind === 'cloud' \? route\.provider : route\.engine/);
  assert.match(src, /if \(route\.kind === 'cloud'\) \{[\s\S]{0,700}await assertCloudReady\(route\.provider, cloudSecrets\)/);
  assert.match(src, /if \(route\.kind === 'cloud'\) \{[\s\S]{0,300}await transcribeCloud\(\{/);
  assert.match(src, /await transcribeCloud\(\{[\s\S]{0,200}secrets: cloudSecrets/);
  assert.equal(CLOUD_PROVIDER_INFO.volcengine.configKeys.includes('cloudVolcengineModel'), false, 'Volcengine flash uses the fixed bigmodel id');
  assert.equal(dashscopeBase('https://dashscope.aliyuncs.com/api/v1/'), 'https://dashscope.aliyuncs.com');
});

test('T2: credentials are stored through the DSH credential seam under dsh-av-understand/<provider>, never in config', async () => {
  const creds = fakeCreds();
  const secrets = createCloudSecrets(creds);
  assert.equal(secrets.available, true);
  await secrets.update('openai', { apiKey: '  sk-test-secret-123456  ' });
  assert.deepEqual([...creds.records.keys()], ['dsh-av-understand/openai']);
  assert.deepEqual(creds.records.get('dsh-av-understand/openai'), { kind: 'grant', payload: { apiKey: 'sk-test-secret-123456' } });
  assert.equal(await secrets.get('openai', 'apiKey'), 'sk-test-secret-123456');
  assert.deepEqual(await secrets.fields('openai'), ['apiKey']);
  assert.equal(await secrets.get('openai', 'missing'), undefined);
  await secrets.update('openai', { apiKey: '' });
  assert.equal(creds.records.has('dsh-av-understand/openai'), false, 'clearing the last field removes the record');
  assert.deepEqual(await secrets.fields('openai'), []);
  await secrets.update('tencent', { secretId: 'AKID123456', secretKey: 'SECRET123456' });
  await secrets.update('tencent', { secretKey: '' });
  assert.deepEqual(await secrets.fields('tencent'), ['secretId'], 'empty updates remove just that field');
  await secrets.clear('tencent');
  assert.equal(await secrets.get('tencent', 'secretId'), undefined);
  const custom = createCloudSecrets(creds, 'another-plugin');
  await custom.update('xfyun', { appId: 'app-1' });
  assert.ok(creds.records.has('another-plugin/xfyun'));
  const unavailable = createCloudSecrets(null);
  assert.equal(unavailable.available, false);
  assert.equal(await unavailable.get('openai', 'apiKey'), undefined);
  assert.deepEqual(await unavailable.fields('openai'), []);
  await assert.rejects(unavailable.update('openai', { apiKey: 'x' }), /凭据服务不可用/);
  await unavailable.clear('openai');
});

test('T2: credential status exposes only configured flags, missing labels and never any secret value', async () => {
  const { secrets } = await secretsWith({ tencent: { secretId: 'AKIDtestTencent123456' } });
  const partial = await cloudCredentialStatus(secrets, 'tencent');
  assert.equal(partial.configured, false);
  assert.deepEqual(partial.missing, ['Secret Key']);
  assert.deepEqual(partial.fields.map((f) => f.name), ['secretId', 'secretKey']);
  assert.equal(typeof partial.fields[0].configured, 'boolean');
  assert.equal(Object.hasOwn(partial.fields[0], 'value'), false);
  const text = JSON.stringify(partial);
  assert.equal(text.includes('AKIDtestTencent123456'), false);
  await assert.rejects(assertCloudReady('tencent', secrets), (e) => e.code === 'cloud/credentials-missing' && /Secret Key/.test(e.message) && /模型管理/.test(e.message));
  await secrets.update('tencent', { secretKey: 'tencent-secret-123456' });
  const ready = await cloudCredentialStatus(secrets, 'tencent');
  assert.equal(ready.configured, true);
  assert.deepEqual(ready.missing, []);
  assert.equal(JSON.stringify(ready).includes('tencent-secret-123456'), false);
  await assert.doesNotReject(assertCloudReady('tencent', secrets));
  const empty = await cloudCredentialStatus(createCloudSecrets(null), 'openai');
  assert.deepEqual(empty.missing, ['API Key']);
  await assert.rejects(assertCloudReady('openai', createCloudSecrets(null)), (e) => e.code === 'cloud/credentials-missing' && /未配置凭据/.test(e.message) && /缺少 API Key/.test(e.message));
  await assert.rejects(cloudCredentialStatus(secrets, 'nope'), /未知云端引擎/);
  await assert.rejects(assertCloudReady('nope', secrets), /未知云端引擎/);
});

test('T2: OpenAI compatible adapter uploads multipart audio with Bearer key, offsets by chunk start, and redacts the key', async () => {
  const { secrets } = await secretsWith({ openai: { apiKey: 'sk-test-openai-123456' } });
  await withWav(async ({ wavPath }) => {
    const calls = []; const logs = [];
    const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return jsonResponse({ text: '你好，世界' }); };
    const out = await transcribeCloud({
      provider: 'openai', config: { cloudOpenaiBaseUrl: 'https://api.example.test/v1/', cloudOpenaiModel: 'gpt-4o-mini-transcribe' },
      secrets, chunks: [{ start: 1, end: 3 }], wavPath, fetchImpl, onLog: (m) => logs.push(m),
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.test/v1/audio/transcriptions');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-openai-123456');
    assert.ok(calls[0].init.body instanceof FormData);
    assert.equal(calls[0].init.body.get('model'), 'gpt-4o-mini-transcribe');
    assert.equal(calls[0].init.body.get('response_format'), 'json');
    assert.ok(calls[0].init.body.get('file') instanceof Blob);
    assert.deepEqual(out.segments, [{ start: 1, end: 3, text: '你好，世界' }]);
    assert.equal(out.provider, 'openai');
    assert.equal(out.model, 'gpt-4o-mini-transcribe');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes('sk-test-openai-123456'), false, 'logs must never contain the key');
    assert.match(logs[0], /chunk 1\/1/);
  });
  await withWav(async ({ wavPath }) => {
    const key = 'sk-live-SUPERSECRET-4242';
    const { secrets: s2 } = await secretsWith({ openai: { apiKey: key } });
    const logs = []; let called = 0;
    const fetchImpl = async () => { called += 1; return new Response('invalid key ' + key, { status: 401 }); };
    await assert.rejects(
      transcribeCloud({ provider: 'openai', config: { cloudOpenaiBaseUrl: 'https://api.example.test/v1' }, secrets: s2, chunks: [{ start: 0, end: 1 }], wavPath, fetchImpl, onLog: (m) => logs.push(m) }),
      (e) => {
        assert.equal(e.message.includes(key), false, 'error must redact the secret');
        assert.match(e.message, /HTTP 401/);
        assert.match(e.message, /\*\*\*/);
        return true;
      },
    );
    assert.equal(called, 1);
    assert.equal(logs.join(' ').includes(key), false);
    let secondCalled = 0;
    await assert.rejects(
      transcribeCloud({ provider: 'openai', config: {}, secrets: createCloudSecrets(fakeCreds()), chunks: [{ start: 0, end: 1 }], wavPath, fetchImpl: async () => { secondCalled += 1; return jsonResponse({ text: 'x' }); } }),
      (e) => e.code === 'cloud/credentials-missing',
    );
    assert.equal(secondCalled, 0, 'no request is sent when credentials are missing');
  });
});

test('T2: DashScope adapter uses the provider-built-in temporary OSS policy, async task polling, and ms sentences', async () => {
  const { secrets } = await secretsWith({ dashscope: { apiKey: 'sk-test-dashscope-123456' } });
  await withWav(async ({ wavPath }) => {
    const requests = []; let polls = 0;
    const fetchImpl = async (url, init = {}) => {
      const u = String(url); requests.push({ u, init });
      if (u === 'https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=paraformer-v2') {
        return jsonResponse({ data: { upload_host: 'https://oss.example.test', policy: 'cG9saWN5', signature: 'c2ln', oss_access_key_id: 'ak-test', upload_dir: 'dashscope-tmp' } });
      }
      if (u === 'https://oss.example.test') { assert.ok(init.body instanceof FormData); return new Response('ok', { status: 200 }); }
      if (u === 'https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription') return jsonResponse({ output: { task_id: 'task-1' } });
      if (u === 'https://dashscope.aliyuncs.com/api/v1/tasks/task-1') {
        polls += 1;
        if (polls === 1) return jsonResponse({ output: { task_status: 'RUNNING' } });
        return jsonResponse({ output: { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://cdn.example.test/result.json' }] } });
      }
      if (u === 'https://cdn.example.test/result.json') return jsonResponse({ transcripts: [{ sentences: [{ begin_time: 120, end_time: 900, text: '百炼你好' }] }] });
      throw new Error('unexpected request ' + u);
    };
    const out = await transcribeCloud({ provider: 'dashscope', config: { cloudPollSeconds: 0.01 }, secrets, chunks: [{ start: 1, end: 3 }], wavPath, fetchImpl });
    assert.equal(requests[0].u, 'https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=paraformer-v2');
    assert.equal(requests[0].init.headers.Authorization, 'Bearer sk-test-dashscope-123456');
    const upload = requests[1].init.body;
    assert.ok(upload instanceof FormData);
    assert.equal(upload.get('OSSAccessKeyId'), 'ak-test');
    assert.ok(String(upload.get('key')).startsWith('dashscope-tmp/'));
    assert.ok(String(upload.get('key')).endsWith('.wav'));
    assert.ok(upload.get('file') instanceof Blob);
    const submit = requests[2];
    assert.equal(submit.init.headers['X-DashScope-Async'], 'enable');
    assert.equal(submit.init.headers.Authorization, 'Bearer sk-test-dashscope-123456');
    const submitBody = JSON.parse(submit.init.body);
    assert.equal(submitBody.model, 'paraformer-v2');
    assert.equal(submitBody.parameters.channel_id[0], 0);
    assert.ok(submitBody.input.file_urls[0].startsWith('oss://dashscope-tmp/'), 'uses the temporary OSS object, not user storage');
    assert.equal(requests.length, 6, 'policy + upload + submit + 2 polls + result download');
    assert.equal(polls, 2);
    assert.deepEqual(out.segments, [{ start: 1.12, end: 1.9, text: '百炼你好' }]);
    assert.equal(out.model, 'paraformer-v2');
  });
});

test('T2: Volcengine adapter calls the auc_turbo synchronous flash endpoint with base64 audio and parses utterances', async () => {
  const { secrets } = await secretsWith({ volcengine: { apiKey: 'test-volc-key-123456' } });
  await withWav(async ({ wavPath }) => {
    const expected = await readWavSlice(wavPath, 1, 3);
    let captured = null;
    const fetchImpl = async (url, init) => {
      captured = { url: String(url), init };
      return jsonResponse({ result: { utterances: [{ start_time: 100, end_time: 600, text: '火山识别' }] } }, 200, { 'x-api-status-code': '20000000' });
    };
    const out = await transcribeCloud({ provider: 'volcengine', config: {}, secrets, chunks: [{ start: 1, end: 3 }], wavPath, fetchImpl });
    assert.equal(captured.url, 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash');
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.headers['X-Api-Key'], 'test-volc-key-123456');
    assert.equal(captured.init.headers['X-Api-Resource-Id'], 'volc.bigasr.auc_turbo');
    assert.equal(captured.init.headers['X-Api-Sequence'], '-1');
    assert.match(captured.init.headers['X-Api-Request-Id'], /^[0-9a-f-]{36}$/);
    const body = JSON.parse(captured.init.body);
    assert.equal(body.audio.data, expected.toString('base64'));
    assert.equal(body.request.model_name, 'bigmodel');
    assert.equal(body.request.show_utterances, true);
    assert.equal(body.request.enable_itn, true);
    assert.equal(body.request.enable_punc, true);
    assert.deepEqual(out.segments, [{ start: 1.1, end: 1.6, text: '火山识别' }]);
    assert.equal(out.model, 'bigmodel');
    const errFetch = async () => jsonResponse({ message: 'bad request' }, 400, { 'x-api-status-code': '45000001' });
    const { secrets: s2 } = await secretsWith({ volcengine: { apiKey: 'test-volc-key-123456' } });
    await assert.rejects(transcribeCloud({ provider: 'volcengine', config: {}, secrets: s2, chunks: [{ start: 0, end: 1 }], wavPath, fetchImpl: errFetch }), /火山引擎识别失败.*45000001/);
  });
});

test('T2: Tencent adapter signs with TC3, submits SourceType=1 base64 audio under 5MB, and polls DescribeTaskStatus', async () => {
  const { secrets } = await secretsWith({ tencent: { secretId: 'AKIDtestTencent123456', secretKey: 'tencent-secret-123456' } });
  await withWav(async ({ wavPath }) => {
    const expected = await readWavSlice(wavPath, 1, 3);
    const calls = []; let polls = 0;
    const fetchImpl = async (url, init) => {
      const action = init.headers['X-TC-Action'];
      calls.push({ url: String(url), init, body: JSON.parse(init.body), action });
      if (action === 'CreateRecTask') return jsonResponse({ Response: { Data: { TaskId: 'task-42' }, RequestId: 'r1' } });
      if (action === 'DescribeTaskStatus') {
        polls += 1;
        if (polls === 1) return jsonResponse({ Response: { Data: { Status: 1 } } });
        return jsonResponse({ Response: { Data: { Status: 2, ResultDetail: [
          { StartMs: 0, EndMs: 500, FinalSentence: '腾讯' }, { StartMs: 500, EndMs: 1200, FinalSentence: '云语音' } ] } } });
      }
      throw new Error('unexpected action ' + action);
    };
    const out = await transcribeCloud({ provider: 'tencent', config: { cloudTencentEngineType: '16k_zh_en', cloudPollSeconds: 0.01 }, secrets, chunks: [{ start: 1, end: 3 }], wavPath, fetchImpl });
    const create = calls[0];
    assert.equal(create.url, 'https://asr.tencentcloudapi.com/');
    assert.equal(create.init.method, 'POST');
    assert.match(create.init.headers.Authorization, /^TC3-HMAC-SHA256 Credential=AKIDtestTencent123456\/\d{4}-\d{2}-\d{2}\/asr\/tc3_request, SignedHeaders=content-type;host;x-tc-action;x-tc-timestamp;x-tc-version, Signature=[0-9a-f]{64}$/);
    assert.equal(create.init.headers['X-TC-Version'], '2019-06-14');
    assert.equal(create.init.headers['X-TC-Region'], 'ap-shanghai');
    assert.equal(create.body.EngineModelType, '16k_zh_en');
    assert.equal(create.body.ChannelNum, 1);
    assert.equal(create.body.ResTextFormat, 3);
    assert.equal(create.body.SourceType, 1);
    assert.equal(create.body.Data, expected.toString('base64'));
    assert.equal(create.body.DataLen, expected.length);
    assert.equal(create.body.SpeakerDiarization, 0);
    assert.equal(create.body.Url, undefined, 'no public URL is needed');
    assert.equal(calls[1].action, 'DescribeTaskStatus');
    assert.deepEqual(calls[1].body, { TaskId: 'task-42' });
    assert.equal(polls, 2);
    assert.deepEqual(out.segments, [{ start: 1, end: 1.5, text: '腾讯' }, { start: 1.5, end: 2.2, text: '云语音' }]);
    assert.equal(out.model, '16k_zh_en');
    const failedFetch = async (url, init) => init.headers['X-TC-Action'] === 'CreateRecTask'
      ? jsonResponse({ Response: { Data: { TaskId: 'task-bad' } } })
      : jsonResponse({ Response: { Data: { Status: 3, Msg: '识别失败' } } });
    await assert.rejects(transcribeCloud({ provider: 'tencent', config: { cloudPollSeconds: 0.01 }, secrets, chunks: [{ start: 0, end: 1 }], wavPath, fetchImpl: failedFetch }), /腾讯云转写任务失败：识别失败/);
  });
});

test('T2: TC3 and Xfyun signature helpers follow their documented canonical forms', () => {
  const a = tc3Sign({ secretId: 'AKID', secretKey: 'SECRET', timestamp: 1700000000, payload: '{"a":1}', action: 'CreateRecTask' });
  assert.match(a, /^TC3-HMAC-SHA256 Credential=AKID\/2023-11-14\/asr\/tc3_request, SignedHeaders=content-type;host;x-tc-action;x-tc-timestamp;x-tc-version, Signature=[0-9a-f]{64}$/);
  assert.equal(a, tc3Sign({ secretId: 'AKID', secretKey: 'SECRET', timestamp: 1700000000, payload: '{"a":1}', action: 'CreateRecTask' }));
  const params = { appId: 'app', accessKeyId: 'ak', dateTime: '2025-09-08T22:58:29+0800', signatureRandom: 'abc123', orderId: 'ord 1' };
  const base = Object.keys(params).sort().map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
  assert.equal(xfyunSignature(params, 'secret'), createHmac('sha1', 'secret').update(base, 'utf8').digest('base64'));
});

test('T2: Xfyun adapter uploads with fileStream (binary body, no audioMode/audioUrl), polls getResult, and parses lattice sentences', async () => {
  const { secrets } = await secretsWith({ xfyun: { appId: 'app-test-1234', accessKeyId: 'xf-ak-123456', accessKeySecret: 'xf-sk-123456' } });
  await withWav(async ({ wavPath }) => {
    const expected = await readWavSlice(wavPath, 1, 3);
    const calls = []; let polls = 0;
    const orderResult = JSON.stringify({ lattice: [{ json_1best: { st: { bg: 0, ed: 1500, rt: [{ ws: [{ cw: [{ w: '讯', wp: 'n' }, { w: '飞', wp: 'n' }, { w: '。', wp: 'g' }] }] }] } } }] });
    const fetchImpl = async (url, init) => {
      const u = String(url);
      calls.push({ u, init });
      if (u.includes('/v2/upload')) return jsonResponse({ code: '000000', content: { orderId: 'ord-7' } });
      if (u.includes('/v2/getResult')) {
        polls += 1;
        if (polls === 1) return jsonResponse({ code: '000000', content: { orderInfo: { status: 3 } } });
        return jsonResponse({ code: '000000', content: { orderInfo: { status: 4 }, orderResult } });
      }
      throw new Error('unexpected request ' + u);
    };
    const out = await transcribeCloud({ provider: 'xfyun', config: { cloudPollSeconds: 0.01, cloudXfyunLanguage: 'autodialect' }, secrets, chunks: [{ start: 1, end: 3 }], wavPath, fetchImpl });
    assert.equal(calls.length, 3, 'upload + 2 polls');
    const upload = calls[0]; const upUrl = new URL(upload.u);
    assert.equal(upUrl.origin + upUrl.pathname, 'https://office-api-ist-dx.iflyaisol.com/v2/upload');
    assert.equal(upload.init.method, 'POST');
    assert.equal(upload.init.headers['Content-Type'], 'application/octet-stream');
    assert.ok(Buffer.isBuffer(upload.init.body) && upload.init.body.equals(expected), 'uploads the 16k WAV bytes directly');
    assert.equal(upUrl.searchParams.get('appId'), 'app-test-1234');
    assert.equal(upUrl.searchParams.get('accessKeyId'), 'xf-ak-123456');
    assert.equal(upUrl.searchParams.get('fileSize'), String(expected.length));
    assert.equal(upUrl.searchParams.get('fileName'), 'avu-audio.wav');
    assert.equal(upUrl.searchParams.get('language'), 'autodialect');
    assert.equal(upUrl.searchParams.get('standardWav'), '1');
    assert.equal(upUrl.searchParams.has('audioMode'), false, 'fileStream is the default and must not be sent as a URL mode');
    assert.equal(upUrl.searchParams.has('audioUrl'), false);
    assert.equal(upUrl.searchParams.get('signatureRandom').length, 16);
    const uploadParams = Object.fromEntries(upUrl.searchParams.entries());
    assert.equal(upload.init.headers.signature, xfyunSignature(uploadParams, 'xf-sk-123456'));
    assert.equal(upload.u.includes('xf-sk-123456'), false);
    const result = calls[1]; const resUrl = new URL(result.u);
    assert.equal(resUrl.pathname, '/v2/getResult');
    assert.equal(result.init.headers['Content-Type'], 'application/json');
    assert.equal(result.init.body, '{}');
    assert.equal(resUrl.searchParams.get('orderId'), 'ord-7');
    assert.equal(resUrl.searchParams.get('resultType'), 'transfer');
    const resParams = Object.fromEntries(resUrl.searchParams.entries());
    assert.equal(result.init.headers.signature, xfyunSignature(resParams, 'xf-sk-123456'));
    assert.deepEqual(out.segments, [{ start: 1, end: 2.5, text: '讯飞' }]);
    assert.equal(out.model, 'lfasr-llm');
    assert.equal(JSON.stringify(calls.map((c) => c.u)).includes('xf-sk-123456'), false);
  });
});

test('T2: connection test does an authenticated cheap call for OpenAI/DashScope and validates credentials for the other three without network', async () => {
  const { creds, secrets } = await secretsWith(ALL_SECRETS);
  assert.equal(creds.records.size, 5);
  const calls = [];
  const okFetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }); };
  const openai = await testCloudProvider({ provider: 'openai', config: { cloudOpenaiBaseUrl: 'https://api.example.test/v1' }, secrets, fetchImpl: okFetch });
  assert.equal(openai.ok, true); assert.equal(openai.detail, 'HTTP 200');
  assert.equal(calls[0].url, 'https://api.example.test/v1/models');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-openai-123456');
  assert.equal(calls[0].init.method, undefined, 'connection test is a GET');
  const dash = await testCloudProvider({ provider: 'dashscope', config: {}, secrets, fetchImpl: okFetch });
  assert.equal(dash.ok, true);
  assert.equal(calls[1].url, 'https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=paraformer-v2');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer sk-test-dashscope-123456');
  const noNetwork = async () => { throw new Error('must not call network'); };
  for (const provider of ['volcengine', 'tencent', 'xfyun']) {
    const r = await testCloudProvider({ provider, config: {}, secrets, fetchImpl: noNetwork });
    assert.equal(r.ok, true);
    assert.match(r.detail, /凭据已填写/);
  }
  const empty = createCloudSecrets(fakeCreds()); let missingCalls = 0;
  await assert.rejects(testCloudProvider({ provider: 'openai', config: {}, secrets: empty, fetchImpl: async () => { missingCalls += 1; return new Response('{}'); } }), (e) => e.code === 'cloud/credentials-missing');
  assert.equal(missingCalls, 0);
  await assert.rejects(testCloudProvider({ provider: 'nope', config: {}, secrets }), /未知云端引擎/);
  const key = 'sk-test-openai-123456';
  await assert.rejects(testCloudProvider({ provider: 'openai', config: {}, secrets, fetchImpl: async () => { throw new Error('network down: ' + key); } }), (e) => {
    assert.equal(e.message.includes(key), false);
    assert.match(e.message, /\*\*\*/);
    return true;
  });
});

test('T2: transcribeCloud rejects unknown providers and never calls fetch with missing credentials', async () => {
  await withWav(async ({ wavPath }) => {
    let calls = 0; const fetchImpl = async () => { calls += 1; return jsonResponse({ text: 'x' }); };
    const empty = createCloudSecrets(fakeCreds());
    await assert.rejects(transcribeCloud({ provider: 'openai', config: {}, secrets: empty, chunks: [{ start: 0, end: 1 }], wavPath, fetchImpl }), (e) => e.code === 'cloud/credentials-missing');
    await assert.rejects(transcribeCloud({ provider: 'unknown', config: {}, secrets: empty, chunks: [], wavPath, fetchImpl }), /未知云端引擎/);
    assert.equal(calls, 0);
  });
});
