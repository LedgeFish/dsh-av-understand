// dsh-av-understand (avu) — Host plugin entry. Registers exactly three tools.
// 0.4.0 contract: avu only extracts and returns images/time maps. Descriptions, inspect choices and answers belong to the calling model.
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JobManager } from './src/jobs.js';
import { runCoarse } from './src/analyze.js';
import { runInspect } from './src/inspect.js';
import { resolveJobSource } from './src/resolve.js';
import { serviceOf } from './src/runtime.js';
import { Config as configSchema, DEFAULTS, DEFAULT_OUTPUT_ROOT, readConfig } from './src/config.js';
import { coarseText, coarseImagesOf, inspectText } from './src/present.js';
import { createAudioRuntime } from './src/audio.js';
import { registerSettingsRoutes } from './src/settingsRoutes.js';
import { createCloudSecrets } from './src/cloudAsr.js';
import { createArtifactCleanupController } from './src/artifactCleanup.js';

const PLUGIN_VERSION = (() => { try { return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version; } catch { return ''; } })();

export const name = 'dsh-av-understand';
export const inject = ['tools', 'webServer', 'configEditor', 'credentials'];
export const Config = configSchema;

function tool(def) {
  return {
    name: def.name, description: def.description, parameters: def.parameters,
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => {
      const blocks = [{ type: 'text', text: String(value?.text ?? '') }];
      for (const ref of value?.images || []) blocks.push({ type: 'image', attachment: ref });
      return blocks;
    } },
    async execute(args, exec) {
      // The tool bridge requires lossless JSON: strip undefined / non-JSON fields before returning.
      const value = await def.execute(args, exec);
      return JSON.parse(JSON.stringify(value));
    },
    ...(def.timeoutMs ? { timeoutMs: def.timeoutMs } : {}),
    ...(def.isConcurrencySafe ? { isConcurrencySafe: def.isConcurrencySafe } : {}),
  };
}

async function attachCoarseImages(ctx, job) {
  if (job.coarseImagesDelivered) return { images: [], note: '粗看图片已在此前结果中回传过；本次不重复附图，完整时间轴与图号映射仍返回。' };
  const manifest = coarseImagesOf(job.timeline);
  if (!manifest.length) return { images: [], note: '' };
  const att = serviceOf(ctx, 'attachments');
  if (!att || typeof att.saveImage !== 'function') return { images: [], note: '宿主没有 attachments 服务，图片无法附图；已落盘到产物目录。' };
  try {
    const refs = [];
    for (const img of manifest) {
      const data = await readFile(join(job.dir, img.file));
      refs.push(await att.saveImage.call(att, {
        data, mediaType: 'image/png',
        name: `avu-${job.id}-image-${img.imageIndex}-${img.role === 'sheet' ? `sheet-${img.sheet}` : img.role}.png`,
      }));
    }
    job.coarseImagesDelivered = true;
    return { images: refs, note: '' };
  } catch (e) {
    // Never return a partial ordered list: that would shift the 1-based image numbers in the text.
    return { images: [], note: `图片附图失败（文件已落盘；未部分回传以免图号错位）：${String(e?.message ?? e).slice(0, 200)}` };
  }
}

async function renderCoarse(ctx, job, manager) {
  const pending = job.status === 'queued' || job.status === 'running';
  let text = coarseText(job, pending);
  let images = [];
  if (!pending && (job.status === 'coarse_ready' || job.status === 'deep_ready')) {
    try {
      const a = await attachCoarseImages(ctx, job);
      images = a.images;
      if (a.note) text += `\n${a.note}`;
      if (images.length) await manager.persist(job).catch(() => {});
    } catch (e) { text += `\n图片附图失败（文件已落盘）：${String(e?.message ?? e).slice(0, 200)}`; }
  }
  return {
    jobId: job.id, status: job.status, stage: job.stage,
    ...(job.failedStage ? { failedStage: job.failedStage } : {}),
    ...(job.failureCode ? { failureCode: job.failureCode } : {}),
    ...(job.retryable ? { retryable: true } : {}),
    ...(job.hint ? { hint: job.hint } : {}),
    ...(job.reason ? { reason: job.reason } : {}),
    // 0.13.0: detailed timeline is not returned to the model; it stays in <artifactDir>/timeline.json.
    ...(job.dir ? { artifactDir: job.dir } : {}),
    text, images,
  };
}

function waitSettled(job, ms) {
  return new Promise((resolveWait) => {
    const deadline = Date.now() + Math.max(0, ms);
    const tick = () => {
      if (job.status === 'coarse_ready' || job.status === 'deep_ready' || job.status === 'audio_ready' || job.status === 'failed') return resolveWait();
      if (Date.now() >= deadline) return resolveWait();
      setTimeout(tick, 120);
    };
    tick();
  });
}

export async function apply(ctx, rawConfig = {}) {
  const initial = readConfig(rawConfig);
  const outputRoot = initial.outputRoot || process.env.AVU_OUTPUT_ROOT || DEFAULT_OUTPUT_ROOT;
  const logger = (m) => { try { ctx.logger?.info?.(m); } catch { /* ignore */ } };
  const manager = new JobManager({ outputRoot, logger });
  await manager.init();
  // S4.1: one shared local ASR worker (vendored voice-to-text core) for this plugin instance.
  const audioRuntime = createAudioRuntime({ log: logger });
  // T2: cloud ASR credentials live only in DSH's credentials seam, scoped to dsh-av-understand/<provider>.
  const cloudSecrets = createCloudSecrets(ctx.credentials);
  manager.onJob = async (job, { signal } = {}) => {
    const config = readConfig(rawConfig);
    if (job.inputKind === 'url') await resolveJobSource(job, { config, manager });
    return runCoarse(job, { ctx, config, manager, audio: audioRuntime, cloudSecrets, signal });
  };
  // S4.2: sidebar settings page backend (config + audio model management).
  // T3: cleanup settings are live; saving them triggers one scan. The controller is created right after the
  // routes so it can reuse the route's model-download busy check.
  let cleanup = null;
  const settingsApi = registerSettingsRoutes(ctx, {
    getConfig: () => readConfig(rawConfig), manager, audioRuntime, cloudSecrets, version: PLUGIN_VERSION,
    log: (m) => logger(`[avu settings] ${m}`),
    onConfigSaved: (keys) => {
      if (cleanup && keys.some((k) => k === 'artifactCleanupEnabled' || k === 'artifactCleanupRetentionDays')) void cleanup.runNow('config');
    },
  });
  cleanup = createArtifactCleanupController({
    getConfig: () => readConfig(rawConfig), manager, audioRuntime,
    isModelDownloading: settingsApi?.isDownloading,
    log: (m) => logger(`[avu cleanup] ${m}`),
  });

  const analyze = tool({
    name: 'av_analyze',
    description: "提交一个视频并开始粗看：input 可以是本地视频文件路径，也可以是抖音/B站视频分享链接或分享文案（插件内部解析短链、取源并下载为本地文件，再走与本地视频相同的粗看管线）。插件只做本地抽帧、切镜、拼图，不调用视觉模型、不生成画面描述或回答。**模型收到的结果尽量精简**：粗看完成只返回 jobId、粗看拼图（链接任务若有平台封面，则排在最前、非视频帧）、必要的警告（如缺模型回退/转写失败），以及产物 timeline.json 的路径提示；传 audio:true 或纯音频时还返回句级音频台词。完整时间轴、切点、帧号映射、预算等详细数据只写入产物 timeline.json，不直接返回（提示：只看画面理解视频无需阅读该文件）。返回图片按“平台封面（若有，非视频帧）→ 粗看拼图”排序；拼图是 3×5 均匀网格（默认最多 4 张 → 60 格），粗看统一编号 frameNo 等细节见 timeline.json。等待超时返回 pending，用 av_status 续查；需要更密更高清的画面时用 av_inspect。S4.1 起支持音频：本地纯音频文件（mp3/wav/m4a 等）可直接作为 input，只转写不抽帧（状态 audio_ready）；视频可传 audio:true，在粗看后追加音频台词（转写失败只警告，不丢弃已完成粗看）。转写不生成回答，不做说话人分离/情绪识别。",
    parameters: {
      type: 'object',
      properties: {
        input: { type: 'string', description: '本地视频或纯音频文件的路径（绝对路径最稳妥），或抖音/B站视频链接、包含链接的分享文案（如 https://v.douyin.com/... 或 https://www.bilibili.com/video/BV...）。本地纯音频（mp3/wav/m4a/aac/flac/ogg/opus 等）自动走转写，不抽帧。' },
        audio: { type: 'boolean', description: '可选。视频任务传 true 时，在粗看完成后追加音频转写（timeline.transcript：引擎/语言/文本/句级时间戳；含词级时间戳的完整 transcript.json 落在产物目录）。默认 false（纯画面、最省时）。纯音频任务无需传。转写失败不会丢弃已完成的粗看画面。' },
      },
      required: ['input'],
    },
    timeoutMs: 300000,
    async execute(args) {
      const config = readConfig(rawConfig);
      const job = await manager.submit(args?.input, { audio: args?.audio === true });
      await waitSettled(job, Number(config.waitMs) || DEFAULTS.waitMs);
      return await renderCoarse(ctx, job, manager);
    },
  });

  const status = tool({
    name: 'av_status',
    description: '续查 av_analyze 提交的任务：返回当前阶段；完成时返回精简结果（jobId、图片与音频台词，若有；拼图只在该任务首次成功回传时附带，不重复附图，并提示产物 timeline.json 路径），失败时返回 failedStage、failureCode、原因与建议。完整时间轴等详细数据在产物 timeline.json，不直接返回。不是独立粗看入口。',
    parameters: { type: 'object', properties: { jobId: { type: 'string', description: 'av_analyze 返回的 jobId。' } }, required: ['jobId'] },
    timeoutMs: 15000,
    isConcurrencySafe() { return true; },
    async execute(args) {
      const job = manager.get(args?.jobId);
      return await renderCoarse(ctx, job, manager);
    },
  });

  const inspect = tool({
    name: 'av_inspect',
    description: '模型点名精看：给定 jobId 和要看的范围/时刻与问题，插件只抽取该范围的放大帧并追加到 deepViews，不覆盖粗看；插件不调用视觉模型、不生成 answer，请直接观看返回的放大图片自行回答。两种用法：① 区间 {jobId, from, to, question}：默认 mode=adaptive（自适应）——对窗口扫描画面变化，静态区约每 inspectStaticSec 秒（默认 2s）一帧，动作/变化区加密，并优先保留高分尖峰；fps 是“最快采样密度上限”（默认 4、范围 0.25–8，相邻取样最小间隔 1/fps），不是每 1/fps 秒必取；maxFrames 是总帧数上限（默认 12；adaptive 1–48，超限优先保留尖峰/运动点）；可传 maxSheets 1–3 把总帧数按时间顺序尽量均分到多张更大格的拼图（不增加总帧数上限）。② 精确时刻 {jobId, times:[秒…], question}：1–48 个绝对秒（0≤t<视频时长），内部升序排序并去掉间隔 <0.05s 的重复点；不扫描、不插值，直接按点取帧；range 取最小/最大请求点，mode=times；times 与 from/to/fps 互斥，同时传入会明确报错且不抽帧/不写 deepView。mode=uniform 是旧的固定等间隔回滚档（不扫描、行为同 0.5.0，fps 上限同样 8）。每任务精看次数默认取配置 maxInspectsPerJob（0=不限），可由 maxInspects 临时覆盖（0=不限，正整数=累计上限）；超限在参数校验/抽帧之前拒绝，无副作用。所有参数临时覆盖不写回配置。**返回同样精简**：只返回 jobId、本次放大的拼图与必要提示（如附图失败），详细帧号/时间映射在产物 timeline.json。',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: '已完成粗看（coarse_ready/deep_ready）的 jobId。' },
        from: { type: 'number', description: '区间模式起点（秒），>= 0；与 to 配对使用。未传 times 时 from/to 必填；与 times 同时传入会明确报错。' },
        to: { type: 'number', description: '区间模式终点（秒），必须大于 from 且不超过视频时长；窗口长度 to-from 至少 0.2s，更短请求会被明确拒绝并提示可用区间。' },
        question: { type: 'string', description: '要回答的具体问题或关注点（必填），例如“这段打戏的动作如何变化？谁占了上风？”。仅作为关注点记录，插件不回答。' },
        mode: { type: 'string', enum: ['adaptive', 'uniform'], description: '可选抽样模式：adaptive（缺省取配置 inspectMode，默认自适应：静态约 2s 一帧、动作区加密、尖峰必取）；uniform（旧的固定等间隔回滚档，不扫描、不重排，行为同 0.5.0，fps 上限同样为 8）。不传时取配置；仅本次生效、不写回配置。times 模式下固定为 times，不能传 uniform。' },
        times: { type: 'array', items: { type: 'number' }, description: '可选：精确时间点数组（绝对秒，1–48 个，每个 0 ≤ t < duration）。内部升序排序并去除间隔 <0.05s 的重复点（保留较早者）；不扫描、不插值，直接按点取帧，range={from:min(times),to:max(times)}、mode=times；frameAt 为源帧对齐后的实际时刻（偏差 ≤ 1/源fps）。空数组、超 48 点、非数字、负数、≥时长、与 from/to/fps 同时传入都会明确中文报错且无副作用。与 maxFrames 无关（48 点是独立上限）。' },
        fps: { type: 'number', description: '可选帧率（帧/秒），缺省取配置 inspectFps（默认 4），范围 0.25–8（超出按上下限夹取）。adaptive 下是“最快采样密度上限”，决定相邻取样最小间隔 1/fps，静态时实际更稀（约 inspectStaticSec 秒一帧）；uniform 下仍是均匀帧率（每 1/fps 秒一格）；times 模式下不能传（与 times 互斥）。' },
        maxFrames: { type: 'number', description: '可选单次精看总帧数上限，缺省取配置 inspectMaxFrames（默认 12）。adaptive 允许 1–48（超限优先保留 peak/motion，先裁 fill/base）；uniform 仍为 4–48；times 模式不使用本项。范围外按上下限夹取。' },
        maxSheets: { type: 'number', description: '可选单次精看最多几张放大拼图，缺省取配置 inspectMaxSheets（默认 1）；必须是 1–3 的整数（0/4 被明确拒绝）。总帧数按时间顺序尽量均分到 min(maxSheets,总帧数) 张，每张 cell 从 1 起、sheet 全局 1 起；只让单格更大更清晰，不增加总帧数上限。' },
        maxInspects: { type: 'number', description: '可选：本次临时覆盖该任务的累计精看次数上限（0 = 不限，正整数 = 累计最多几次）。省略时用插件配置 maxInspectsPerJob（默认 0 = 不限）。仅在用户明确要求更多次精看时填写。' },
      },
      required: ['jobId', 'question'],
    },
    timeoutMs: 300000,
    async execute(args) {
      const config = readConfig(rawConfig);
      const job = manager.get(args?.jobId);
      if (job.status === 'audio_ready' || job.timeline?.status === 'audio_ready' || (job.timeline && !job.timeline.video)) {
        throw new Error(`任务 ${job.id} 是纯音频任务（没有画面，不能 av_inspect）；转写结果请用 av_status({jobId}) 的 timeline.transcript 查看。`);
      }
      const { view, sheetBuffers, inspectLimit } = await runInspect(job, args || {}, { config, manager });
      const refs = [];
      let imageNote = '';
      const att = serviceOf(ctx, 'attachments');
      if (!att || typeof att.saveImage !== 'function') {
        imageNote = '宿主没有 attachments 服务，放大拼图无法附图；已落盘到产物目录。';
      } else {
        try {
          for (let i = 0; i < sheetBuffers.length; i += 1) {
            refs.push(await att.saveImage.call(att, { data: sheetBuffers[i], mediaType: 'image/png', name: `avu-${job.id}-${view.id}-sheet-${i + 1}.png` }));
          }
        } catch (e) {
          refs.length = 0;
          imageNote = `放大拼图附图失败（文件已落盘；未部分回传以免图号错位）：${String(e?.message ?? e).slice(0, 200)}`;
        }
      }
      const text = inspectText(job, view, { imageNote, inspectLimit });
      // 0.13.0: only the image blocks + a short text/pointer are model-facing; details stay in timeline.json.
      return { jobId: job.id, status: job.status, stage: job.stage, artifactDir: job.dir, text, images: refs };
    },
  });

  const disposers = [ctx.tools.register(analyze), ctx.tools.register(status), ctx.tools.register(inspect)];
  // T3: one startup scan + hourly scans; the timer is unreffed and cleared on plugin unload.
  cleanup.start();
  return () => {
    try { cleanup.stop(); } catch { /* ignore */ }
    for (const d of disposers.reverse()) { try { d?.(); } catch { /* ignore */ } }
    // Stop the audio worker (native models hold memory) when the plugin is unloaded.
    void audioRuntime.dispose().catch(() => {});
  };
}