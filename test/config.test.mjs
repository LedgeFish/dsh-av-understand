import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULTS, Config, readConfig, waitCompatibilityNotice } from '../src/config.js';

test('0.7.1 defaults: adaptive inspect unchanged; S3.4 coarse floor 5, maxSheets 4, integralSeconds 6', () => {
  assert.equal(DEFAULTS.fetchHotComments, false);
  assert.equal(DEFAULTS.waitMode, 'auto');
  assert.equal(DEFAULTS.waitMs, 150000);
  assert.equal(DEFAULTS.maxInspectsPerJob, 0);
  assert.equal(DEFAULTS.inspectMode, 'adaptive');
  assert.equal(DEFAULTS.inspectFps, 4);
  assert.equal(DEFAULTS.inspectMaxFrames, 12);
  assert.equal(DEFAULTS.inspectMaxSheets, 1);
  assert.equal(DEFAULTS.inspectStaticSec, 2);
  assert.equal(DEFAULTS.inspectMotionFloor, 5);
  assert.equal(DEFAULTS.inspectMotionEquivSec, 0.75);
  assert.equal(DEFAULTS.inspectPeakAbs, 15);
  assert.equal(DEFAULTS.inspectPeakHalfWindowSec, 0.2);
  assert.equal(DEFAULTS.inspectFillFloor, 10);
  assert.equal(DEFAULTS.maxSheets, 4);
  assert.equal(DEFAULTS.coarseFloorSec, 5);
  assert.equal(DEFAULTS.integralSeconds, 6);
  assert.equal('maxFrames' in DEFAULTS, false, 'S3.4 retired the old coarse maxFrames knob');
  assert.equal('durationTiers' in DEFAULTS, false, 'S3.4 replaced duration scaling with the min-max table');
  assert.equal('strategy' in DEFAULTS, false, 'coarse no longer uses storyboard layout strategy');
  assert.equal('describe' in DEFAULTS, false);
  assert.equal('visionModel' in DEFAULTS, false);
});

test('readConfig resolves live volatile refs, keeps infrastructure keys and falls back to defaults', () => {
  const cfg = readConfig({
    waitMs: { get: () => 25000 },
    maxInspectsPerJob: { get: () => 2 },
    fetchHotComments: { get: () => true },
    inspectFps: { get: () => 0.5 },
    outputRoot: 'D:/out',
    browserPath: 'C:/Edge/msedge.exe',
  });
  assert.equal(cfg.waitMs, 25000);
  assert.equal(cfg.maxInspectsPerJob, 2);
  assert.equal(cfg.fetchHotComments, true);
  assert.equal(cfg.inspectFps, 0.5);
  assert.equal(cfg.outputRoot, 'D:/out');
  assert.equal(cfg.browserPath, 'C:/Edge/msedge.exe');
  assert.equal(cfg.maxSheets, 4);
  assert.equal(cfg.coarseFloorSec, 5);
  assert.equal(cfg.integralSeconds, 6);
});

test('Config schema is exported with live fields and fills model-facing defaults', () => {
  assert.ok(Config, 'schemastery should resolve from the installed DSH profile');
  const value = readConfig(Config({}));
  assert.equal(value.fetchHotComments, false);
  assert.equal(value.maxInspectsPerJob, 0);
  assert.equal(value.inspectMode, 'adaptive');
  assert.equal(value.inspectFps, 4);
  assert.equal(value.inspectMaxFrames, 12);
  assert.equal(value.inspectMaxSheets, 1);
  assert.equal(value.inspectStaticSec, 2);
  assert.equal(value.inspectMotionFloor, 5);
  assert.equal(value.inspectMotionEquivSec, 0.75);
  assert.equal(value.inspectPeakAbs, 15);
  assert.equal(value.inspectPeakHalfWindowSec, 0.2);
  assert.equal(value.inspectFillFloor, 10);
  const fromSchema = Config({ inspectFps: 7.5, inspectMaxFrames: 1, inspectMaxSheets: 3, inspectMode: 'uniform' });
  assert.equal(readConfig(fromSchema).inspectFps, 7.5);
  assert.equal(readConfig(fromSchema).inspectMaxFrames, 1, 'schema allows maxFrames=1 for adaptive');
  assert.equal(readConfig(fromSchema).inspectMaxSheets, 3);
  assert.equal(readConfig(fromSchema).inspectMode, 'uniform');
  assert.equal(value.maxSheets, 4);
  assert.equal(value.coarseFloorSec, 5);
  assert.equal(value.integralSeconds, 6);
  assert.equal('maxFrames' in value, false);
  assert.equal(readConfig(Config({ coarseFloorSec: 0 })).coarseFloorSec, 0, '0 = floor off is allowed');
  assert.equal(value.inspectStrategy, 'full');
  assert.equal(readConfig(Config({ fetchHotComments: true })).fetchHotComments, true);
});

async function loadClient() {
  let loaded = null;
  const previousWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(mod) { loaded = mod; } } };
  try {
    await import('../client.js?test=' + Math.random());
    assert.ok(loaded, 'client.js should register with the DSH module loader');
    const reactStub = { createElement() {}, useState() {}, useEffect() {}, useCallback() {}, useRef() {}, useMemo() {} };
    return loaded.factory((name) => { if (name === 'react') return reactStub; throw new Error('unexpected require: ' + name); });
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
  }
}

test('S4.2: client registers a sidebar entry + main panel and no longer registers the old plugin-page config card', async () => {
  const loaded = await loadClientWithModule();
  const mod = loaded.factory((name) => { if (name === 'react') return { createElement() {}, useState() {}, useEffect() {}, useCallback() {}, useRef() {}, useMemo() {} }; throw new Error(name); });
  assert.ok(mod.inject.includes('slots'));
  const injected = [];
  const registered = [];
  mod.apply({ slots: {
    inject(name, factory) { injected.push(name); factory(); },
    register(options, component) { registered.push({ options, component }); },
  } });
  assert.deepEqual([...injected].sort(), ['main', 'sidebar.panellist']);
  assert.equal(injected.includes('plugins.row.config'), false, 'old config card must not be registered');
  const side = registered.find((r) => r.options.name === 'sidebar.panellist');
  const main = registered.find((r) => r.options.name === 'main');
  assert.ok(side && main, 'sidebar entry and main panel must be registered');
  assert.equal(side.options.id, 'av-understand');
  assert.equal(side.options.order, 20);
  assert.equal(typeof side.options.label, 'function');
  assert.ok(side.options.label().includes('音画理解'));
  assert.equal(typeof side.component, 'function');
  assert.equal(main.options.key, 'av-understand');
  assert.equal(typeof main.component, 'function');
  const clientSource = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.equal(clientSource.includes('plugins.row.config'), false, 'no old config-card slot string remains in client.js');
  assert.equal(clientSource.includes('plugin-page.config'), false);
  // S4.3/S4.4: the five-section page and local audio-parse home must actually be wired (not just constants).
  assert.match(clientSource, /const \{ useState, useEffect(?:, useRef)? \} = React;/);
  assert.match(clientSource, /function AudioParseView\s*\(/);
  assert.match(clientSource, /TABS\.map\(/);
  assert.match(clientSource, /DEFAULT_TAB/);
  assert.match(clientSource, /tab === 'audio-parse' \? h\(AudioParseView\)/);
  assert.match(clientSource, /apiSend\('POST', '\/parse'/);
  assert.match(clientSource, /data\.visual/);
  // 0.13.1: actual directories are shown in grey and update live; model-dir migration is reported.
  assert.match(clientSource, /function pathHintFor/);
  assert.match(clientSource, /保存后实际目录/);
  assert.match(clientSource, /当前实际模型目录/);
  assert.match(clientSource, /avu-path-hint/);
  assert.match(clientSource, /modelMigration/);
  assert.match(clientSource, /固定下载源/);
  assert.match(clientSource, /sha256/);
  for (const stale of ['BUILTIN_VISUAL_MODELS', '视觉模型（随插件内置）', '已内嵌在插件中', 'installed: true', 'installed:true']) {
    assert.equal(clientSource.includes(stale), false, 'stale builtin visual-model UI/text must be gone: ' + stale);
  }
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dsh.client.immediately, true, 'sidebar entry must be loaded in the boot stage');
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-slots'));
});

async function loadClientWithModule() {
  let loaded = null;
  const previousWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(mod) { loaded = mod; } } };
  try {
    await import('../client.js?test=' + Math.random());
    assert.ok(loaded, 'client.js should register with the DSH module loader');
    return loaded;
  } finally {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
  }
}

test('S4.2: sidebar settings expose every schema config key (including S4.1 audio and infrastructure) with labels/descriptions/bounds', async () => {
  const mod = await loadClient();
  const keys = mod.FIELDS.map((f) => f.key);
  const schemaKeys = Object.keys(Config.dict);
  assert.deepEqual([...keys].sort(), [...schemaKeys].sort(), 'sidebar settings must cover every schema key (no subset-only card)');
  assert.equal(new Set(keys).size, keys.length, 'no duplicate config fields');
  assert.equal(keys.length, 55);
  for (const f of mod.FIELDS) {
    assert.ok(f.label && f.description && f.group, f.key + ' needs label/description/group');
    assert.ok(['boolean', 'number', 'select', 'text'].includes(f.kind), f.key + ' has a supported control kind');
    if (f.kind === 'number') assert.ok(Number.isFinite(f.min) && (f.max === undefined || Number.isFinite(f.max)), f.key + ' needs numeric bounds');
    if (f.kind === 'select') assert.ok(Array.isArray(f.options) && f.options.length > 0, f.key + ' needs options');
    // The UI renders "默认：<value>" from the host defaults for every field; the description adds the effect.
    assert.ok(f.description.length >= 40, f.key + ' needs a meaningful explanation');
  }
  const byKey = Object.fromEntries(mod.FIELDS.map((f) => [f.key, f]));
  // S3.3 inspection options keep detailed explanations and ranges in the new page.
  for (const key of ['inspectMode', 'inspectFps', 'inspectMaxFrames', 'inspectMaxSheets', 'inspectStaticSec',
    'inspectMotionFloor', 'inspectMotionEquivSec', 'inspectPeakAbs', 'inspectPeakHalfWindowSec', 'inspectFillFloor']) {
    assert.ok(byKey[key], 'page must expose ' + key);
    assert.ok(byKey[key].description.length >= 100, key + ' needs a detailed explanation');
    assert.match(byKey[key].description, /默认/);
  }
  assert.equal(byKey.inspectMode.kind, 'select');
  assert.deepEqual(byKey.inspectMode.options.map((o) => o.value), ['adaptive', 'uniform']);
  assert.deepEqual([byKey.inspectFps.min, byKey.inspectFps.max, byKey.inspectFps.step], [0.25, 8, 0.25]);
  assert.deepEqual([byKey.inspectMaxFrames.min, byKey.inspectMaxFrames.max], [1, 48]);
  assert.deepEqual([byKey.inspectMaxSheets.min, byKey.inspectMaxSheets.max], [1, 3]);
  assert.deepEqual([byKey.inspectStaticSec.min, byKey.inspectStaticSec.max], [1, 10]);
  assert.equal(byKey.inspectMotionFloor.group, 'inspectAdvanced');
  assert.match(byKey.inspectFillFloor.description, /通常保持默认/);
  assert.ok(byKey.inspectFps.description.includes('最快采样密度上限'));
  assert.ok(byKey.inspectMode.description.includes('静态画面约每 2 秒一帧'));
  // 0.16.0: wait mode is the active switch; waitMs is only a fixed-mode cap and no longer truncates auto.
  assert.equal(byKey.waitMode.kind, 'select');
  assert.deepEqual(byKey.waitMode.options.map((o) => o.value), ['auto', 'fixed']);
  assert.equal(byKey.waitMs.max, 840000);
  assert.match(byKey.waitMs.description, /waitMode=fixed/);
  assert.match(byKey.waitMode.description, /auto/);
  // S3.4/S3.5 coarse options keep their defaults/ranges (budget raised to 2400000 / 1900 in 0.8.0).
  assert.deepEqual([byKey.coarseFloorSec.min, byKey.coarseFloorSec.max, byKey.coarseFloorSec.step], [0, 30, 1]);
  assert.match(byKey.coarseFloorSec.description, /默认 5/);
  assert.match(byKey.coarseFloorSec.description, /0 = 关闭/);
  assert.ok(byKey.maxSheets.description.includes('15 格'));
  assert.equal(byKey.maxSheets.max, 4);
  assert.ok(byKey.integralSeconds.description.includes('不再按时长拉长'));
  assert.match(byKey.budget.description, /2400000/);
  assert.match(byKey.budget.description, /1302×1221/);
  assert.match(byKey.maxCanvasSide.description, /1900/);
  assert.equal(byKey.durationTiers, undefined);
  assert.equal(byKey.maxFrames, undefined);
  assert.equal(byKey.strategy, undefined);
  // S4.1 audio settings are exposed with bounds and explanations.
  assert.equal(byKey.audioEngine.kind, 'select');
  assert.deepEqual(byKey.audioEngine.options.map((o) => o.value), ['sensevoice', 'paraformer']);
  assert.match(byKey.audioEngine.description, /默认 sensevoice/);
  assert.match(byKey.audioEngine.description, /不做说话人分离与情绪/);
  assert.deepEqual([byKey.audioMaxThreads.min, byKey.audioMaxThreads.max], [1, 32]);
  assert.deepEqual([byKey.audioChunkMaxSeconds.min, byKey.audioChunkMaxSeconds.max], [10, 60]);
  assert.deepEqual([byKey.audioVadThreshold.min, byKey.audioVadThreshold.max], [0.05, 0.95]);
  assert.deepEqual([byKey.audioVadMinSilenceSec.min, byKey.audioVadMinSilenceSec.max], [0.1, 2]);
  assert.deepEqual([byKey.audioVadMinSpeechSec.min, byKey.audioVadMinSpeechSec.max], [0.05, 1]);
  assert.deepEqual([byKey.audioVadMaxSpeechSec.min, byKey.audioVadMaxSpeechSec.max], [5, 60]);
  // Infrastructure used to live only in cordis.patch.yml; now it is visible in the page's advanced group.
  for (const key of ['outputRoot', 'audioDataRoot', 'audioModelOrigins', 'ffmpegPath', 'ffprobePath', 'browserCdpPort', 'browserProfileDir', 'browserPath', 'useAurabotBrowser', 'maxDownloadBytes', 'downloadTimeoutMs']) {
    assert.ok(byKey[key], 'infrastructure field ' + key + ' must be exposed');
    assert.equal(byKey[key].group, 'advanced');
  }
  for (const g of ['audio', 'advanced', 'coarse', 'inspectPolicy', 'inspectLayout']) assert.ok(mod.GROUPS.some((x) => x[0] === g));
  assert.match(mod.GROUPS.find((x) => x[0] === 'advanced')[1], /自动重载/);
  // S4.3: five banner sections; audio parse is the default home; the old settings groups split across video/audio/advanced.
  assert.deepEqual(mod.TABS.map((t) => t[1]), ['音频解析', '视频', '音频', '模型管理', '高级设置']);
  assert.equal(mod.DEFAULT_TAB, 'audio-parse');
  const mapped = [...mod.SECTION_GROUPS.video, ...mod.SECTION_GROUPS.audio, ...mod.SECTION_GROUPS.advanced];
  // T2: the cloud group is configured from the model-management page, not the settings sections.
  assert.deepEqual([...mapped].sort(), mod.GROUPS.map((g) => g[0]).filter((g) => g !== 'cloud').sort());
  assert.ok(mod.GROUPS.some((x) => x[0] === 'cloud'), 'cloud group is declared for the model page');
  assert.equal(new Set(mapped).size, mapped.length, 'each settings group appears in exactly one section');
  assert.match(byKey.outputRoot.description, /results/);
  assert.match(byKey.outputRoot.description, /inspect-N/);
  assert.match(byKey.outputRoot.description, /run\.log/);
  assert.match(byKey.audioDataRoot.description, /models\/visual/);
  assert.match(byKey.audioDataRoot.description, /视觉/);
  // T2: five cloud providers have explicit settings; cloud ASR is off by default and only opt-in.
  for (const key of ['cloudAsrEnabled', 'cloudEngine', 'cloudOpenaiBaseUrl', 'cloudOpenaiModel', 'cloudDashscopeBaseUrl', 'cloudDashscopeModel', 'cloudVolcengineBaseUrl', 'cloudTencentBaseUrl', 'cloudTencentEngineType', 'cloudXfyunBaseUrl', 'cloudXfyunLanguage', 'cloudPollSeconds']) {
    assert.ok(byKey[key], 'cloud setting ' + key + ' must be exposed');
    assert.equal(byKey[key].group, 'cloud');
  }
  assert.equal(byKey.cloudAsrEnabled.kind, 'boolean');
  assert.equal(byKey.cloudEngine.kind, 'select');
  assert.deepEqual(byKey.cloudEngine.options.map((o) => o.value), ['', 'dashscope', 'tencent', 'xfyun', 'volcengine', 'openai']);
  assert.match(byKey.cloudAsrEnabled.description, /默认关闭/);
  assert.match(byKey.cloudAsrEnabled.description, /显式/);
  const srcClient = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(srcClient, /function ModelsView\(props\)/);
  assert.match(srcClient, /\.avu-subtabs/);
  assert.match(srcClient, /\.avu-engine-card/);
  assert.match(srcClient, /\.avu-cloud-field/);
  assert.match(srcClient, /本地引擎/);
  assert.match(srcClient, /云端引擎/);
  assert.match(srcClient, /启用并设为当前云端引擎/);
  assert.match(srcClient, /切回本地/);
  assert.match(srcClient, /更改目录/);
  assert.equal(DEFAULTS.cloudAsrEnabled, false);
  assert.equal(DEFAULTS.cloudEngine, '');
  // T3: old-artifact cleanup is on by default, retention is customizable, and both are live.
  for (const key of ['artifactCleanupEnabled', 'artifactCleanupRetentionDays']) {
    assert.ok(byKey[key], 'cleanup setting ' + key + ' must be exposed');
    assert.equal(byKey[key].group, 'cleanup');
  }
  assert.equal(byKey.artifactCleanupEnabled.kind, 'boolean');
  assert.equal(byKey.artifactCleanupRetentionDays.kind, 'number');
  assert.deepEqual([byKey.artifactCleanupRetentionDays.min, byKey.artifactCleanupRetentionDays.max, byKey.artifactCleanupRetentionDays.step], [1, 365, 1]);
  assert.equal(DEFAULTS.artifactCleanupEnabled, true);
  assert.equal(DEFAULTS.artifactCleanupRetentionDays, 3);
  assert.match(byKey.artifactCleanupEnabled.description, /默认开启/);
  assert.match(byKey.artifactCleanupEnabled.description, /3 天/);
  assert.match(byKey.artifactCleanupRetentionDays.description, /默认 3/);
  assert.match(byKey.artifactCleanupRetentionDays.description, /1–365/);
  assert.ok(mod.GROUPS.some((x) => x[0] === 'cleanup'), 'cleanup group is declared');
  assert.ok(mod.SECTION_GROUPS.advanced.includes('cleanup'), 'cleanup appears in the advanced settings section');
  assert.equal(mod.SECTION_GROUPS.cloud, undefined, 'cloud settings stay on the model page');
});
