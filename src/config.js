// Shared configuration schema and live reads for dsh-av-understand (avu).
// Values marked volatile are editable from the sidebar visualization settings page without a plugin restart.
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLOUD_CONFIG_DEFAULTS } from './cloudAsr.js';

/** Default artifact root: <plugin directory>/results (0.11.0). */
export const DEFAULT_OUTPUT_ROOT = fileURLToPath(new URL('../results', import.meta.url));

export const DEFAULTS = {
  outputRoot: DEFAULT_OUTPUT_ROOT,
  artifactCleanupEnabled: true,
  artifactCleanupRetentionDays: 3,
  // 0.16.0: auto = dynamic budget by media duration (waitMs is ignored); fixed = legacy waitMs cap.
  waitMode: 'auto',
  waitMs: 150000,
  fetchHotComments: false,
  budget: 2400000,
  maxSheets: 4,
  coarseFloorSec: 5,
  // 0.17.0: 'ratio' (default) keeps the historical 0.4 LNN takeover gate; 'off'/'force' are explicit opt-ins.
  lnnPolicy: 'ratio',
  integralSeconds: 6,
  maxCanvasSide: 1900,
  inspectMode: 'adaptive',
  inspectFps: 4,
  inspectMaxFrames: 12,
  inspectMaxSheets: 1,
  inspectStaticSec: 2,
  inspectMotionFloor: 5,
  inspectMotionEquivSec: 0.75,
  inspectPeakAbs: 15,
  inspectPeakHalfWindowSec: 0.2,
  inspectFillFloor: 10,
  inspectStrategy: 'full',
  inspectBudget: 1200000,
  inspectMaxCanvasSide: 1300,
  maxInspectsPerJob: 0,
  // S4.1 audio transcription (local, Paraformer / SenseVoice; no diarization yet).
  audioEngine: 'sensevoice',
  audioMaxThreads: 4,
  audioChunkMaxSeconds: 30,
  audioVadThreshold: 0.5,
  audioVadMinSilenceSec: 0.5,
  audioVadMinSpeechSec: 0.25,
  audioVadMaxSpeechSec: 15,
  audioModelOrigins: '',
  ...CLOUD_CONFIG_DEFAULTS,
};

async function loadHostModule(name) {
  try { return await import(name); } catch { /* linked local bundles cannot see the profile's node_modules directly */ }
  const bases = [];
  const home = process.env.DSH_HOME || homedir();
  if (home && existsSync(join(home, 'profiles'))) {
    for (const profile of readdirSync(join(home, 'profiles'))) bases.push(join(home, 'profiles', profile));
  }
  for (const start of [process.argv[1], process.execPath, process.cwd()]) {
    let dir = start ? dirname(start) : null;
    for (let i = 0; dir && i < 8; i += 1, dir = dirname(dir)) bases.push(dir);
  }
  for (const base of bases) {
    try {
      const resolved = createRequire(join(base, 'noop.js')).resolve(name);
      return await import(pathToFileURL(resolved).href);
    } catch { /* try next candidate */ }
  }
  return null;
}

const schemaModule = await loadHostModule('@deepseek-ai/schemastery');
const z = schemaModule ? (schemaModule.default ?? schemaModule) : null;
const live = (schema) => (typeof schema.volatile === 'function' ? schema.volatile() : schema);
const STRATEGIES = ['standard', 'auto', 'compact', 'native', 'skim', 'full', 'brief'];

const schema = {};
if (z) {
  Object.assign(schema, {
    waitMode: live(z.union(['auto', 'fixed']).default(DEFAULTS.waitMode).description('av_analyze/av_status 的等待模式（默认 auto）。auto=按视频时长动态等待（约 2× 实测解析时间；≤30s/30s–3min 最短 60 秒，3–10min 120 秒，10min 以上/未知时长保守回退 5–10 分钟）；fixed=使用 waitMs 作为固定上限。旧配置单独写 waitMs 而没写 waitMode 时不再截断动态等待，只作为兼容提示。')),
    waitMs: live(z.number().min(1000).max(840000).step(1000).default(DEFAULTS.waitMs).description('仅当 waitMode=fixed 时生效的固定等待上限（毫秒，1000–840000）；超时返回 pending 和 jobId，任务继续，由 av_status 续查。默认 waitMode=auto 时本项不生效（自动按视频时长动态等待），因此旧 profile 的 waitMs=15000 不会把动态等待截成 15 秒。')),
    fetchHotComments: live(z.boolean().default(DEFAULTS.fetchHotComments).description('链接任务是否额外请求平台热评；默认 false（关闭）。关闭时不请求评论接口，metadata 不含热评相关字段。')),
    maxInspectsPerJob: live(z.number().min(0).max(10000).step(1).default(DEFAULTS.maxInspectsPerJob).description('每个视频任务默认可精看的次数：0 = 不限制，正整数 = 上限。用户明确要求更多次时，模型可在 av_inspect 传 maxInspects 临时覆盖。')),
    inspectMode: live(z.union(['adaptive', 'uniform'].map((s) => z.const(s))).default(DEFAULTS.inspectMode).description('精看抽帧模式，默认 adaptive（按画面变化自适应）：静态画面约每 2 秒一帧（由 inspectStaticSec 决定），动作/变化区自动加密，并优先保留高分尖峰时刻；uniform 是旧的固定等间隔回滚档，不扫描画面、行为与 0.5.0 一致，只在想完全复现旧版或排查问题时选它。调 strategy/阈值都不需要改本项；av_inspect 可临时传 mode 覆盖，不写回配置。')),
    inspectFps: live(z.number().min(0.25).max(8).step(0.25).default(DEFAULTS.inspectFps).description('精看的默认帧率（帧/秒），默认 4，范围 0.25–8。adaptive（默认）下它是“最快采样密度上限”：相邻取样最小间隔 = 1/fps，动作再快也不会比它更密，但静态画面实际按 inspectStaticSec（默认 2 秒）更稀地抽帧；uniform 下仍是旧的均匀帧率语义（每 1/fps 秒均匀取样）。调大→动作区允许更密、更容易抓到快速中间态，但总帧数仍受 inspectMaxFrames 限制，看图开销随帧数增长；调小→动作区最大密度变低、更省帧，但可能漏掉 0.25 秒内的快动作，静态底网仍是 2 秒一帧。只有觉得动作区还不够密/太费图、或想回滚旧均匀档时才改；它与 inspectMaxFrames（总帧数上限）、inspectStaticSec（静态底网）、inspectMotionEquivSec（运动积分密度）互相影响。')),
    inspectMaxFrames: live(z.number().min(1).max(48).step(1).default(DEFAULTS.inspectMaxFrames).description('单次精看默认最多返回多少格（总帧数上限），默认 12。adaptive 模式允许 1–48：超限时优先保留尖峰（peak）和运动（motion）点，先裁补位/底网点；uniform 回滚档仍按 4–48 处理（配置小于 4 时按 4）。调大→能看到更多中间态、动作区更密，但单次看图更贵（与 inspectMaxSheets 无关，图片张数不会抬高这个总上限）；调小→更省图。只有用户明确要求多看动作细节或只要 1 帧时才临时在 av_inspect 传 maxFrames 覆盖（不写回配置）；它与 inspectFps（最大密度）、inspectStaticSec、inspectMaxSheets（怎么分成多张）互相影响。')),
    inspectMaxSheets: live(z.number().min(1).max(3).step(1).default(DEFAULTS.inspectMaxSheets).description('单次精看最多返回几张放大拼图，默认 1，范围 1–3（工具参数 maxSheets 同样只能 1–3，0/4 会被明确拒绝）。总帧数不变时，多张会把总帧数按时间顺序尽量均分（例如 24 帧→2 张各 12 格、48 帧→3 张各 16 格），每格更大更清晰，但不增加总帧数上限 inspectMaxFrames，也不会多抽帧。调大→单格更清楚、看图张数/开销增加；调小→更紧凑省图但格子更小。只在帧数多或画面文字/细节看不清时临时在 av_inspect 传 maxSheets，或把默认值改大；它不改变去重/阈值，只改变排版分张。')),
    inspectStaticSec: live(z.number().min(1).max(10).step(0.5).default(DEFAULTS.inspectStaticSec).description('adaptive 模式的静态底网间隔（秒），默认 2，范围 1–10：无论画面多静，每约这么多秒至少保留一帧（在窗口内等距取中点，如 0–3 秒→0.75/2.25 秒）。调小→静态区也会多抽、时间分辨率更高但更费图（同时受 inspectMaxFrames 上限约束）；调大→更省图，但可能漏掉静态区内的细小变化（如字幕翻页、表情微动）。只在需要“静态也看更细”或想更省图时改；uniform 模式不使用本项。它与 inspectFps（最快密度上限）、inspectMaxFrames、inspectPeakAbs/fillFloor（静态高分是否另取）互相影响。')),
    inspectMotionFloor: live(z.number().min(0).max(100).step(0.5).default(DEFAULTS.inspectMotionFloor).description('【自适应进阶阈值，通常保持默认，仅在想更敏感/更省图时调整】变化量积分去噪地板（score，0–100，默认 5）：每帧只有超过它的那部分分数才计入运动积分，用来压掉静态画面里 0–6 分的轻微晃动/压缩噪声。调高→更不敏感、动作区更稀更省图，但慢速连续运动可能不触发积分；调低→更敏感、更容易触发运动点，但静态噪声可能带来多余帧。只在确认静态画面被误抽或慢动作漏抽时微调；它与 inspectMotionEquivSec（积分阈值）、inspectPeakAbs/inspectFillFloor（尖峰/补位门槛）、inspectFps 互相影响。')),
    inspectMotionEquivSec: live(z.number().min(0.1).max(5).step(0.05).default(DEFAULTS.inspectMotionEquivSec).description('【自适应进阶阈值，通常保持默认】变化量积分阈值等价秒数（默认 0.75，范围 0.1–5）：运动积分阈值 T = 4 × 30 × 本值（分数·帧），积分每满 T 且距上一个运动点至少 1/fps 就取一个 motion 点。调低→动作区更密、更容易出现运动点（更费图）；调高→动作区更稀、更省图，但可能漏掉连续变化。只在觉得连续动作区抽得太少/太多时调整；它与 inspectMotionFloor（积分每帧计入多少）、inspectFps（最小间隔）、inspectMaxFrames（上限）、inspectStaticSec（底网）互相影响。')),
    inspectPeakAbs: live(z.number().min(1).max(100).step(0.5).default(DEFAULTS.inspectPeakAbs).description('【自适应进阶阈值，通常保持默认】尖峰必取的绝对分地板（score 1–100，默认 15）：在 ±inspectPeakHalfWindowSec 内是局部最大、且分数不低于本值的帧会作为高分峰按分数优先保留，确保一闪而过的动作/换页不被积分或底网漏掉。调高→更严格、小变化不再算尖峰（省帧但可能漏抓小尖峰）；调低→更容易抓到小变化，但静态噪声（实测静态最高约 6 分）或轻微晃动可能误入为尖峰。只有某些低对比素材确实漏了明显变化，或静态窗口出现误报时才改；它与 inspectPeakHalfWindowSec（局部窗口）、inspectFillFloor（补位门槛）、inspectFps（峰间距 minGap）、inspectMaxFrames 互相影响。')),
    inspectPeakHalfWindowSec: live(z.number().min(0.05).max(2).step(0.05).default(DEFAULTS.inspectPeakHalfWindowSec).description('【自适应进阶阈值，通常保持默认】尖峰局部最大窗口的半宽（秒，默认 0.2，范围 0.05–2）：某帧要在前后各 0.2 秒内分数最高才算局部最大尖峰。调小→窗口更窄、相邻近的多个高分帧更容易各自成峰（动作区可抽到更密的小峰，但可能多出重复点）；调大→只保留更稀疏的大峰（省帧但会压下邻近小峰）。只有想抓更密的小尖峰或想合并相邻峰时才改；与 inspectPeakAbs（必须达到的分数）、inspectFps（峰之间仍需 ≥1/fps）、inspectMaxFrames 互相影响。')),
    inspectFillFloor: live(z.number().min(0).max(100).step(0.5).default(DEFAULTS.inspectFillFloor).description('【自适应进阶阈值，通常保持默认】高变化补位的最低分（score 0–100，默认 10）：尖峰/底线/运动点确定后，若还有名额，就按分数从高到低补入“分数不低于本值且与已选点间隔 ≥1/fps”的帧；静态窗口分数都低于本值，所以不会补位。调低→补位更多、动作区更密（更费图，接近上限）；调高→补位更少、更省图，但低谷变化可能不被补到。只在动作区补位不足/过多、或想调整省图程度时改；与 inspectFps（最小间隔）、inspectMaxFrames（剩余名额）、inspectPeakAbs（哪些已先占位）、inspectMotionEquivSec 互相影响。')),
    lnnPolicy: live(z.union(['ratio', 'off', 'force']).default(DEFAULTS.lnnPolicy).description('LNN 场景/切点接管策略（0.17.0，默认 ratio）。ratio=保留 0.4 兜底：模型刀数不到 HSV 的 40% 就退回 HSV；off=显式禁用 LNN 接管，只用 HSV（不跑模型）；force=显式跳过 0.4 兜底，只要模型出点就接管，可能漏切，仅用于已确认素材。默认 ratio 与旧版行为一致；切换只影响之后的任务。')),
    coarseFloorSec: live(z.number().min(0).max(30).step(1).default(DEFAULTS.coarseFloorSec).description('粗看低变化时间底网（秒），默认 5，0 = 关闭，开启时范围 2–30（填 1 按 2 处理）。规则：以真切点 + 积分点 + 0/片尾为锚点，若相邻锚点之间没有任何切点/积分点且段长 > 本值，就把该长段对半分，在每一半的中点各取一帧（原中点帧被替换，净 +1 帧）。同为无切点长段时按段长从长到短优先，floor 帧排在锚点之后、高分补位之前。调小（更密）→更容易触发、补帧更多，更不容易漏掉安静长镜头里的语义，但帧数/费用增加且受该时长档 maxFrames 硬顶；调大→更省帧但长段可能只留一帧；0 = 关闭，则只在 minFrames 不足时才继续拆最长段。只看时间、不看分数，不影响 av_inspect。它与时长档 minFrames/maxFrames、maxSheets（容量）互相影响。')),
    integralSeconds: live(z.number().min(1).max(30).step(1).default(DEFAULTS.integralSeconds).description('粗看积分锚点的等价秒数（默认 6，范围 1–30）：积分阈值 T = 4 × 30 × 本值（分数·帧），画面持续变化累够 T 才在锚点里加一个积分点（假切点）。S3.4 起所有时长档统一使用本值，不再按时长拉长。调小→积分点更密、粗看更费；调大→更稀、更省。它只影响锚点（切点/积分点）的生成，不是固定等间隔抽样；低变化长段由 coarseFloorSec 兜底。')),
    maxSheets: live(z.number().min(1).max(4).step(1).default(DEFAULTS.maxSheets).description('粗看最多返回几张拼图，默认 4，范围 1–4。S3.4 起粗看用 avu 自有固定 3 列×5 行 = 15 格/张 的均匀网格（同格同尺寸、最后一张不足 15 格留白、不放大剩余格），所以有效容量 = maxSheets×15。实际帧数上限 = min(时长档 maxFrames, maxSheets×15)；若该容量小于当前时长档 minFrames（硬底线），粗看会在扫描前明确报错并提示至少需要几张，不会悄悄缩格或降低 min。调大→能容纳更多帧（默认 4 张=60 格，覆盖 >20min 档的 max 60）、张数/看图费用增加；调小→省图，但会压低有效帧数并通过上述冲突或达不到档表 max。')),
    budget: live(z.number().min(160000).max(4000000).step(20000).default(DEFAULTS.budget).description('粗看每张拼图的像素预算（默认 2400000，160000–4000000）。avu 自有 3 列×5 行均匀网格用 fitCanvas 按此预算与 maxCanvasSide 定统一格尺寸（16:9 默认约 1302×1221、单格约 433×243，0.8.0 起提高以看清字幕/细节）。调大→单格可能更清晰但看图 token 更多；调小→更省但格子可读性下降。')),
    maxCanvasSide: live(z.number().min(640).max(1920).step(10).default(DEFAULTS.maxCanvasSide).description('粗看拼图长边最大像素（默认 1900，640–1920）。与 budget 一起决定 3×5 均匀网格的统一格尺寸（默认 16:9 约 1302×1221；0.8.0 起提高以看清字幕/细节）；调大→可能更清晰但费用上升；调小→更省但格子变小。')),
    inspectStrategy: live(z.union(STRATEGIES.map((s) => z.const(s))).default(DEFAULTS.inspectStrategy).description('精看放大拼图的排版策略。')),
    inspectBudget: live(z.number().min(300000).max(6000000).step(50000).default(DEFAULTS.inspectBudget).description('精看每张放大拼图的像素预算。')),
    inspectMaxCanvasSide: live(z.number().min(640).max(1920).step(10).default(DEFAULTS.inspectMaxCanvasSide).description('精看放大拼图长边上限（像素）。')),
    // Infrastructure paths stay in cordis.patch.yml; they are not model-facing defaults.
    outputRoot: z.string().default(DEFAULTS.outputRoot).description('任务产物输出根目录；默认 <插件目录>/results。每次任务在其下新建 <名称>_<时间戳>/，内含 video/（sheet-N、inspect-N 拼图）、audio/（只有一份清洁 transcript.json：仅句级 index/text + 可选平台 chapters/summary；完整时间轴在 timeline.transcript）与根目录的 run.log、job.json、timeline.json。留空则回退到环境变量 AVU_OUTPUT_ROOT 或内置默认。在侧栏修改此目录并保存时，会把旧目录下含 job.json 或 timeline.json 的 avu 任务子目录迁移到新目录（同名冲突不覆盖；非任务目录留在原处；有任务运行/排队时拒绝修改），然后自动重载插件。'),
    browserCdpPort: z.number().min(0).max(65535).step(1).default(0),
    browserProfileDir: z.string().default(''),
    browserPath: z.string().default(''),
    useAurabotBrowser: z.boolean().default(true),
    audioDataRoot: z.string().default('').description('模型数据根目录（音频 + 视觉）：默认留空=<插件目录>，模型实际存放在其下 models/（音频模型）与 models/visual/（视觉 LNN/TRNN 权重）。可填自定义绝对路径；保存时会把旧位置的 models/ 内容（音频模型目录与 visual）迁移到新位置的 models/（同名不覆盖；非模型文件不动；有任务运行/排队、转写进行中或模型下载中会拒绝修改），随后插件自动重载。侧栏字段下会淡灰显示当前实际模型目录。'),
    // T3 (0.15.0): automatic cleanup of old avu task artifacts under the current outputRoot.
    artifactCleanupEnabled: live(z.boolean().default(DEFAULTS.artifactCleanupEnabled).description('是否自动清理旧任务产物（默认开启）。开启后插件启动、每小时以及修改清理设置保存时，会删除当前产物输出目录下「最后更新时间」早于保留天数的 avu 自建任务目录（必须含 job.json 或 timeline.json）；默认保留 3 天。只动 avu 任务目录，不碰 models、非任务目录、profile 与部署源码；运行中/排队/转写/模型下载时本轮跳过。关闭后不自动删除任何产物。')),
    artifactCleanupRetentionDays: live(z.number().min(1).max(365).step(1).default(DEFAULTS.artifactCleanupRetentionDays).description('自动清理保留天数（默认 3，范围 1–365 的整数）。删除最后更新时间早于 N 天的 avu 任务产物；任务的最近时间取 timeline.json 的 updatedAt（否则文件 mtime）与 job.json 的 updatedAt（否则 mtime）中较新者，近期精看更新过 timeline 会重新计时。调大→保留更久、占空间更多；调小→更早清理、可能删掉还想看的旧任务。只作用于当前 outputRoot 顶层含 job.json 或 timeline.json 的 avu 任务目录。')),
    maxDownloadBytes: z.number().min(1).default(2 * 1024 * 1024 * 1024),
    downloadTimeoutMs: z.number().min(1000).default(10 * 60 * 1000),
    ffmpegPath: z.string().default(''),
    ffprobePath: z.string().default(''),
    // S4.1 audio: transcription + sentence timestamps only. Diarization/emotion are not part of this stage.
    audioEngine: live(z.union(['sensevoice', 'paraformer']).default(DEFAULTS.audioEngine).description('音频转写引擎（默认 sensevoice）。sensevoice=本地 SenseVoice small·int8，中/英/日/韩/粤，自带标点与数字规整，自动检测语言；paraformer=本地 Paraformer 中文（2023-09-14 int8）+ CT-Transformer 标点模型，纯中文/中英口播通常更稳。切换后首次转写会下载对应模型（SenseVoice 约 240 MB；Paraformer+标点约 310 MB）。只影响之后的转写，不重写既有 transcript；不做说话人分离与情绪识别。')),
    audioMaxThreads: live(z.number().min(1).max(32).step(1).default(DEFAULTS.audioMaxThreads).description('本地语音模型的 CPU 线程数（默认 4，1–32）。调大在核多的机器上可能更快但更占 CPU；调小更省资源、可能更慢。转写时 DSH 主进程不会被阻塞（推理在独立 worker 子进程中）。')),
    audioChunkMaxSeconds: live(z.number().min(10).max(60).step(1).default(DEFAULTS.audioChunkMaxSeconds).description('送入 ASR 的单块最长秒数（默认 30，10–60）。VAD 找出的语音段会被合并到这个上限内再识别；调大→句子上下文更完整但峰值内存/单次耗时略升；调小→更细碎、可能切断句子语义。它只影响识别分块，不改变最终句级时间戳。')),
    audioVadThreshold: live(z.number().min(0.05).max(0.95).step(0.05).default(DEFAULTS.audioVadThreshold).description('Silero VAD 的语音概率阈值（默认 0.5，0.05–0.95）。调高→更严格、更容易把轻声/噪声判成静音（可能漏掉低音量语音，省时间）；调低→更敏感、更不容易漏语音，但可能把背景音当成人声。只影响语音段检测。')),
    audioVadMinSilenceSec: live(z.number().min(0.1).max(2).step(0.05).default(DEFAULTS.audioVadMinSilenceSec).description('静音持续多久算一段语音结束（秒，默认 0.5，0.1–2）。调大→停顿更常被并进同一段、片段更少更长；调小→切得更碎、更容易在停顿处分开。只影响 VAD 分段。')),
    audioVadMinSpeechSec: live(z.number().min(0.05).max(1).step(0.05).default(DEFAULTS.audioVadMinSpeechSec).description('短于本值的语音段会被丢弃（秒，默认 0.25，0.05–1）。调大→过滤更多短促声音/噪声，但可能漏掉“嗯/对”等短应答；调小→保留更多短语音，也可能纳入噪声。只影响 VAD 分段。')),
    audioVadMaxSpeechSec: live(z.number().min(5).max(60).step(1).default(DEFAULTS.audioVadMaxSpeechSec).description('单段语音最长秒数（默认 15，5–60）；超过会被 VAD 切开。调大→长段落更完整但单段推理更久；调小→切得更密。VAD 段之后还会按 audioChunkMaxSeconds 合并成分块。')),
    audioModelOrigins: live(z.string().default('').description('音频模型下载源（高级，逗号/空格分隔的 https 地址；留空=内置顺序 modelscope → huggingface → hf-mirror）。本机首次下载若超时/证书失败，可只填 https://hf-mirror.com 重试。')),
    // T2 (0.14.0): cloud ASR (explicit opt-in; default off; credentials live in DSH's credentials seam, never here).
    cloudAsrEnabled: live(z.boolean().default(DEFAULTS.cloudAsrEnabled).description('是否启用云端 ASR（默认关闭）。默认仅在本机转写；只有你填写凭据、显式点「启用并设为当前云端引擎」后，该次音频才会发送给所选服务商。关闭后即使保留云端引擎选择也不会联网转写。')),
    cloudEngine: live(z.union(['', 'dashscope', 'tencent', 'xfyun', 'volcengine', 'openai']).default('').description('当前云端引擎（仅 cloudAsrEnabled 打开时生效）。空 = 未选择；可选 dashscope / tencent / xfyun / volcengine / openai。由「模型管理 → 云端引擎」的启用/切回本地按钮维护。')),
    cloudOpenaiBaseUrl: live(z.string().pattern(/^https:\/\/.+/).default(CLOUD_CONFIG_DEFAULTS.cloudOpenaiBaseUrl).description('OpenAI 兼容接口的 Base URL（默认 https://api.openai.com/v1，必须 https）。可填自建/第三方兼容网关；实际接口为 <Base URL>/audio/transcriptions 与连接测试用 /models。')),
    cloudOpenaiModel: live(z.string().default(CLOUD_CONFIG_DEFAULTS.cloudOpenaiModel).description('OpenAI 兼容接口使用的转写模型（默认 gpt-4o-transcribe）。模型名以 gpt-4o 开头时请求 json 响应，否则请求 verbose_json；模型不可用时由服务商返回错误。')),
    cloudDashscopeBaseUrl: live(z.string().pattern(/^https:\/\/.+/).default(CLOUD_CONFIG_DEFAULTS.cloudDashscopeBaseUrl).description('阿里云百炼（DashScope）的 Base URL（默认 https://dashscope.aliyuncs.com；可带或不带 /api/v1 后缀，插件会规范化；必须 https）。音频会先上传到阿里云临时 OSS。')),
    cloudDashscopeModel: live(z.string().default(CLOUD_CONFIG_DEFAULTS.cloudDashscopeModel).description('阿里云百炼的转写模型（默认 paraformer-v2 录音文件识别）。异步任务：提交、轮询、读取结果；临时上传策略按此模型申请。')),
    cloudVolcengineBaseUrl: live(z.string().pattern(/^https:\/\/.+/).default(CLOUD_CONFIG_DEFAULTS.cloudVolcengineBaseUrl).description('火山引擎的 Base URL（默认 https://openspeech.bytedance.com；必须 https）。使用豆包大模型录音文件识别极速版（auc_turbo）同步接口，音频以 base64 直接提交，不上传对象存储。')),
    cloudTencentBaseUrl: live(z.string().pattern(/^https:\/\/.+/).default(CLOUD_CONFIG_DEFAULTS.cloudTencentBaseUrl).description('腾讯云 ASR 的 Base URL（默认 https://asr.tencentcloudapi.com；必须 https）。调用 API 3.0 CreateRecTask / DescribeTaskStatus，SourceType=1 直接上传 base64 音频（每段小于 5MB）。')),
    cloudTencentEngineType: live(z.string().default(CLOUD_CONFIG_DEFAULTS.cloudTencentEngineType).description('腾讯云录音文件识别的 EngineModelType（默认 16k_zh；例如 16k_zh、16k_zh_en_2.0、16k_en；需账号有对应引擎额度）。')),
    cloudXfyunBaseUrl: live(z.string().pattern(/^https:\/\/.+/).default(CLOUD_CONFIG_DEFAULTS.cloudXfyunBaseUrl).description('讯飞语音的 Base URL（默认 https://office-api-ist-dx.iflyaisol.com；必须 https）。使用 /v2/upload（fileStream 二进制直接上传）与 /v2/getResult 轮询。')),
    cloudXfyunLanguage: live(z.string().default(CLOUD_CONFIG_DEFAULTS.cloudXfyunLanguage).description('讯飞语音的转写语言参数（默认 autodialect：中文及方言；也可填 autominor 或具体方言代码，以讯飞控制台/文档为准）。')),
    cloudPollSeconds: live(z.number().min(1).max(30).step(1).default(CLOUD_CONFIG_DEFAULTS.cloudPollSeconds).description('云端异步转写任务（百炼、腾讯云、讯飞）的轮询间隔（秒，默认 5，1–30）。调小→完成提示更快但请求更频繁；调大→更省请求但完成提示更慢。火山引擎极速版为同步接口，不使用本项。')),
  });
}

/** DSH validates and completes defaults through this schema; absent schemastery keeps the plugin loadable. */
export const Config = z ? z.object(schema) : undefined;

const read = (value) => (value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value);

/** Snapshot all current settings, resolving volatile refs and falling back to defaults. */
export function readConfig(rawConfig = {}) {
  const merged = { ...DEFAULTS };
  for (const [key, value] of Object.entries(rawConfig || {})) {
    const current = read(value);
    if (current !== undefined) merged[key] = current;
  }
  return merged;
}

/**
 * 0.16.0 compatibility notice: an explicit legacy waitMs in profile is not used to cap dynamic waiting
 * unless waitMode is explicitly fixed. Never silently ignore it: the plugin logs this and the settings
 * view shows it until the profile line is removed or waitMode=fixed is chosen.
 * @param {object} rawConfig the plugin's raw config (values may be volatile refs)
 * @returns {string|null}
 */
export function waitCompatibilityNotice(rawConfig = {}) {
  if (!rawConfig || typeof rawConfig !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(rawConfig, 'waitMs')) return null;
  const rawMode = read(rawConfig.waitMode);
  const mode = String(rawMode ?? 'auto').trim().toLowerCase() === 'fixed' ? 'fixed' : 'auto';
  if (mode === 'fixed') return null;
  const rawWait = read(rawConfig.waitMs);
  if (rawWait === undefined || rawWait === null) return null;
  return `检测到旧配置 waitMs=${rawWait}：0.16.0 默认 waitMode=auto，仅按视频时长动态等待；waitMs 只在 waitMode=fixed 时作为固定上限生效。当前不会用 ${rawWait} ms 截断动态等待。若想用固定上限，请在设置中把 waitMode 设为 fixed；否则可从 profile 的 cordis.patch.yml 删除 waitMs 行。`;
}
