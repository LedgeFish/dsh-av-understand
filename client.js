// dsh-av-understand sidebar settings page (S4.2): the single settings entry.
// Registers a left-sidebar entry (sidebar.panellist) and its main panel (main key "av-understand");
// the old plugin-page config card is no longer registered.
window.__ModuleLoader__.load({
  id: 'dsh-av-understand',
  factory: (require) => {
    const module = { exports: {} };
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;
    const PACKAGE = 'dsh-av-understand';
    const PANEL_ID = 'av-understand';
    const API = '/dsh-av-understand';
    const GROUPS = [
      ['source', '来源与热评'],
      ['inspectPolicy', '精看抽帧策略（adaptive 为默认）'],
      ['inspectAdvanced', '精看抽帧进阶阈值（通常保持默认，仅在想更敏感/更省图时调整）'],
      ['inspect', '精看次数与等待'],
      ['coarse', '粗看抽帧'],
      ['inspectLayout', '精看放大图'],
      ['audio', '音频转写（S4.1）'],
      ['advanced', '高级 / 基础设施（保存后插件自动重载）'],
      ['cleanup', '旧产物自动清理（保存即生效，无需重启）'],
      ['cloud', '云端 ASR（在「模型管理」→「云端引擎」配置）'],
    ];
    // S4.3 banner sections: 音频解析 is the default home page; 视频/音频/高级设置 split the old settings tab.
    const TABS = [
      ['audio-parse', '音频解析'],
      ['video', '视频'],
      ['audio', '音频'],
      ['models', '模型管理'],
      ['advanced', '高级设置'],
    ];
    const DEFAULT_TAB = 'audio-parse';
    const SECTION_GROUPS = {
      video: ['source', 'inspectPolicy', 'inspectAdvanced', 'inspect', 'coarse', 'inspectLayout'],
      audio: ['audio'],
      advanced: ['advanced', 'cleanup'],
    };
    const SECTION_NOTES = {
      video: '视频解析相关默认参数：来源与热评、粗看抽帧、精看策略/进阶阈值、精看次数与等待、精看放大图。',
      audio: '本地音频转写（ASR）与 VAD 相关默认参数。',
      advanced: '基础设施与路径设置（基础设施项保存后插件会自动重载）；下方「旧产物自动清理」保存即生效。',
    };
                const FIELDS = [{"key":"fetchHotComments","group":"source","label":"获取平台热评（默认关闭）","kind":"boolean","description":"开启后链接任务会额外请求平台热评（B站匿名 buvid3 + WBI；抖音页面内 comment/list）；默认关闭，不请求评论接口，只保留标题、简介、封面、抽帧与时间轴。"},{"key":"inspectMode","group":"inspectPolicy","label":"精看抽帧模式","kind":"select","options":[{"value":"adaptive","label":"adaptive（自适应，默认）"},{"value":"uniform","label":"uniform（旧固定等间隔，回滚用）"}],"description":"精看抽帧模式，默认 adaptive（按画面变化自适应）：静态画面约每 2 秒一帧（由 inspectStaticSec 决定），动作/变化区自动加密，并优先保留高分尖峰时刻；uniform 是旧的固定等间隔回滚档，不扫描画面、行为与 0.5.0 一致，只在想完全复现旧版或排查问题时选它。调 strategy/阈值都不需要改本项；av_inspect 可临时传 mode 覆盖，不写回配置。"},{"key":"inspectFps","group":"inspectPolicy","label":"精看默认帧率（帧/秒）","kind":"number","min":0.25,"max":8,"step":0.25,"description":"精看的默认帧率（帧/秒），默认 4，范围 0.25–8。adaptive（默认）下它是“最快采样密度上限”：相邻取样最小间隔 = 1/fps，动作再快也不会比它更密，但静态画面实际按 inspectStaticSec（默认 2 秒）更稀地抽帧；uniform 下仍是旧的均匀帧率语义（每 1/fps 秒均匀取样）。调大→动作区允许更密、更容易抓到快速中间态，但总帧数仍受 inspectMaxFrames 限制，看图开销随帧数增长；调小→动作区最大密度变低、更省帧，但可能漏掉 0.25 秒内的快动作，静态底网仍是 2 秒一帧。只有觉得动作区还不够密/太费图、或想回滚旧均匀档时才改；它与 inspectMaxFrames（总帧数上限）、inspectStaticSec（静态底网）、inspectMotionEquivSec（运动积分密度）互相影响。"},{"key":"inspectMaxFrames","group":"inspectPolicy","label":"精看默认帧数上限（总格数）","kind":"number","min":1,"max":48,"step":1,"description":"单次精看默认最多返回多少格（总帧数上限），默认 12。adaptive 模式允许 1–48：超限时优先保留尖峰（peak）和运动（motion）点，先裁补位/底网点；uniform 回滚档仍按 4–48 处理（配置小于 4 时按 4）。调大→能看到更多中间态、动作区更密，但单次看图更贵（与 inspectMaxSheets 无关，图片张数不会抬高这个总上限）；调小→更省图。只有用户明确要求多看动作细节或只要 1 帧时才临时在 av_inspect 传 maxFrames 覆盖（不写回配置）；它与 inspectFps（最大密度）、inspectStaticSec、inspectMaxSheets（怎么分成多张）互相影响。"},{"key":"inspectMaxSheets","group":"inspectPolicy","label":"单次精看最多拼图张数","kind":"number","min":1,"max":3,"step":1,"description":"单次精看最多返回几张放大拼图，默认 1，范围 1–3（工具参数 maxSheets 同样只能 1–3，0/4 会被明确拒绝）。总帧数不变时，多张会把总帧数按时间顺序尽量均分（例如 24 帧→2 张各 12 格、48 帧→3 张各 16 格），每格更大更清晰，但不增加总帧数上限 inspectMaxFrames，也不会多抽帧。调大→单格更清楚、看图张数/开销增加；调小→更紧凑省图但格子更小。只在帧数多或画面文字/细节看不清时临时在 av_inspect 传 maxSheets，或把默认值改大；它不改变去重/阈值，只改变排版分张。"},{"key":"inspectStaticSec","group":"inspectPolicy","label":"静态底网间隔（秒）","kind":"number","min":1,"max":10,"step":0.5,"description":"adaptive 模式的静态底网间隔（秒），默认 2，范围 1–10：无论画面多静，每约这么多秒至少保留一帧（在窗口内等距取中点，如 0–3 秒→0.75/2.25 秒）。调小→静态区也会多抽、时间分辨率更高但更费图（同时受 inspectMaxFrames 上限约束）；调大→更省图，但可能漏掉静态区内的细小变化（如字幕翻页、表情微动）。只在需要“静态也看更细”或想更省图时改；uniform 模式不使用本项。它与 inspectFps（最快密度上限）、inspectMaxFrames、inspectPeakAbs/fillFloor（静态高分是否另取）互相影响。"},{"key":"inspectMotionFloor","group":"inspectAdvanced","label":"运动积分去噪地板（score）","kind":"number","min":0,"max":100,"step":0.5,"description":"【通常保持默认，仅在想更敏感/更省图时调整】变化量积分去噪地板（score，0–100，默认 5）：每帧只有超过它的那部分分数才计入运动积分，用来压掉静态画面里 0–6 分的轻微晃动/压缩噪声。调高→更不敏感、动作区更稀更省图，但慢速连续运动可能不触发积分；调低→更敏感、更容易触发运动点，但静态噪声可能带来多余帧。只在确认静态画面被误抽或慢动作漏抽时微调；它与 inspectMotionEquivSec（积分阈值）、inspectPeakAbs/inspectFillFloor（尖峰/补位门槛）、inspectFps 互相影响。"},{"key":"inspectMotionEquivSec","group":"inspectAdvanced","label":"运动积分阈值等价秒数","kind":"number","min":0.1,"max":5,"step":0.05,"description":"【通常保持默认】变化量积分阈值等价秒数（默认 0.75，范围 0.1–5）：运动积分阈值 T = 4 × 30 × 本值（分数·帧），积分每满 T 且距上一个运动点至少 1/fps 就取一个 motion 点。调低→动作区更密、更容易出现运动点（更费图）；调高→动作区更稀、更省图，但可能漏掉连续变化。只在觉得连续动作区抽得太少/太多时调整；它与 inspectMotionFloor（积分每帧计入多少）、inspectFps（最小间隔）、inspectMaxFrames（上限）、inspectStaticSec（底网）互相影响。"},{"key":"inspectPeakAbs","group":"inspectAdvanced","label":"尖峰必取的最低分（score）","kind":"number","min":1,"max":100,"step":0.5,"description":"【通常保持默认】尖峰必取的绝对分地板（score 1–100，默认 15）：在 ±inspectPeakHalfWindowSec 内是局部最大、且分数不低于本值的帧会作为高分峰按分数优先保留，确保一闪而过的动作/换页不被积分或底网漏掉。调高→更严格、小变化不再算尖峰（省帧但可能漏抓小尖峰）；调低→更容易抓到小变化，但静态噪声（实测静态最高约 6 分）或轻微晃动可能误入为尖峰。只有某些低对比素材确实漏了明显变化，或静态窗口出现误报时才改；它与 inspectPeakHalfWindowSec（局部窗口）、inspectFillFloor（补位门槛）、inspectFps（峰间距 minGap）、inspectMaxFrames 互相影响。"},{"key":"inspectPeakHalfWindowSec","group":"inspectAdvanced","label":"尖峰局部最大窗口半宽（秒）","kind":"number","min":0.05,"max":2,"step":0.05,"description":"【通常保持默认】尖峰局部最大窗口的半宽（秒，默认 0.2，范围 0.05–2）：某帧要在前后各 0.2 秒内分数最高才算局部最大尖峰。调小→窗口更窄、相邻近的多个高分帧更容易各自成峰（动作区可抽到更密的小峰，但可能多出重复点）；调大→只保留更稀疏的大峰（省帧但会压下邻近小峰）。只有想抓更密的小尖峰或想合并相邻峰时才改；与 inspectPeakAbs（必须达到的分数）、inspectFps（峰之间仍需 ≥1/fps）、inspectMaxFrames 互相影响。"},{"key":"inspectFillFloor","group":"inspectAdvanced","label":"高变化补位的最低分（score）","kind":"number","min":0,"max":100,"step":0.5,"description":"【通常保持默认】高变化补位的最低分（score 0–100，默认 10）：尖峰/底线/运动点确定后，若还有名额，就按分数从高到低补入“分数不低于本值且与已选点间隔 ≥1/fps”的帧；静态窗口分数都低于本值，所以不会补位。调低→补位更多、动作区更密（更费图，接近上限）；调高→补位更少、更省图，但低谷变化可能不被补到。只在动作区补位不足/过多、或想调整省图程度时改；与 inspectFps（最小间隔）、inspectMaxFrames（剩余名额）、inspectPeakAbs（哪些已先占位）、inspectMotionEquivSec 互相影响。"},{"key":"maxInspectsPerJob","group":"inspect","label":"每个任务精看次数上限（0=不限）","kind":"number","min":0,"max":10000,"step":1,"description":"默认每个视频任务最多精看几次；0 = 不限制，正整数 = 上限。用户明确要求更多次时，模型可在 av_inspect 传 maxInspects 临时覆盖。次数先在参数校验/抽帧之前检查，超限不会产生新 deepView 或图片；times/maxSheets 等新参数不会绕过它。"},{"key":"waitMode","group":"inspect","label":"自动等待模式","kind":"select","options":[{"value":"auto","label":"auto（按时长动态等待，推荐）"},{"value":"fixed","label":"fixed（使用 waitMs 固定上限）"}],"description":"av_analyze / av_status 的等待模式（默认 auto）。auto：按视频时长动态等待（约 2× 实测解析时间；≤30s / 30s–3min 最短 60 秒，3–10min 120 秒，10min 以上或时长未知时回退 5–10 分钟）；旧 profile 单独设置的 waitMs 不再截断动态等待。fixed：使用下方 waitMs 作为固定等待上限（1000–840000 毫秒），适合想手动指定最长等待的用户。"},{"key":"waitMs","group":"inspect","label":"固定等待上限（毫秒，仅 fixed 模式）","kind":"number","min":1000,"max":840000,"step":1000,"description":"仅当 waitMode=fixed 时生效的固定等待上限（1000–840000 毫秒）；超时返回 pending 和 jobId，任务继续，由 av_status 续查。默认 waitMode=auto 时本项不生效（自动按视频时长动态等待），所以旧 profile 的 waitMs=15000 不会把动态等待截成 15 秒。"},{"key":"coarseFloorSec","group":"coarse","label":"粗看低变化时间底网（秒，0=关闭）","kind":"number","min":0,"max":30,"step":1,"description":"粗看低变化时间底网（秒），默认 5，0 = 关闭，开启时范围 2–30（填 1 按 2 处理）。规则：以真切点 + 积分点 + 0/片尾为锚点，若相邻两个锚点之间没有切点/积分点且段长 > 本值，就把该长段对半分，在每一半的中点各取一帧（原来的中点帧被替换，净 +1 帧）。多个长段时按段长从长到短优先；floor 帧排在切点/积分锚点之后、高分补位之前。调小（更密）→更容易触发、安静长镜头补帧更多，不易漏掉画面语义，但帧数/费用增加并受时长档 maxFrames 硬顶；调大→更省帧但长段可能只留一帧；0 = 关闭（只在 minFrames 不足时才继续拆最长段）。它只看时间不看分数，不影响 av_inspect 的 2 秒底网。与时长档 minFrames/maxFrames、maxSheets 容量互相影响。"},{"key":"integralSeconds","group":"coarse","label":"粗看积分锚点等价秒数","kind":"number","min":1,"max":30,"step":1,"description":"粗看积分锚点的等价秒数（默认 6，范围 1–30）：积分阈值 T = 4 × 30 × 本值（分数·帧），画面持续变化累够 T 才在锚点里加一个积分点（假切点）。S3.4 起所有时长档统一用本值，不再按时长拉长。调小→积分点更密、粗看更费；调大→更稀、更省。它只影响锚点（切点/积分点）的生成，不是固定等间隔抽样；低变化长段由 coarseFloorSec 兜底。"},{"key":"maxSheets","group":"coarse","label":"粗看最多拼图张数（3×5 格/张）","kind":"number","min":1,"max":4,"step":1,"description":"粗看最多返回几张拼图，默认 4，范围 1–4。S3.4 起粗看用 avu 自有固定 3 列×5 行 = 15 格/张 的均匀网格（同格同尺寸、最后一张不足 15 格留白、不放大剩余格），所以有效容量 = maxSheets×15。实际帧数上限 = min(时长档 maxFrames, maxSheets×15)；若容量小于当前时长档 minFrames（硬底线），粗看会在扫描前明确报错并提示至少需要几张，不会悄悄缩格或降低 min。调大→能容纳更多帧（默认 4 张=60 格，覆盖 >20min 档的 max 60）、张数/费用增加；调小→省图，但会压低有效帧数或触发上述冲突。"},{"key":"lnnPolicy","group":"coarse","label":"LNN 切点接管策略（默认 0.4 兜底）","kind":"select","options":[{"value":"ratio","label":"ratio（默认，不到 HSV 40% 退回 HSV）"},{"value":"off","label":"off（禁用 LNN 接管，只用 HSV）"},{"value":"force","label":"force（显式跳过 0.4 兜底，可能漏切）"}],"description":"LNN 场景/切点接管策略（默认 ratio，与旧版一致）：ratio 保留 0.4 兜底（模型刀数不到 HSV 的 40% 就退回 HSV）；off 显式禁用 LNN 接管，只用 HSV 且不跑模型；force 显式跳过 0.4 兜底，只要模型出点就接管，可能漏切（如 495 秒替代样例会漏掉硬切），仅用于已确认素材。切换只影响之后的任务；诊断计数/召回只写入 timeline/shadow 日志，不改变默认门禁。"},{"key":"budget","group":"coarse","label":"粗看拼图每张像素预算","kind":"number","min":160000,"max":4000000,"step":20000,"description":"粗看每张拼图的像素预算（默认 2400000，160000–4000000）。avu 自有 3 列×5 行均匀网格用 fitCanvas 按此预算与 maxCanvasSide 定统一格尺寸（16:9 默认约 1302×1221、单格约 433×243；0.8.0 起提高以看清字幕/细节）。调大→单格可能更清晰但看图 token 更多；调小→更省但格子可读性下降。"},{"key":"maxCanvasSide","group":"coarse","label":"粗看拼图长边上限（像素）","kind":"number","min":640,"max":1920,"step":10,"description":"粗看拼图长边最大像素（默认 1900，640–1920）。与 budget 一起决定 3×5 均匀网格的统一格尺寸（默认 16:9 约 1302×1221；0.8.0 起提高以看清字幕/细节）；调大→可能更清晰但费用上升；调小→更省但格子变小。"},{"key":"inspectStrategy","group":"inspectLayout","label":"精看排版策略（uniform 回滚档）","kind":"select","options":[{"value":"standard","label":"standard"},{"value":"auto","label":"auto"},{"value":"compact","label":"compact"},{"value":"native","label":"native"},{"value":"skim","label":"skim"},{"value":"full","label":"full"},{"value":"brief","label":"brief"}],"description":"仅在 uniform 回滚档透传给内嵌视觉层的 strategy（默认 full）；adaptive 与 times 使用精确渲染层的固定等大网格，不使用本项（保留以兼容旧配置）。"},{"key":"inspectBudget","group":"inspectLayout","label":"精看拼图每张像素预算","kind":"number","min":300000,"max":6000000,"step":50000,"description":"精看每张放大拼图的像素预算（默认 1200000）；uniform 透传 storyboard，adaptive/times 用于精确渲染的画布尺寸。越大单格可能越清晰、看图 token 越多。"},{"key":"inspectMaxCanvasSide","group":"inspectLayout","label":"精看拼图长边上限（像素）","kind":"number","min":640,"max":1920,"step":10,"description":"精看放大拼图长边最大像素（默认 1300）；uniform 透传 storyboard，adaptive/times 用于精确渲染的画布尺寸。"},{"key":"audioEngine","group":"audio","label":"音频转写引擎","kind":"select","options":[{"value":"sensevoice","label":"sensevoice（SenseVoice small·int8，默认）"},{"value":"paraformer","label":"paraformer（Paraformer 中文 + 标点）"}],"description":"音频转写引擎（默认 sensevoice）。sensevoice=本地 SenseVoice small·int8，中/英/日/韩/粤，自带标点与数字规整、自动检测语言；paraformer=本地 Paraformer 中文（2023-09-14 int8）+ CT-Transformer 标点，纯中文口播通常更稳。只影响之后的任务；切换后首次会下载对应模型（SenseVoice 约 240 MB；Paraformer+标点约 310 MB）。只做转写，不做说话人分离与情绪。"},{"key":"audioMaxThreads","group":"audio","label":"语音模型 CPU 线程数","kind":"number","min":1,"max":32,"step":1,"description":"本地语音模型的 CPU 线程数（默认 4，1–32）。调大在核多时可能更快但更占 CPU；调小更省资源、可能更慢。推理在独立 worker 子进程，不阻塞 DSH 主进程。"},{"key":"audioChunkMaxSeconds","group":"audio","label":"送入 ASR 的单块最长秒数","kind":"number","min":10,"max":60,"step":1,"description":"送入 ASR 的单块最长秒数（默认 30，10–60）：VAD 找出的语音段按此合并后再识别。调大→句子上下文更完整但峰值内存/单次耗时略升；调小→更细碎、可能切断语义。只影响识别分块，不改变最终句级时间戳。"},{"key":"audioVadThreshold","group":"audio","label":"VAD 语音概率阈值","kind":"number","min":0.05,"max":0.95,"step":0.05,"description":"Silero VAD 的语音概率阈值（默认 0.5，0.05–0.95）。调高→更严格、轻声/噪声更容易被判成静音（可能漏掉低音量语音，省时间）；调低→更敏感、不容易漏语音，但可能把背景音当成人声。只影响语音段检测。"},{"key":"audioVadMinSilenceSec","group":"audio","label":"VAD 静音结束时长（秒）","kind":"number","min":0.1,"max":2,"step":0.05,"description":"静音持续多久算一段语音结束（秒，默认 0.5，0.1–2）。调大→停顿更常被并进同一段、片段更少更长；调小→切得更碎、更容易在停顿处分开。只影响 VAD 分段。"},{"key":"audioVadMinSpeechSec","group":"audio","label":"VAD 最短语音段（秒）","kind":"number","min":0.05,"max":1,"step":0.05,"description":"短于本值的语音段会被丢弃（秒，默认 0.25，0.05–1）。调大→过滤更多短促声音/噪声，但可能漏掉“嗯/对”等短应答；调小→保留更多短语音，也可能纳入噪声。只影响 VAD 分段。"},{"key":"audioVadMaxSpeechSec","group":"audio","label":"VAD 单段最长语音（秒）","kind":"number","min":5,"max":60,"step":1,"description":"单段语音最长秒数（默认 15，5–60）；超过会被 VAD 切开。调大→长段落更完整但单段推理更久；调小→切得更密。VAD 段之后还会按 audioChunkMaxSeconds 合并成分块。"},{"key":"outputRoot","group":"advanced","label":"产物输出目录（outputRoot）","kind":"text","description":"任务产物输出根目录；默认 <插件目录>/results。每次任务在其下新建 <名称>_<时间戳>/：video/ 直接放 sheet-N 与 inspect-N 拼图（与视频绑定的 timeline 也可放在其中），audio/ 放一份 transcript.json（0.16.0 起仅句级 index/text + 可选平台 chapters/summary；完整句级时间/引擎/耗时/失败信息在 timeline.transcript），根目录直接放 run.log、job.json、timeline.json。在侧栏修改该目录并保存时，会把旧目录下含 job.json/timeline.json 的 avu 任务子目录迁移到新目录：同名冲突不覆盖、非任务目录留在原处、有任务运行/排队时拒绝修改；随后插件自动重载。留空时回退到环境变量 AVU_OUTPUT_ROOT 或内置默认。"},{"key":"audioDataRoot","group":"advanced","label":"模型数据根目录（audioDataRoot）","kind":"text","description":"avu 自己下载/读取模型的数据根目录（音频 + 视觉）：默认留空=<插件目录>，模型实际存放在其下 models/（音频模型）与 models/visual/（视觉 LNN/TRNN 权重），并不是直接放在这里。可填自定义绝对路径；保存时会把旧位置的 models/ 内容（音频模型目录与 visual）迁移到新位置的 models/（同名不覆盖；非模型文件不动；有任务运行/排队、转写进行中或模型下载中会拒绝修改），随后插件自动重载。字段下方会淡灰实时显示当前实际模型目录与视觉目录。"},{"key":"audioModelOrigins","group":"advanced","label":"音频模型下载源（逗号分隔 https）","kind":"text","description":"模型下载源的优先级列表（逗号/空格分隔，必须 https）；留空=内置顺序 modelscope → huggingface → hf-mirror。本机首次下载若超时或证书失败，可只填 https://hf-mirror.com 重试。"},{"key":"ffmpegPath","group":"advanced","label":"ffmpeg 路径","kind":"text","description":"ffmpeg 可执行文件路径；留空用 PATH 里的 ffmpeg。用于视频抽帧、音频解码与拼图编码。基础设施项，保存后插件自动重载。"},{"key":"ffprobePath","group":"advanced","label":"ffprobe 路径","kind":"text","description":"ffprobe 可执行文件路径；留空用 PATH 里的 ffprobe。用于读取视频元数据。基础设施项，保存后插件自动重载。"},{"key":"browserCdpPort","group":"advanced","label":"浏览器 CDP 调试端口","kind":"number","min":0,"max":65535,"step":1,"description":"链接取源时复用正在运行的 Aurabot 抖音浏览器所用的 CDP 端口（0=不使用/自动）。仅在需要复用登录态时配置；保存后插件自动重载。"},{"key":"browserProfileDir","group":"advanced","label":"浏览器资料目录","kind":"text","description":"avu 自带 Edge 资料目录路径（留空用默认 %DSH_HOME%/plugins-data/avu/browser-profile）。仅在链接取源需要时配置；保存后插件自动重载。"},{"key":"browserPath","group":"advanced","label":"浏览器可执行文件路径","kind":"text","description":"链接取源使用的 Edge/Chromium 可执行文件路径；留空自动查找。保存后插件自动重载。"},{"key":"useAurabotBrowser","group":"advanced","label":"优先复用 Aurabot 的抖音浏览器","kind":"boolean","description":"开启时，链接取源优先使用正在运行的 Aurabot 抖音专用 Edge（CDP 调试端口，沿用登录态）；没有时退回 avu 自带资料目录。保存后插件自动重载。"},{"key":"maxDownloadBytes","group":"advanced","label":"链接下载大小上限（字节）","kind":"number","min":1,"step":1,"description":"链接视频下载的最大字节数（默认 2147483648 = 2 GiB）；超过会失败。保存后插件自动重载。"},{"key":"downloadTimeoutMs","group":"advanced","label":"链接下载超时（毫秒）","kind":"number","min":1000,"step":1000,"description":"链接视频下载的最长等待时间（毫秒，默认 600000 = 10 分钟）。保存后插件自动重载。"},{"key":"cloudAsrEnabled","group":"cloud","label":"启用云端 ASR（默认关闭）","kind":"boolean","description":"是否启用云端 ASR（默认关闭）。默认只在本机转写；只有填写凭据并显式点「启用并设为当前云端引擎」后，本次音频才会发送给所选服务商。关闭后即使保留云端引擎选择也不会联网转写。"},{"key":"cloudEngine","group":"cloud","label":"当前云端引擎（仅启用云端时使用）","kind":"select","options":[{"value":"","label":"未选择"},{"value":"dashscope","label":"阿里云百炼（DashScope）"},{"value":"tencent","label":"腾讯云 ASR"},{"value":"xfyun","label":"讯飞语音"},{"value":"volcengine","label":"火山引擎"},{"value":"openai","label":"OpenAI 兼容接口"}],"description":"当前选择的云端 ASR 引擎（空 = 未选择）。只有 cloudAsrEnabled 为开启且这里选择了有效引擎时才会使用云端；由「模型管理 → 云端引擎」的启用与切回本地按钮维护。"},{"key":"cloudOpenaiBaseUrl","group":"cloud","label":"OpenAI 兼容接口 Base URL","kind":"text","description":"OpenAI 兼容接口的 Base URL（默认 https://api.openai.com/v1，必须 https）。可填自建或第三方兼容网关；实际调用 <Base URL>/audio/transcriptions，连接测试调用 /models。"},{"key":"cloudOpenaiModel","group":"cloud","label":"OpenAI 兼容接口模型","kind":"text","description":"OpenAI 兼容接口使用的转写模型（默认 gpt-4o-transcribe）。模型名以 gpt-4o 开头时请求 json 响应，否则请求 verbose_json；模型不可用时由服务商返回错误。"},{"key":"cloudDashscopeBaseUrl","group":"cloud","label":"阿里云百炼 Base URL","kind":"text","description":"阿里云百炼（DashScope）的 Base URL（默认 https://dashscope.aliyuncs.com，可带或不带 /api/v1 后缀，插件会规范化；必须 https）。音频先上传到阿里云临时 OSS，再提交异步转写。"},{"key":"cloudDashscopeModel","group":"cloud","label":"阿里云百炼模型","kind":"text","description":"阿里云百炼的转写模型（默认 paraformer-v2 录音文件识别）。插件会按该模型申请上传策略并提交异步任务、轮询结果。"},{"key":"cloudVolcengineBaseUrl","group":"cloud","label":"火山引擎 Base URL","kind":"text","description":"火山引擎的 Base URL（默认 https://openspeech.bytedance.com，必须 https）。使用豆包大模型录音文件识别极速版（auc_turbo）同步接口，音频以 base64 直接提交，不上传对象存储。"},{"key":"cloudTencentBaseUrl","group":"cloud","label":"腾讯云 ASR Base URL","kind":"text","description":"腾讯云 ASR 的 Base URL（默认 https://asr.tencentcloudapi.com，必须 https）。调用 API 3.0 CreateRecTask / DescribeTaskStatus，SourceType=1 直接上传 base64 音频（每段小于 5MB）。"},{"key":"cloudTencentEngineType","group":"cloud","label":"腾讯云识别引擎类型","kind":"text","description":"腾讯云录音文件识别的 EngineModelType（默认 16k_zh；例如 16k_zh、16k_zh_en_2.0、16k_en；需要账号有对应引擎额度）。"},{"key":"cloudXfyunBaseUrl","group":"cloud","label":"讯飞语音 Base URL","kind":"text","description":"讯飞语音的 Base URL（默认 https://office-api-ist-dx.iflyaisol.com，必须 https）。使用 /v2/upload（fileStream 二进制直接上传）与 /v2/getResult 轮询。"},{"key":"cloudXfyunLanguage","group":"cloud","label":"讯飞识别语言","kind":"text","description":"讯飞语音的转写语言参数（默认 autodialect：中文及方言；也可填 autominor 或具体方言代码，以讯飞文档为准）。"},{"key":"cloudPollSeconds","group":"cloud","label":"云端轮询间隔（秒）","kind":"number","min":1,"max":30,"step":1,"description":"云端异步转写任务（阿里云百炼、腾讯云、讯飞）的轮询间隔（秒，默认 5，范围 1–30）。调小→完成提示更快但请求更频繁；调大→更省请求但完成提示更慢。火山引擎极速版为同步接口，不使用本项。"},{"key":"artifactCleanupEnabled","group":"cleanup","label":"自动清理旧产物（默认开启）","kind":"boolean","description":"是否自动清理旧任务产物（默认开启）。开启后插件启动、每小时以及修改清理设置保存时，会删除当前产物输出目录下「最后更新时间」早于保留天数的 avu 自建任务目录（必须含 job.json 或 timeline.json）；默认保留 3 天。只动 avu 任务目录，不碰 models、非任务目录、profile 与部署源码；有任务运行/排队、正在转写或模型下载时本轮跳过。关闭后不自动删除任何产物。"},{"key":"artifactCleanupRetentionDays","group":"cleanup","label":"旧产物保留天数（默认 3）","kind":"number","min":1,"max":365,"step":1,"description":"自动清理保留天数（默认 3，范围 1–365 的整数）。删除最后更新时间早于 N 天的 avu 任务产物；任务的最近时间取 timeline.json 的 updatedAt（否则文件 mtime）与 job.json 的 updatedAt（否则 mtime）中较新者，近期精看更新过 timeline 会重新计时。调大→保留更久、占空间更多；调小→更早清理、可能删掉还想看的旧任务。只作用于当前 outputRoot 顶层含 job.json 或 timeline.json 的 avu 任务目录。"}];
    const CSS = "\n.avu-page { height:100%; overflow-y:auto; box-sizing:border-box; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); font-family:inherit; }\n.avu-shell { max-width:980px; margin:0 auto; padding:28px clamp(20px,4vw,40px) 36px; box-sizing:border-box; }\n.avu-head { display:flex; flex-direction:column; gap:8px; margin-bottom:16px; }\n.avu-title { font-size:20px; font-weight:600; margin:0; line-height:28px; }\n.avu-sub { font-size:12.5px; color:var(--dsw-alias-label-secondary); margin:2px 0 0; line-height:18px; }\n.avu-tabs { display:flex; gap:4px; border-bottom:0.5px solid var(--dsw-alias-border-l3); margin-top:6px; position:sticky; top:0; background:var(--dsw-alias-bg-base); z-index:4; }\n.avu-tab { appearance:none; border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:13px; padding:9px 12px 10px; cursor:pointer; border-bottom:2px solid transparent; margin-bottom:-1px; }\n.avu-tab[data-active=\"1\"] { color:var(--dsw-alias-label-primary); font-weight:600; border-bottom-color:var(--dsw-alias-state-business-primary); }\n.avu-tab:hover { color:var(--dsw-alias-label-primary); }\n.avu-card { background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-border-l3); border-radius:12px; padding:6px 16px 8px; margin-bottom:14px; }\n.avu-card-title { font-size:14px; font-weight:600; margin:12px 0 3px; }\n.avu-card-sub { font-size:12px; color:var(--dsw-alias-label-tertiary); margin:0 0 6px; line-height:17px; }\n.avu-row { padding:11px 0; border-top:0.5px solid var(--dsw-alias-border-l1); }\n.avu-row:first-of-type { border-top:0; }\n.avu-row-head { display:flex; align-items:flex-start; gap:12px; flex-wrap:wrap; }\n.avu-label { flex:1 1 240px; min-width:200px; font-size:13px; font-weight:500; line-height:30px; }\n.avu-control { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }\n.avu-input { box-sizing:border-box; height:30px; font:inherit; font-size:13px; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-base); border:0.5px solid var(--dsw-alias-border-l4); border-radius:8px; padding:0 9px; outline:none; max-width:100%; }\n.avu-input:focus { border-color:var(--dsw-alias-state-business-primary); }\n.avu-number { width:120px; }\n.avu-text { width:300px; }\nselect.avu-input { min-width:200px; }\n.avu-btn { display:inline-flex; align-items:center; justify-content:center; height:30px; padding:0 12px; font:inherit; font-size:12.5px; color:var(--dsw-alias-label-primary); background:transparent; border:0.5px solid var(--dsw-alias-border-l3); border-radius:8px; cursor:pointer; box-sizing:border-box; white-space:nowrap; }\n.avu-btn:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover); }\n.avu-btn:disabled { opacity:0.45; cursor:default; }\n.avu-btn-small { height:26px; padding:0 9px; font-size:12px; }\n.avu-btn-primary { background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-inverted); border-color:transparent; }\n.avu-btn-primary:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill)); }\n.avu-btn-danger { color:var(--dsw-alias-state-error-primary); }\n.avu-meta { font-size:11.5px; color:var(--dsw-alias-label-tertiary); margin-top:5px; line-height:16px; }\n.avu-details { margin-top:4px; }\n.avu-details > summary { cursor:pointer; font-size:11.5px; color:var(--dsw-alias-label-tertiary); width:fit-content; }\n.avu-desc { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.65; margin-top:5px; white-space:pre-wrap; }\n.avu-toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px; }\n.avu-toolbar-note { font-size:12px; color:var(--dsw-alias-label-tertiary); line-height:17px; }\n.avu-switch { position:relative; width:36px; height:20px; border-radius:999px; border:0; padding:0; background:var(--dsw-alias-border-l4); cursor:pointer; flex:none; }\n.avu-switch[data-on=\"1\"] { background:var(--dsw-alias-state-business-primary); }\n.avu-switch:disabled { opacity:0.5; cursor:default; }\n.avu-switch-knob { position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-bg-base); transition:left .12s ease; }\n.avu-switch[data-on=\"1\"] .avu-switch-knob { left:18px; }\n.avu-savebar { position:sticky; bottom:0; z-index:3; margin:6px -2px 0; padding:10px 12px; background:var(--dsw-alias-bg-base); border-top:0.5px solid var(--dsw-alias-border-l3); display:flex; flex-direction:column; gap:6px; }\n.avu-savebar-info { font-size:12px; color:var(--dsw-alias-label-secondary); }\n.avu-savebar-actions { display:flex; gap:8px; justify-content:flex-end; }\n.avu-error { font-size:12px; color:var(--dsw-alias-state-error-primary); line-height:17px; }\n.avu-success { font-size:12px; color:var(--dsw-alias-state-success-primary); line-height:17px; }\n.avu-notice { font-size:12px; color:var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); margin-bottom:10px; line-height:17px; }\n.avu-state { padding:26px 4px; font-size:13px; color:var(--dsw-alias-label-secondary); }\n.avu-model { padding:11px 0; border-top:0.5px solid var(--dsw-alias-border-l1); }\n.avu-model:first-of-type { border-top:0; }\n.avu-model-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; }\n.avu-model-title { font-size:13px; font-weight:600; line-height:20px; }\n.avu-model-size { font-size:11.5px; color:var(--dsw-alias-label-tertiary); white-space:nowrap; }\n.avu-model-purpose { font-size:12px; color:var(--dsw-alias-label-secondary); margin:4px 0 2px; line-height:17px; }\n.avu-model-meta { font-size:11.5px; color:var(--dsw-alias-label-tertiary); line-height:16px; word-break:break-all; }\n.avu-model-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:8px; }\n.avu-confirm { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--dsw-alias-label-secondary); }\n.avu-badge { display:inline-block; font-size:11px; font-weight:500; line-height:16px; padding:1px 6px; border-radius:5px; background:var(--dsw-alias-bg-module-platform); color:var(--dsw-alias-label-secondary); vertical-align:1px; margin-left:4px; }\n.avu-badge-ok { color:var(--dsw-alias-state-success-primary); }\n.avu-badge-info { color:var(--dsw-alias-state-business-primary); }\n.avu-badge-err { color:var(--dsw-alias-state-error-primary); }\n.avu-progress { position:relative; height:18px; border-radius:6px; background:var(--dsw-alias-bg-module-platform); overflow:hidden; margin-top:7px; }\n.avu-progress-fill { position:absolute; left:0; top:0; bottom:0; background:var(--dsw-alias-state-business-primary); opacity:0.28; transition:width .2s linear; }\n.avu-progress-text { position:relative; font-size:11px; line-height:18px; padding:0 7px; color:var(--dsw-alias-label-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }\n@media (max-width:720px) { .avu-text { width:100%; } .avu-label { flex-basis:100%; } .avu-row-head { gap:4px; } }\n";
    const EXTRA_CSS = ".avu-tabs { flex-wrap:wrap; }\n.avu-section-note { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:17px; background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-border-l3); border-radius:10px; padding:9px 12px; margin-bottom:12px; }\n.avu-parse-desc { font-size:12.5px; color:var(--dsw-alias-label-secondary); line-height:1.7; margin:6px 0; }\n.avu-parse-row { display:flex; gap:8px; align-items:center; margin:12px 0 9px; flex-wrap:wrap; }\n.avu-parse-input { flex:1 1 420px; width:auto; min-width:240px; }\n.avu-parse-meta { font-size:11.5px; color:var(--dsw-alias-label-tertiary); line-height:17px; margin:4px 0; word-break:break-all; }\n.avu-transcript { margin:10px 0 4px; padding:10px 12px; max-height:260px; overflow:auto; white-space:pre-wrap; word-break:break-word; background:var(--dsw-alias-bg-base); border:0.5px solid var(--dsw-alias-border-l3); border-radius:8px; color:var(--dsw-alias-label-primary); font:inherit; font-size:12.5px; line-height:1.75; }\n.avu-parse-sentences { margin-top:10px; max-height:300px; overflow:auto; border-top:0.5px solid var(--dsw-alias-border-l1); padding-top:6px; }\n.avu-parse-sentence { font-size:12.5px; line-height:1.9; color:var(--dsw-alias-label-primary); border-bottom:0.5px solid var(--dsw-alias-border-l1); padding:3px 0; }\n.avu-parse-time { display:inline-block; min-width:104px; color:var(--dsw-alias-label-tertiary); font-variant-numeric:tabular-nums; font-size:11.5px; }\n.avu-parse-progress { display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--dsw-alias-label-secondary); margin:8px 0; line-height:18px; }\n.avu-parse-dot { width:8px; height:8px; border-radius:50%; background:var(--dsw-alias-state-business-primary); flex:none; animation:avu-pulse 1.1s ease-in-out infinite; }\n@keyframes avu-pulse { 0%,100% { opacity:0.25; } 50% { opacity:1; } }\n.avu-model-url { font-size:11px; color:var(--dsw-alias-label-tertiary); }\n.avu-path-hint { font-size:11.5px; color:var(--dsw-alias-label-tertiary); line-height:17px; margin-top:5px; word-break:break-all; }"
      + ".avu-subtabs { display:flex; gap:6px; margin:6px 0 14px; padding:3px; background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-border-l3); border-radius:10px; width:fit-content; flex-wrap:wrap; }\n.avu-subtab { border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:13px; line-height:18px; padding:6px 16px; border-radius:8px; cursor:pointer; }\n.avu-subtab:hover { color:var(--dsw-alias-label-primary); }\n.avu-subtab[data-active=\"1\"] { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,0.08); }\n.avu-engine-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:10px; margin:10px 0 4px; }\n.avu-engine-card { border:0.5px solid var(--dsw-alias-border-l3); background:var(--dsw-alias-bg-layer-1); border-radius:10px; padding:12px 14px; cursor:pointer; outline:none; transition:border-color .15s, box-shadow .15s; }\n.avu-engine-card:hover { border-color:var(--dsw-alias-border-l2); }\n.avu-engine-card:focus-visible { box-shadow:0 0 0 2px var(--dsw-alias-border-l2); }\n.avu-engine-card[data-active=\"1\"] { border-color:var(--dsw-alias-brand-primary, #4d6bfe); box-shadow:0 0 0 1px var(--dsw-alias-brand-primary, #4d6bfe) inset; background:var(--dsw-alias-bg-base); }\n.avu-engine-name { font-size:13.5px; font-weight:600; color:var(--dsw-alias-label-primary); line-height:20px; margin-bottom:3px; }\n.avu-engine-desc { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:18px; }\n.avu-engine-panel-title { font-size:13px; font-weight:600; color:var(--dsw-alias-label-primary); line-height:20px; margin:14px 0 4px; }\n.avu-dir-card { padding:11px 14px; }\n.avu-dir-row { display:flex; gap:10px; align-items:flex-start; justify-content:space-between; flex-wrap:wrap; }\n.avu-dir-label { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:18px; margin-bottom:2px; }\n.avu-dir-path { font-size:12.5px; color:var(--dsw-alias-label-primary); font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; line-height:19px; word-break:break-all; }\n.avu-dir-sub { font-size:11.5px; color:var(--dsw-alias-label-tertiary); line-height:17px; margin-top:2px; word-break:break-all; }\n.avu-cloud { margin-top:2px; }\n.avu-cloud-status { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; font-size:12.5px; color:var(--dsw-alias-label-secondary); line-height:18px; padding:8px 2px; border-bottom:0.5px solid var(--dsw-alias-border-l1); margin-bottom:10px; }\n.avu-cloud-field { margin:9px 0; }\n.avu-cloud-label { display:block; font-size:12px; color:var(--dsw-alias-label-secondary); line-height:18px; margin-bottom:4px; }\n.avu-cloud-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:12px 0 4px; }\n.avu-cloud-note { font-size:11.5px; color:var(--dsw-alias-label-tertiary); line-height:17px; margin:8px 0 2px; }\n.avu-test-ok { font-size:12.5px; color:var(--dsw-alias-success-primary, #1a9f5c); background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-border-l3); border-radius:8px; padding:7px 10px; margin-top:8px; line-height:18px; word-break:break-word; }\n.avu-test-err { font-size:12.5px; color:var(--dsw-alias-error-primary, #d64545); background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-border-l3); border-radius:8px; padding:7px 10px; margin-top:8px; line-height:18px; word-break:break-word; }";

    const LOG_CSS = ".avu-logs-head{display:flex;gap:10px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;}.avu-logs-stats{font-size:11.5px;color:var(--dsw-alias-label-tertiary);line-height:17px;margin-top:3px;}.avu-logs-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0;}.avu-logs-filter{width:auto;min-width:150px;padding:5px 8px;font-size:12px;}.avu-logs-actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}.avu-log-list{display:flex;flex-direction:column;gap:6px;}.avu-log-row{display:block;width:100%;text-align:left;appearance:none;border:0.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);border-radius:9px;padding:9px 11px;cursor:pointer;color:var(--dsw-alias-label-primary);font:inherit;box-sizing:border-box;}.avu-log-row:hover{border-color:var(--dsw-alias-border-l2);}.avu-log-row:disabled{cursor:default;opacity:0.7;}.avu-log-row-top{display:flex;gap:7px;align-items:center;flex-wrap:wrap;min-width:0;}.avu-log-badge{font-size:11px;line-height:16px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-base);border:0.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);white-space:nowrap;}.avu-log-badge[data-bucket=\\\"active\\\"]{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}.avu-log-badge[data-bucket=\\\"failed\\\"]{color:#c43d3d;}.avu-log-badge[data-bucket=\\\"interrupted\\\"]{color:#a56b00;}.avu-log-kind{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;}.avu-log-title{font-size:12.5px;font-weight:600;line-height:18px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;flex:1 1 220px;}.avu-log-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:17px;margin-top:3px;word-break:break-word;}.avu-log-id{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;user-select:all;}.avu-log-detail{margin-top:8px;padding:9px 10px;border-top:0.5px dashed var(--dsw-alias-border-l3);font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary);word-break:break-word;}.avu-log-detail strong{color:var(--dsw-alias-label-primary);font-weight:600;}.avu-log-pre{margin:6px 0 0;padding:8px 9px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-base);border:0.5px solid var(--dsw-alias-border-l3);border-radius:7px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;line-height:1.55;}.avu-logs-confirm{margin:8px 0;padding:9px 11px;border:0.5px solid #d5a14a;border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.65;color:var(--dsw-alias-label-primary);}.avu-logs-empty{padding:16px 10px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.7;}.avu-logs-more{display:flex;justify-content:center;margin-top:9px;}.avu-logs-msg{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin:5px 0;}";
    const fieldByKey = Object.fromEntries(FIELDS.map(function (f) { return [f.key, f]; }));
    function fmtValue(v) {
      if (v === '' || v === undefined || v === null) return '（空）';
      if (typeof v === 'boolean') return v ? '开启' : '关闭';
      return String(v);
    }
    function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
    function mbText(bytes) { var n = Number(bytes); return Number.isFinite(n) && n > 0 ? (n / 1048576).toFixed(1) + ' MB' : '0 MB'; }
    function errText(e) { return e && e.message ? e.message : String(e); }
    async function readJson(res) { var data = null; try { data = await res.json(); } catch (e) { data = null; } return data; }
    async function apiGet(path) {
      var res = await fetch(API + path, { headers: { accept: 'application/json' } });
      var data = await readJson(res);
      if (!res.ok) throw new Error((data && data.error && data.error.message) || (data && data.message) || ('请求失败（HTTP ' + res.status + '）'));
      return data;
    }
    async function apiSend(method, path, payload) {
      var res = await fetch(API + path, { method: method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
      var data = await readJson(res);
      if (!res.ok) throw new Error((data && data.error && data.error.message) || (data && data.message) || ('请求失败（HTTP ' + res.status + '）'));
      return data;
    }
    async function getConfigRetry(retries) {
      var last;
      for (var i = 0; i <= retries; i++) {
        try { return await apiGet('/config'); } catch (e) { last = e; await new Promise(function (r) { setTimeout(r, 450); }); }
      }
      throw last;
    }
    // After a save that reloads the plugin, poll until the new instance serves the saved values
    // (not just any response from the old instance).
    async function getConfigAfterSave(retries, expected) {
      var last;
      for (var i = 0; i <= retries; i++) {
        try {
          var d = await apiGet('/config');
          var ok = !expected || Object.keys(expected).every(function (k) { return sameValue(d.config ? d.config[k] : undefined, expected[k]); });
          if (ok) return d;
          last = new Error('插件重载后尚未读到新的配置值');
        } catch (e) { last = e; }
        await new Promise(function (r) { setTimeout(r, 450); });
      }
      throw last || new Error('读取生效值超时');
    }

    function AvuIcon(props) {
      var size = props && props.size ? props.size : 16;
      return h('svg', { 'data-dsh-panel-entry': true, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('rect', { x: 2.5, y: 4.5, width: 12.5, height: 15, rx: 2.5 }),
        h('path', { d: 'M6 9h5.5M6 12h3.5' }),
        h('path', { d: 'M15.5 9.5c2.2 0 3.8 1.4 3.8 3.5s-1.6 3.5-3.8 3.5' }),
        h('path', { d: 'M18 6.8c3 .9 4.8 3.1 4.8 6.2s-1.8 5.3-4.8 6.2' }));
    }

    function Switch(props) {
      return h('button', { type: 'button', role: 'switch', 'aria-checked': props.checked === true, 'aria-label': props.label, disabled: props.disabled, className: 'avu-switch', 'data-on': props.checked === true ? '1' : '0', onClick: function () { props.onChange(!props.checked); } },
        h('span', { className: 'avu-switch-knob' }));
    }

    function FieldControl(props) {
      var f = props.field, value = props.value, disabled = props.disabled, onChange = props.onChange;
      if (f.kind === 'boolean') return h(Switch, { checked: value === true, onChange: onChange, disabled: disabled, label: f.label });
      if (f.kind === 'number') return h('input', { className: 'avu-input avu-number', type: 'number', value: value === undefined || value === null ? '' : String(value), min: f.min, max: f.max, step: f.step, disabled: disabled, onChange: function (e) { var raw = e.target.value; onChange(raw === '' ? '' : Number(raw)); } });
      if (f.kind === 'select') return h('select', { className: 'avu-input', value: value === undefined || value === null ? '' : String(value), disabled: disabled, onChange: function (e) { onChange(e.target.value); } },
        (f.options || []).map(function (o) { return h('option', { key: o.value, value: o.value }, o.label); }));
      return h('input', { className: 'avu-input avu-text', type: 'text', value: typeof value === 'string' ? value : '', placeholder: props.placeholder || '', disabled: disabled, spellCheck: false, onChange: function (e) { onChange(e.target.value); } });
    }

    function SettingsView(props) {
      var section = props && props.section ? props.section : 'video';
      var sectionGroups = SECTION_GROUPS[section] || [];
      var sectionNote = SECTION_NOTES[section] || '';
      var ds = useState(null), data = ds[0], setData = ds[1];
      var dd = useState({}), draft = dd[0], setDraft = dd[1];
      var dm = useState(''), message = dm[0], setMessage = dm[1];
      var de = useState(''), error = de[0], setError = de[1];
      var db = useState(false), saving = db[0], setSaving = db[1];
      var dl = useState(true), loading = dl[0], setLoading = dl[1];

      async function load(initial) {
        if (initial) setLoading(true);
        try { var d = await getConfigRetry(20); setData(d); setDraft({}); setError(''); }
        catch (e) { setError('读取设置失败：' + errText(e)); }
        finally { setLoading(false); }
      }
      useEffect(function () { load(true); }, []);

      if (loading && !data) return h('div', { className: 'avu-state' }, '正在读取设置…');
      if (!data) return h('div', { className: 'avu-state' }, h('div', { className: 'avu-error' }, error || '读取设置失败'), h('button', { className: 'avu-btn', onClick: function () { load(true); } }, '重试'));

      var current = data.config || {};
      var defaults = data.defaults || {};
      var changed = Object.keys(draft).filter(function (k) { return fieldByKey[k] && !sameValue(draft[k], current[k]); });
      var errors = [];
      changed.forEach(function (k) {
        var f = fieldByKey[k], v = draft[k];
        if (f && f.kind === 'number') {
          if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(f.label + '：要填数字');
          else if (f.step && Number.isInteger(f.step) && !Number.isInteger(v)) errors.push(f.label + '：要填整数');
          else if (f.min !== undefined && v < f.min) errors.push(f.label + '：不能小于 ' + f.min);
          else if (f.max !== undefined && v > f.max) errors.push(f.label + '：不能大于 ' + f.max);
        }
      });
      var restart = changed.some(function (k) { return (data.restartKeys || []).indexOf(k) >= 0; });

      function setField(key, value) {
        var next = {}; Object.keys(draft).forEach(function (k) { next[k] = draft[k]; });
        next[key] = value; setDraft(next); setMessage('');
      }

      async function save() {
        if (changed.length === 0 || errors.length > 0) return;
        var patch = {};
        // Resetting a field to its default removes the profile override (null = unset in the host editor).
        changed.forEach(function (k) { patch[k] = sameValue(draft[k], defaults[k]) ? null : draft[k]; });
        setSaving(true); setMessage(''); setError('');
        try {
          var r = await apiSend('PUT', '/config', patch);
          var mig = r && r.migration;
          var extra = '';
          if (mig) {
            if (mig.moved && mig.moved.length) extra += '；已迁移 ' + mig.moved.length + ' 个旧产物任务';
            if (mig.conflicts && mig.conflicts.length) extra += '；' + mig.conflicts.length + ' 个同名目录未迁移（未覆盖）';
            if (mig.skipped && mig.skipped.length) extra += '；' + mig.skipped.length + ' 个非任务目录留在原处';
          }
          var mmig = r && r.modelMigration;
          if (mmig) {
            if (mmig.moved && mmig.moved.length) extra += '；已迁移 ' + mmig.moved.length + ' 项旧模型到新模型目录';
            if (mmig.conflicts && mmig.conflicts.length) extra += '；' + mmig.conflicts.length + ' 个同名模型未迁移（未覆盖）';
          }
          setMessage('已保存 ' + changed.length + ' 项' + extra + (r && r.restart ? '；插件正在自动重载，正在读取生效值…' : '，新的默认值立即生效。'));
          await new Promise(function (rs) { setTimeout(rs, r && r.restart ? 500 : 150); });
          var expected = {};
          changed.forEach(function (k) { expected[k] = r && r.config ? r.config[k] : undefined; });
          var d = r && r.restart ? await getConfigAfterSave(30, expected) : await getConfigRetry(10);
          setData(d); setDraft({});
          setMessage('已保存 ' + changed.length + ' 项' + extra + (r && r.restart ? '；插件已重载，生效值已读取。' : '，新的默认值立即生效。'));
        } catch (e) { setError('保存失败：' + errText(e)); }
        finally { setSaving(false); }
      }

      // 0.13.1: always show the real on-disk directory (light grey), live-updating while typing.
      function pathHintFor(f, value, dirty) {
        var paths = data.paths || {};
        var v = typeof value === 'string' ? value.trim() : '';
        var trim = function (x) { return String(x || '').replace(/[\\/]+$/, ''); };
        var joinPath = function (base, sub) { var b = trim(base); var sep = b.indexOf('\\') >= 0 ? '\\' : '/'; return b + sep + sub; };
        if (f.key === 'outputRoot') {
          var out = v || paths.defaultOutputRoot || '';
          return { placeholder: out, hint: (dirty ? '保存后实际目录：' : '当前实际目录：') + out };
        }
        if (f.key === 'audioDataRoot') {
          var root = v || paths.defaultDataRoot || '';
          var models = joinPath(root, 'models');
          var visual = joinPath(models, 'visual');
          return { placeholder: root, hint: (dirty ? '保存后实际模型目录：' : '当前实际模型目录：') + models + '（视觉模型：' + visual + '）' };
        }
        return null;
      }

      function renderField(f) {
        var cur = current[f.key], def = defaults[f.key];
        var hasDraft = Object.prototype.hasOwnProperty.call(draft, f.key);
        var value = hasDraft ? draft[f.key] : cur;
        var differsDefault = !sameValue(value, def);
        var isDirty = hasDraft && !sameValue(draft[f.key], cur);
        var pathHint = pathHintFor(f, value, isDirty);
        var meta = '默认：' + fmtValue(def);
        if (f.kind === 'number') meta += '　' + (f.max === undefined ? ('最小：' + f.min) : ('范围：' + f.min + '–' + f.max)) + '　步长：' + f.step;
        if (isDirty) meta += '　（已修改，未保存）';
        return h('div', { key: f.key, className: 'avu-row', 'data-key': f.key },
          h('div', { className: 'avu-row-head' },
            h('label', { className: 'avu-label' }, f.label),
            h('div', { className: 'avu-control' },
              h(FieldControl, { field: f, value: value, disabled: saving, placeholder: pathHint ? pathHint.placeholder : undefined, onChange: function (v) { setField(f.key, v); } }),
              differsDefault ? h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: saving, onClick: function () { setField(f.key, def); } }, '恢复默认') : null)),
          h('div', { className: 'avu-meta' }, meta),
          pathHint ? h('div', { className: 'avu-path-hint' }, pathHint.hint) : null,
          h('details', { className: 'avu-details' }, h('summary', null, '说明（默认、范围与影响）'), h('div', { className: 'avu-desc' }, f.description)));
      }

      return h('div', { className: 'avu-settings' },
        h('div', { className: 'avu-toolbar' },
          h('span', { className: 'avu-toolbar-note' }, '这些值写入 DSH 的同一份插件配置，是 av_analyze / av_inspect / 音频转写的默认参数。工具调用里的临时参数（mode、fps、maxFrames、maxSheets、maxInspects、times、audio 等）不会写回这里。'),
          h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: saving, onClick: function () { load(false); } }, '重新读取')),
        sectionNote ? h('div', { className: 'avu-section-note' }, sectionNote) : null,
        (Array.isArray(data.warnings) && data.warnings.length) ? h('div', { className: 'avu-notice', 'data-avu-warnings': '1' }, data.warnings.map(function (w, i) { return h('div', { key: i }, w); })) : null,
        h('div', { className: 'avu-container' },
          GROUPS.filter(function (g) { return sectionGroups.indexOf(g[0]) >= 0; }).map(function (g) {
            var id = g[0], title = g[1];
            var fs = FIELDS.filter(function (f) { return f.group === id; });
            if (fs.length === 0) return null;
            return h('section', { key: id, className: 'avu-card' },
              h('h2', { className: 'avu-card-title' }, title),
              id === 'advanced' ? h('div', { className: 'avu-card-sub' }, '这些项原先只在 cordis.patch.yml 里改；保存后插件会自动重载一次。') : null,
              fs.map(renderField));
          })),
        h('div', { className: 'avu-savebar' },
          h('div', { className: 'avu-savebar-info' }, changed.length > 0 ? ('有 ' + changed.length + ' 项未保存改动' + (restart ? '（含基础设施项，保存后插件自动重载）' : '')) : '没有未保存的改动'),
          errors.length > 0 ? h('div', { className: 'avu-error' }, errors.join('；')) : null,
          error ? h('div', { className: 'avu-error' }, error) : null,
          message ? h('div', { className: 'avu-success' }, message) : null,
          h('div', { className: 'avu-savebar-actions' },
            changed.length > 0 ? h('button', { type: 'button', className: 'avu-btn', disabled: saving, onClick: function () { setDraft({}); setMessage(''); setError(''); } }, '撤销') : null,
            h('button', { type: 'button', className: 'avu-btn avu-btn-primary', disabled: saving || changed.length === 0 || errors.length > 0, onClick: save }, saving ? '保存中…' : (changed.length > 0 ? '保存 ' + changed.length + ' 项' : '保存')))));
    }

    function ModelsView(props) {
      var onGoAdvanced = props && props.onGoAdvanced ? props.onGoAdvanced : function () {};
      var LOCAL_ENGINES = [
        { id: 'sensevoice', name: 'SenseVoice 多语', desc: '本地运行，中/英/日/韩/粤，自带标点与数字规整，自动检测语言。' },
        { id: 'paraformer', name: 'Paraformer 中文', desc: '本地运行，中文最快，自带标点（需同时下载标点模型）。' },
      ];
      var ds = useState(null), data = ds[0], setData = ds[1];
      var cs = useState(null), cloud = cs[0], setCloud = cs[1];
      var de = useState(''), error = de[0], setError = de[1];
      var dm = useState(''), message = dm[0], setMessage = dm[1];
      var dc = useState(null), confirming = dc[0], setConfirming = dc[1];
      var db = useState(false), busy = db[0], setBusy = db[1];
      var dl = useState(true), loading = dl[0], setLoading = dl[1];
      var ts = useState('local'), subTab = ts[0], setSubTab = ts[1];
      var ls = useState(''), selectedLocal = ls[0], setSelectedLocal = ls[1];
      var ps = useState(''), provider = ps[0], setProvider = ps[1];
      var cfs = useState({}), credDraft = cfs[0], setCredDraft = cfs[1];
      var cfd = useState({}), cfgDraft = cfd[0], setCfgDraft = cfd[1];
      var trs = useState(null), testResult = trs[0], setTestResult = trs[1];

      function allModels() {
        var list = (data && data.models ? data.models : []).slice();
        if (data && data.visual && data.visual.models) list = list.concat(data.visual.models);
        return list;
      }
      async function load() {
        try {
          var d = await apiGet('/models');
          setData(d);
          setSelectedLocal(function (prev) { return prev || d.engine; });
          var c = await apiGet('/cloud');
          setCloud(c);
          setProvider(function (prev) { return prev || c.engine || (c.providers[0] && c.providers[0].id) || ''; });
          setError('');
        } catch (e) { setError('读取模型/云端状态失败：' + errText(e)); }
        finally { setLoading(false); }
      }
      useEffect(function () { load(); }, []);
      var anyRunning = !!(data && allModels().some(function (m) { return m.install && m.install.state === 'running'; }));
      useEffect(function () {
        if (!anyRunning) return undefined;
        var timer = setInterval(function () { load(); }, 650);
        return function () { clearInterval(timer); };
      }, [anyRunning]);

      async function install(m) {
        setBusy(true); setError(''); setMessage(''); setConfirming(null);
        try { await apiSend('POST', '/models/install', { kind: m.kind, id: m.id }); await load(); }
        catch (e) { setError('开始下载失败：' + errText(e)); }
        finally { setBusy(false); }
      }
      async function remove(m) {
        setBusy(true); setError(''); setMessage('');
        try {
          await apiSend('POST', '/models/remove', { kind: m.kind, id: m.id });
          setConfirming(null);
          setMessage('已清理「' + m.label + '」。' + (m.kind === 'visual'
            ? (m.id === 'lnn' ? '之后的粗看会回退 HSV 并提示，直到重新下载。' : '下次显式选用时需重新下载。')
            : '下次使用时会重新下载。'));
          await load();
        } catch (e) { setConfirming(null); setError('清理失败：' + errText(e)); }
        finally { setBusy(false); }
      }
      async function setDefaultLocal(engine) {
        setBusy(true); setError(''); setMessage(''); setConfirming(null);
        try {
          await apiSend('PUT', '/config', { audioEngine: engine });
          setSelectedLocal(engine);
          var label = engine === 'paraformer' ? 'Paraformer 中文' : 'SenseVoice 多语';
          setMessage('本地默认引擎已设为「' + label + '」；只影响之后的任务。');
          await load();
        } catch (e) { setError('切换本地引擎失败：' + errText(e)); }
        finally { setBusy(false); }
      }

      function removeTitle(m) {
        if (!m.removable) {
          if (m.kind === 'visual') return (m.install && m.install.state === 'running') ? '该模型正在下载中，稍后再清理' : '有视频任务正在运行/排队，稍后再清理';
          return m.usedByCurrent ? '当前默认本地引擎需要此模型，请先切换引擎' : '有音频任务正在使用，稍后再清理';
        }
        if (m.kind === 'visual') return m.id === 'lnn' ? '删除本机权重；之后的粗看会回退 HSV，直到重新下载' : '删除本机权重；下次显式选用时需重新下载';
        return '删除本机模型文件，下次使用会重新下载';
      }

      function renderModelRow(m) {
        var key = m.kind + '/' + m.id;
        var t = m.install;
        var running = !!(t && t.state === 'running');
        var failed = !!(t && t.state === 'failed');
        var pct = running && t.totalBytes > 0 ? Math.min(100, Math.round(t.bytes / t.totalBytes * 100)) : 0;
        var phaseText = t && t.phase === 'extract' ? '正在解压…' : (t && t.phase === 'probe' ? '正在探测下载源…' : ('正在下载 ' + mbText(t ? t.bytes : 0) + ' / ' + mbText(t ? t.totalBytes : m.sizeBytes)));
        var usedBadge = m.kind === 'visual'
          ? (m.id === 'lnn' ? h('span', { className: 'avu-badge' }, '默认切点算法使用') : null)
          : (m.usedByCurrent ? h('span', { className: 'avu-badge' }, '当前默认引擎需要') : null);
        var canClean = m.installed || (m.kind === 'visual' && m.corrupt);
        return h('div', { key: key, className: 'avu-model', 'data-model': key },
          h('div', { className: 'avu-model-head' },
            h('div', { className: 'avu-model-title' }, (m.installed ? '✓ ' : '○ ') + m.label,
              m.installed ? h('span', { className: 'avu-badge avu-badge-ok' }, '已下载') : h('span', { className: 'avu-badge' }, '未下载'),
              m.corrupt ? h('span', { className: 'avu-badge avu-badge-err' }, '文件损坏 / 哈希不符') : null,
              running ? h('span', { className: 'avu-badge avu-badge-info' }, '下载中 ' + pct + '%') : null,
              failed ? h('span', { className: 'avu-badge avu-badge-err' }, '下载失败') : null,
              usedBadge,
              m.required ? h('span', { className: 'avu-badge' }, '共用必需') : null),
            h('div', { className: 'avu-model-size' }, mbText(m.sizeBytes))),
          h('p', { className: 'avu-model-purpose' }, (m.kind === 'visual' ? '视觉切点：' : '') + m.purpose),
          m.kind === 'visual' ? h('div', { className: 'avu-model-meta' }, '目录：' + m.dir + '　·　sha256：' + m.sha256) : null,
          running ? h('div', { className: 'avu-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, h('div', { className: 'avu-progress-fill', style: { width: pct + '%' } }), h('div', { className: 'avu-progress-text' }, phaseText)) : null,
          failed ? h('div', { className: 'avu-error' }, '下载失败：' + (t.error || '未知原因')) : null,
          h('div', { className: 'avu-model-actions' },
            m.installed ? null : h('button', { type: 'button', className: 'avu-btn avu-btn-primary avu-btn-small', disabled: busy || running, onClick: function () { install(m); } }, running ? '下载中…' : (failed ? '重试下载' : '下载')),
            canClean ? (confirming === key
              ? h('span', { className: 'avu-confirm' }, h('span', null, (m.kind === 'visual' && m.id === 'lnn') ? '清理 LNN 后粗看会回退 HSV，直到重新下载。确认清理？' : '确认清理？'), h('button', { type: 'button', className: 'avu-btn avu-btn-small avu-btn-danger', disabled: busy, onClick: function () { remove(m); } }, '确认清理'), h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: function () { setConfirming(null); } }, '取消'))
              : h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy || !m.removable, title: removeTitle(m), onClick: function () { setConfirming(key); setError(''); } }, '清理')) : null));
      }

      function localModelSet(engine) {
        var byKey = {};
        (data.models || []).forEach(function (m) { byKey[m.kind + '/' + m.id] = m; });
        var list = engine === 'paraformer'
          ? [byKey['vad/silero'], byKey['paraformer/zh-2023-09-14'], byKey['punctuation/ct-transformer-zh-en-2024-04-12']]
          : [byKey['vad/silero'], byKey['sensevoice/small']];
        return list.filter(Boolean);
      }

      function updateCred(name, value) {
        var next = {}; Object.keys(credDraft).forEach(function (k) { next[k] = credDraft[k]; });
        var cur = {}; Object.keys(next[provider] || {}).forEach(function (k) { cur[k] = next[provider][k]; });
        cur[name] = value; next[provider] = cur; setCredDraft(next);
      }
      function updateCfg(key, value) {
        var next = {}; Object.keys(cfgDraft).forEach(function (k) { next[k] = cfgDraft[k]; });
        next[key] = value; setCfgDraft(next);
      }
      function currentProvider() {
        if (!cloud || !Array.isArray(cloud.providers)) return null;
        return cloud.providers.find(function (p) { return p.id === provider; }) || cloud.providers[0] || null;
      }
      function collectDrafts(p) {
        var cfgPatch = {};
        p.configKeys.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(cfgDraft, k) && !sameValue(cfgDraft[k], p.settings[k])) cfgPatch[k] = cfgDraft[k]; });
        var secPatch = {}; var d = credDraft[p.id] || {};
        p.fields.forEach(function (f) { var v = d[f.name]; if (typeof v === 'string' && v.trim()) secPatch[f.name] = v.trim(); });
        return { cfgPatch: cfgPatch, secPatch: secPatch };
      }
      function clearDraftsFor(p) {
        setCredDraft(function (prev) { var next = {}; Object.keys(prev).forEach(function (k) { if (k !== p.id) next[k] = prev[k]; }); return next; });
        setCfgDraft(function (prev) { var next = {}; Object.keys(prev).forEach(function (k) { if (p.configKeys.indexOf(k) < 0) next[k] = prev[k]; }); return next; });
      }
      async function saveCloud() {
        var p = currentProvider(); if (!p) return;
        setBusy(true); setError(''); setMessage(''); setTestResult(null); setConfirming(null);
        try {
          var d = collectDrafts(p);
          if (Object.keys(d.cfgPatch).length) await apiSend('PUT', '/config', d.cfgPatch);
          if (Object.keys(d.secPatch).length) await apiSend('PUT', '/cloud/credentials', { provider: p.id, fields: d.secPatch });
          clearDraftsFor(p);
          setMessage('已保存「' + p.label + '」的' + (Object.keys(d.cfgPatch).length ? '设置' : '') + (Object.keys(d.cfgPatch).length && Object.keys(d.secPatch).length ? '与' : '') + (Object.keys(d.secPatch).length ? '凭据（不会回显）' : '') + (Object.keys(d.cfgPatch).length || Object.keys(d.secPatch).length ? '' : '（没有改动）') + '。');
          await load();
        } catch (e) { setError('保存云端设置失败：' + errText(e)); }
        finally { setBusy(false); }
      }
      async function testCloud() {
        var p = currentProvider(); if (!p) return;
        setBusy(true); setError(''); setMessage(''); setTestResult(null);
        try {
          var r = await apiSend('POST', '/cloud/test', { provider: p.id });
          if (r && r.ok) setTestResult({ ok: true, text: '连接测试通过：' + (r.detail || 'OK') + '（使用已保存的凭据与设置）' });
          else setTestResult({ ok: false, text: '连接测试失败：' + ((r && r.message) || '未知错误') });
        } catch (e) { setTestResult({ ok: false, text: '连接测试失败：' + errText(e) }); }
        finally { setBusy(false); }
      }
      async function clearCloudCreds() {
        var p = currentProvider(); if (!p) return;
        setBusy(true); setError(''); setMessage(''); setTestResult(null);
        try {
          await apiSend('POST', '/cloud/credentials/clear', { provider: p.id });
          setConfirming(null);
          clearDraftsFor(p);
          setMessage('已清除「' + p.label + '」的本机凭据。');
          await load();
        } catch (e) { setConfirming(null); setError('清除凭据失败：' + errText(e)); }
        finally { setBusy(false); }
      }
      async function enableCloud() {
        var p = currentProvider(); if (!p) return;
        setBusy(true); setError(''); setMessage(''); setTestResult(null); setConfirming(null);
        try {
          var d = collectDrafts(p);
          if (Object.keys(d.cfgPatch).length) await apiSend('PUT', '/config', d.cfgPatch);
          if (Object.keys(d.secPatch).length) await apiSend('PUT', '/cloud/credentials', { provider: p.id, fields: d.secPatch });
          var c = await apiGet('/cloud'); setCloud(c);
          var fresh = c.providers.find(function (x) { return x.id === p.id; });
          if (!fresh || !fresh.configured) {
            setError('还不能启用「' + p.label + '」：请先填写并保存完整凭据' + (fresh && fresh.missing && fresh.missing.length ? '（缺少 ' + fresh.missing.join('、') + '）' : '') + '。');
            return;
          }
          await apiSend('PUT', '/config', { cloudAsrEnabled: true, cloudEngine: p.id });
          clearDraftsFor(p);
          setMessage('已启用云端引擎「' + p.label + '」并设为当前云端引擎；之后的音频转写会发送给该服务商。');
          await load();
        } catch (e) { setError('启用云端引擎失败：' + errText(e)); }
        finally { setBusy(false); }
      }
      async function useLocal() {
        setBusy(true); setError(''); setMessage(''); setTestResult(null); setConfirming(null);
        try {
          await apiSend('PUT', '/config', { cloudAsrEnabled: false });
          setMessage('已切回本地引擎；之后的音频转写只在本机进行。');
          await load();
        } catch (e) { setError('切回本地失败：' + errText(e)); }
        finally { setBusy(false); }
      }

      if (loading && !data) return h('div', { className: 'avu-state' }, '正在读取模型状态…');
      if (!data) return h('div', { className: 'avu-state' }, h('div', { className: 'avu-error' }, error || '读取模型状态失败'), h('button', { className: 'avu-btn', onClick: function () { setLoading(true); load(); } }, '重试'));

      var selEngine = selectedLocal || data.engine;
      var engineMeta = LOCAL_ENGINES.find(function (e) { return e.id === selEngine; }) || LOCAL_ENGINES[0];
      var selModels = localModelSet(selEngine);
      var installedCount = selModels.filter(function (m) { return m.installed; }).length;
      var activeCloud = cloud && cloud.enabled ? cloud.providers.find(function (p) { return p.id === cloud.engine; }) : null;
      var localLabel = data.engine === 'paraformer' ? 'Paraformer 中文' : 'SenseVoice 多语';
      var cur = currentProvider();

      var localView = h('div', { className: 'avu-local' },
        h('div', { className: 'avu-card avu-dir-card' },
          h('div', { className: 'avu-dir-row' },
            h('div', null,
              h('div', { className: 'avu-dir-label' }, '当前模型目录'),
              h('div', { className: 'avu-dir-path' }, data.modelsRoot || ''),
              h('div', { className: 'avu-dir-sub' }, '视觉模型：' + ((data.visual && data.visual.root) || ((data.dataRoot || '') + '/models/visual')) + '　·　下载无需另选路径，目录不存在会自动创建')),
            h('button', { type: 'button', className: 'avu-btn avu-btn-small', onClick: onGoAdvanced }, '更改目录'))),
        cloud && cloud.enabled ? h('div', { className: 'avu-notice' }, '当前实际使用云端引擎「' + (activeCloud ? activeCloud.label : cloud.engine) + '」；本地引擎设置会在切回本地后生效。') : null,
        h('div', { className: 'avu-engine-grid' },
          LOCAL_ENGINES.map(function (e) {
            var isSel = selEngine === e.id; var isCurrent = data.engine === e.id;
            return h('div', { key: e.id, className: 'avu-engine-card', 'data-active': isSel ? '1' : '0', role: 'button', tabIndex: 0, onClick: function () { setSelectedLocal(e.id); setMessage(''); }, onKeyDown: function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setSelectedLocal(e.id); } } },
              h('div', { className: 'avu-engine-name' }, e.name,
                isCurrent ? h('span', { className: 'avu-badge avu-badge-ok' }, '当前默认') : null,
                !isCurrent ? h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: function (ev) { ev.stopPropagation(); setDefaultLocal(e.id); } }, '设为默认') : null),
              h('p', { className: 'avu-engine-desc' }, e.desc));
          })),
        h('div', { className: 'avu-card' },
          h('h3', { className: 'avu-engine-panel-title' }, engineMeta.name + ' 设置'),
          h('div', { className: 'avu-card-sub' }, '该引擎需要的模型（已下载 ' + installedCount + ' / ' + selModels.length + '）；下载后直接落到上方显示的模型目录。'),
          selEngine !== data.engine ? h('div', { className: 'avu-notice' }, '已选择「' + engineMeta.name + '」，它还不是默认本地引擎。', h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: function () { setDefaultLocal(selEngine); } }, '设为当前本地引擎')) : null,
          selModels.map(function (m) { return renderModelRow(m); })),
        h('div', { className: 'avu-card' },
          h('h3', { className: 'avu-engine-panel-title' }, '视觉切点模型（本地，按需下载）'),
          h('div', { className: 'avu-card-sub' }, 'LNN 缺失时粗看回退 HSV 并提示；TRNN 仅在显式选用 trnn 时使用；从固定下载源（固定上游提交）下载并校验 sha256。'),
          ((data.visual && data.visual.models) || []).map(function (m) { return renderModelRow(m); })),
        h('div', { className: 'avu-card' },
          h('h2', { className: 'avu-card-title' }, '本地模型规则'),
          h('div', { className: 'avu-card-sub' }, '· 当前默认引擎需要的模型不能清理（切换默认引擎后再清理）；Silero VAD 是共用必需模型。'),
          h('div', { className: 'avu-card-sub' }, '· 有任务运行/排队或模型下载中不能清理；清理只删除本机权重，下次使用时重新下载，不删除任何产物。')));

      var cloudView = h('div', { className: 'avu-cloud' },
        h('div', { className: 'avu-notice' }, (cloud && cloud.notice) || '启用云端后，本次音频会发送给你选择的服务商；不启用则只在本机转写。默认始终本地。'),
        cloud && cloud.credentialsAvailable === false ? h('div', { className: 'avu-error' }, '当前环境没有可用的 DSH credentials 服务，云端凭据无法保存；本地引擎不受影响。') : null,
        h('div', { className: 'avu-cloud-status' },
          cloud && cloud.enabled
            ? h('span', null, '当前使用：云端「' + (activeCloud ? activeCloud.label : cloud.engine) + '」（已启用；音频会发送给该服务商）')
            : h('span', null, '当前使用：本地「' + localLabel + '」（未启用云端）'),
          cloud && cloud.enabled ? h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: useLocal }, '切回本地') : null),
        h('div', { className: 'avu-engine-grid' },
          (cloud && cloud.providers ? cloud.providers : []).map(function (p) {
            var isSel = cur && p.id === cur.id; var isActive = cloud.enabled && cloud.engine === p.id;
            return h('div', { key: p.id, className: 'avu-engine-card', 'data-active': isSel ? '1' : '0', role: 'button', tabIndex: 0, onClick: function () { setProvider(p.id); setTestResult(null); setError(''); setMessage(''); setConfirming(null); } },
              h('div', { className: 'avu-engine-name' }, p.label,
                p.configured ? h('span', { className: 'avu-badge avu-badge-ok' }, '已配置') : h('span', { className: 'avu-badge' }, '未配置'),
                isActive ? h('span', { className: 'avu-badge avu-badge-info' }, '当前云端引擎') : null),
              h('p', { className: 'avu-engine-desc' }, p.purpose));
          })),
        cur ? h('div', { className: 'avu-card' },
          h('h3', { className: 'avu-engine-panel-title' }, cur.label + ' 设置'),
          h('div', { className: 'avu-card-sub' }, '凭据只保存在本机 DSH 凭据库，页面和 GET 接口不会回显明文；已配置字段留空表示保持不变。'),
          cur.fields.map(function (f) {
            var v = (credDraft[provider] && credDraft[provider][f.name]) || '';
            return h('div', { key: f.name, className: 'avu-cloud-field' },
              h('label', { className: 'avu-cloud-label' }, f.label + '（' + (f.secret ? '密钥' : '标识') + '）',
                f.configured ? h('span', { className: 'avu-badge avu-badge-ok' }, '已配置') : h('span', { className: 'avu-badge' }, '未配置')),
              h('input', { className: 'avu-input avu-text', type: f.secret ? 'password' : 'text', value: v, autoComplete: 'off', placeholder: f.configured ? '已配置（留空保持不变）' : ('请输入' + f.label), disabled: busy, onChange: function (e) { updateCred(f.name, e.target.value); } }));
          }),
          h('div', { className: 'avu-card-sub' }, '接口设置（保存后立即用于之后的任务）'),
          cur.configKeys.map(function (k) {
            var f = fieldByKey[k] || { key: k, label: k, kind: 'text', description: '' };
            var val = Object.prototype.hasOwnProperty.call(cfgDraft, k) ? cfgDraft[k] : cur.settings[k];
            return h('div', { key: k, className: 'avu-row' },
              h('div', { className: 'avu-row-head' },
                h('label', { className: 'avu-label' }, f.label),
                h('div', { className: 'avu-control' }, h(FieldControl, { field: f, value: val, disabled: busy, onChange: function (v) { updateCfg(k, v); } }))),
              h('div', { className: 'avu-meta' }, '默认：' + fmtValue(cur.defaults && cur.defaults[k] !== undefined ? cur.defaults[k] : data.defaults[k])),
              h('details', { className: 'avu-details' }, h('summary', null, '说明（默认、范围与影响）'), h('div', { className: 'avu-desc' }, f.description)));
          }),
          h('div', { className: 'avu-cloud-actions' },
            h('button', { type: 'button', className: 'avu-btn avu-btn-primary avu-btn-small', disabled: busy, onClick: saveCloud }, '保存'),
            h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: testCloud }, '测试连接'),
            (confirming === ('cloud-clear-' + cur.id))
              ? h('span', { className: 'avu-confirm' }, h('span', null, '确认清除已保存凭据？'), h('button', { type: 'button', className: 'avu-btn avu-btn-small avu-btn-danger', disabled: busy, onClick: clearCloudCreds }, '确认清除'), h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: function () { setConfirming(null); } }, '取消'))
              : h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy || !cur.configured, title: cur.configured ? '清除本机保存的凭据' : '当前没有已保存的凭据', onClick: function () { setConfirming('cloud-clear-' + cur.id); } }, '清除凭据'),
            h('button', { type: 'button', className: 'avu-btn avu-btn-primary avu-btn-small', disabled: busy || (cloud && cloud.enabled && cloud.engine === cur.id), onClick: enableCloud }, (cloud && cloud.enabled && cloud.engine === cur.id) ? '当前云端引擎（已启用）' : '启用并设为当前云端引擎'),
            cloud && cloud.enabled ? h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: useLocal }, '切回本地') : null),
          h('div', { className: 'avu-cloud-note' }, '测试连接使用已保存的凭据与接口设置；修改后请先点「保存」。启用/切回只影响之后的任务。真实连通性以实际请求为准。'),
          testResult ? h('div', { className: testResult.ok ? 'avu-test-ok' : 'avu-test-err' }, testResult.text) : null) : h('div', { className: 'avu-state' }, '没有可用的云端引擎信息。'));

      return h('div', { className: 'avu-models' },
        h('div', { className: 'avu-subtabs', role: 'tablist' },
          h('button', { type: 'button', role: 'tab', className: 'avu-subtab', 'data-active': subTab === 'local' ? '1' : '0', 'aria-selected': subTab === 'local', onClick: function () { setSubTab('local'); } }, '本地引擎'),
          h('button', { type: 'button', role: 'tab', className: 'avu-subtab', 'data-active': subTab === 'cloud' ? '1' : '0', 'aria-selected': subTab === 'cloud', onClick: function () { setSubTab('cloud'); } }, '云端引擎')),
        h('div', { className: 'avu-toolbar' },
          h('span', { className: 'avu-toolbar-note' }, (cloud && cloud.enabled) ? '当前实际转写：云端「' + (activeCloud ? activeCloud.label : cloud.engine) + '」；本地引擎仍可预先配置模型。' : '当前实际转写：本地「' + localLabel + '」；视觉切点默认 lnn（LNN 未下载时回退 HSV 并提示）。'),
          h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: busy, onClick: function () { load(); } }, '刷新')),
        data.busy || data.activeJobs > 0 ? h('div', { className: 'avu-notice' }, '当前有音频转写在进行/排队，音频模型清理已暂时禁用；安装不受影响。') : null,
        data.videoJobs > 0 ? h('div', { className: 'avu-notice' }, '当前有 ' + data.videoJobs + ' 个视频任务正在运行/排队，视觉模型清理已暂时禁用；安装不受影响。') : null,
        error ? h('div', { className: 'avu-error' }, error) : null,
        message ? h('div', { className: 'avu-success' }, message) : null,
        subTab === 'local' ? localView : cloudView);
    }

    function LogsPanel(props) {
      var refreshKey = props && props.refreshKey != null ? props.refreshKey : 0;
      var fsx = useState('all'), filter = fsx[0], setFilter = fsx[1];
      var ds = useState({ items: [], nextCursor: null, total: 0, activeCount: 0, generatedAt: null, historyDegraded: false }), data = ds[0], setData = ds[1];
      var ls = useState(false), loading = ls[0], setLoading = ls[1];
      var ms = useState(false), loadingMore = ms[0], setLoadingMore = ms[1];
      var es = useState(''), error = es[0], setError = es[1];
      var oes = useState(''), moreError = oes[0], setMoreError = oes[1];
      var xs = useState(null), expanded = xs[0], setExpanded = xs[1];
      var dets = useState(null), detail = dets[0], setDetail = dets[1];
      var des = useState(''), detailError = des[0], setDetailError = des[1];
      var dls = useState(false), detailLoading = dls[0], setDetailLoading = dls[1];
      var cs = useState(false), confirmClear = cs[0], setConfirmClear = cs[1];
      var cbs = useState(false), clearing = cbs[0], setClearing = cbs[1];
      var cms = useState(''), clearMsg = cms[0], setClearMsg = cms[1];
      var inflight = useRef(false);
      var pendingReset = useRef(false);
      var generation = useRef(0);
      var detailReq = useRef(0);

      async function load(reset) {
        if (inflight.current) { if (reset) pendingReset.current = true; return; }
        inflight.current = true;
        if (reset) { generation.current += 1; setLoading(true); } else setLoadingMore(true);
        var gen = generation.current;
        try {
          var qs = '/logs?limit=20&status=' + encodeURIComponent(filter);
          if (!reset) qs += '&cursor=' + encodeURIComponent(data.nextCursor || '');
          var r = await apiGet(qs);
          if (gen !== generation.current) return;
          if (reset) {
            setData({ items: r.items || [], nextCursor: r.nextCursor || null, total: r.total || 0, activeCount: r.activeCount || 0, generatedAt: r.generatedAt || null, historyDegraded: r.historyDegraded === true, corruptFile: r.corruptFile || null });
            setError(''); setMoreError('');
          } else {
            setData(function (prev) {
              var seen = {}; var merged = [];
              (prev.items || []).concat(r.items || []).forEach(function (it) { if (!seen[it.jobId]) { seen[it.jobId] = true; merged.push(it); } });
              return { items: merged, nextCursor: r.nextCursor || null, total: r.total || 0, activeCount: r.activeCount || 0, generatedAt: r.generatedAt || prev.generatedAt, historyDegraded: r.historyDegraded === true || prev.historyDegraded, corruptFile: r.corruptFile || prev.corruptFile };
            });
            setMoreError('');
          }
        } catch (e) {
          if (gen === generation.current) { if (reset) setError('日志加载失败：' + errText(e)); else setMoreError('加载更多失败：' + errText(e)); }
        } finally {
          inflight.current = false;
          if (reset) setLoading(false); else setLoadingMore(false);
          if (pendingReset.current) { pendingReset.current = false; load(true); }
        }
      }

      useEffect(function () { setExpanded(null); setDetail(null); setDetailError(''); load(true); }, [filter, refreshKey]);
      useEffect(function () {
        if (!(data.activeCount > 0)) return undefined;
        var stop = false;
        var timer = setInterval(function () { if (!stop) load(true); }, 2000);
        return function () { stop = true; clearInterval(timer); };
      }, [data.activeCount, filter]);

      function toggle(item) {
        var id = item.jobId;
        if (expanded === id) { setExpanded(null); setDetail(null); setDetailError(''); detailReq.current += 1; return; }
        var req = ++detailReq.current;
        setExpanded(id); setDetail(null); setDetailError(''); setDetailLoading(true);
        apiGet('/logs/' + encodeURIComponent(id)).then(function (d) {
          if (req !== detailReq.current) return;
          setDetail(d); setDetailLoading(false);
        }).catch(function (e) {
          if (req !== detailReq.current) return;
          setDetailError('详情加载失败：' + errText(e)); setDetailLoading(false);
        });
      }

      function doClear() {
        setClearing(true); setClearMsg('');
        apiSend('DELETE', '/logs', { confirm: true }).then(function (r) {
          var kept = Number(r.keptActive) || 0;
          setClearMsg('已清空 ' + (Number(r.cleared) || 0) + ' 条日志记录' + (kept ? '（保留 ' + kept + ' 条进行中任务）' : '') + '；任务产物、图片、音频与 timeline 均未删除。');
          setExpanded(null); setDetail(null); detailReq.current += 1; setConfirmClear(false); setError('');
          try { generation.current += 1; } catch (e) { /* ignore */ }
          if (filter === 'all') load(true); else setFilter('all');
        }).catch(function (e) { setClearMsg('清空失败：' + errText(e)); }).finally(function () { setClearing(false); });
      }

      function badge(item) { return item.statusLabel || item.status || '未知'; }
      function bucket(item) { if (item.status === 'queued' || item.status === 'running') return 'active'; if (item.status === 'failed') return 'failed'; if (item.status === 'interrupted') return 'interrupted'; return 'done'; }
      function timeText(v) { var t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toLocaleString() : (v || '—'); }
      function summary(item) {
        var a = [];
        if (item.durationSec != null) a.push(Number(item.durationSec).toFixed(1) + 's');
        if (item.sheetCount != null) a.push(item.sheetCount + ' 张拼图');
        a.push(item.hasTranscript ? '有台词' : '无台词');
        return a.join(' · ');
      }
      var items = data.items || [];
      function statusText(item) { return item.artifactState === 'cleaned' ? '产物已清理（台账摘要保留）' : (item.artifactAvailable ? '产物可查看' : '产物不可用'); }

      return h('div', { className: 'avu-card avu-logs' },
        h('div', { className: 'avu-logs-head' },
          h('div', null,
            h('h2', { className: 'avu-card-title' }, '解析日志'),
            h('div', { className: 'avu-logs-stats' }, '进行中 ' + (data.activeCount || 0) + ' · 累计 ' + (data.total || 0) + ' 条' + (data.generatedAt ? ' · 更新于 ' + timeText(data.generatedAt) : ''), '（独立台账；不随任务产物清理而删除）')),
          h('div', { className: 'avu-logs-actions' },
            h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: loading || clearing, onClick: function () { load(true); } }, loading ? '刷新中…' : '刷新'),
            h('button', { type: 'button', className: 'avu-btn avu-btn-small avu-btn-danger', disabled: clearing, onClick: function () { setConfirmClear(true); setClearMsg(''); } }, clearing ? '清空中…' : '清空日志'))),
        h('div', { className: 'avu-logs-toolbar' },
          h('span', { className: 'avu-parse-meta', style: { margin: 0 } }, '状态筛选'),
          h('select', { className: 'avu-input avu-logs-filter', value: filter, onChange: function (e) { setFilter(e.target.value); } },
            h('option', { value: 'all' }, '全部'),
            h('option', { value: 'active' }, '进行中'),
            h('option', { value: 'failed' }, '失败'),
            h('option', { value: 'done' }, '已完成'),
            h('option', { value: 'interrupted' }, '已中断'))),
        confirmClear ? h('div', { className: 'avu-logs-confirm', role: 'alertdialog' },
          h('div', null, '确定清空解析日志台账/历史记录吗？这会删除台账中的历史摘要（约 1000 条上限），但不会删除任务产物、图片、音频或 timeline；进行中的任务会保留。'),
          h('div', { className: 'avu-logs-actions', style: { marginTop: 7 } },
            h('button', { type: 'button', className: 'avu-btn avu-btn-small avu-btn-danger', disabled: clearing, onClick: doClear }, clearing ? '清空中…' : '确认清空'),
            h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: clearing, onClick: function () { setConfirmClear(false); } }, '取消'))) : null,
        clearMsg ? h('div', { className: 'avu-logs-msg' }, clearMsg) : null,
        data.historyDegraded ? h('div', { className: 'avu-notice' }, '历史台账已损坏/已重建，原文件已保留' + (data.corruptFile ? '（' + data.corruptFile + '）' : '') + '；已从当前产物目录只读回填可恢复记录。') : null,
        error ? h('div', { className: 'avu-error' }, error, ' ', h('button', { type: 'button', className: 'avu-btn avu-btn-small', onClick: function () { load(true); } }, '重试')) : null,
        loading && items.length === 0 ? h('div', { className: 'avu-logs-empty' }, '正在加载解析日志…') : null,
        !loading && items.length === 0 && !error ? h('div', { className: 'avu-logs-empty' },
          filter === 'all' ? h('div', null, '还没有解析任务。在上方提交本地音频/视频后，任务会显示在这里；历史台账保留最近约 1000 条。') : h('div', null, '没有匹配记录。 ', h('button', { type: 'button', className: 'avu-btn avu-btn-small', onClick: function () { setFilter('all'); } }, '清除筛选'))) : null,
        items.length ? h('div', { className: 'avu-log-list' }, items.map(function (item) {
          var open = expanded === item.jobId;
          return h('div', { key: item.jobId, className: 'avu-log-item' },
            h('button', { type: 'button', className: 'avu-log-row', 'aria-expanded': open, disabled: clearing, onClick: function () { toggle(item); } },
              h('div', { className: 'avu-log-row-top' },
                h('span', { className: 'avu-log-badge', 'data-bucket': bucket(item) }, badge(item)),
                h('span', { className: 'avu-log-kind' }, (item.inputKind === 'url' ? '链接' : '本地') + (item.platform ? ' / ' + item.platform : '') + ' · ' + (item.mediaKind === 'audio' ? '音频' : '视频')),
                h('span', { className: 'avu-log-title' }, item.sourceLabel || '（未命名）')),
              h('div', { className: 'avu-log-meta' }, timeText(item.updatedAt) + ' · 阶段 ' + (item.stage || '—') + (item.status === 'failed' && item.failureCode ? ' · ' + item.failureCode : '') + ' · ' + summary(item) + ' · ' + statusText(item)),
              h('div', { className: 'avu-log-meta' }, h('span', { className: 'avu-log-id' }, item.jobId)),
              h('div', { className: 'avu-log-meta' }, item.reason ? ('原因：' + item.reason.slice(0, 240)) : '点击展开详情（产物目录、失败原因、run.log 尾部）'),
              open ? h('div', { className: 'avu-log-detail', onClick: function (e) { e.stopPropagation(); } },
                detailLoading ? h('div', null, '正在加载详情…')
                  : detailError ? h('div', { className: 'avu-error' }, detailError)
                  : detail ? h('div', null,
                    h('div', null, h('strong', null, '状态：'), badge(detail), ' · 阶段 ' + (detail.stage || '—') + (detail.endedAt ? ' · 结束 ' + timeText(detail.endedAt) : '')),
                    h('div', null, h('strong', null, '产物目录：'), detail.artifactDir || (detail.artifactState === 'cleaned' ? '（产物已清理）' : '（不可用/不在允许的产物目录内）')),
                    (detail.failedStage || detail.failureCode || detail.reason) ? h('div', null, h('strong', null, '失败信息：'), (detail.failedStage ? '阶段 ' + detail.failedStage + ' ' : '') + (detail.failureCode ? '[' + detail.failureCode + '] ' : '') + (detail.reason || '')) : null,
                    detail.logAvailable && detail.recentLog ? h('div', null,
                      h('div', null, h('strong', null, 'run.log 尾部：'), detail.recentLog.lines + ' 行 / ' + detail.recentLog.totalBytes + ' B' + (detail.recentLog.truncated ? '（已截断，最多 200 行/64KB）' : '') + ' · 已脱敏'),
                      h('pre', { className: 'avu-log-pre' }, detail.recentLog.text)) : h('div', null, h('strong', null, 'run.log：'), detail.artifactState === 'cleaned' ? '产物已清理，无可用日志（台账摘要保留）' : '不可查看')
                  ) : null
              ) : null
            ));
        })) : null,
        moreError ? h('div', { className: 'avu-error' }, moreError) : null,
        data.nextCursor && items.length ? h('div', { className: 'avu-logs-more' },
          h('button', { type: 'button', className: 'avu-btn avu-btn-small', disabled: loadingMore || loading, onClick: function () { load(false); } }, loadingMore ? '加载中…' : '加载更多')) : null);
    }

    function AudioParseView() {
      var is = useState(''), input = is[0], setInput = is[1];
      var js = useState(null), job = js[0], setJob = js[1];
      var es = useState(''), error = es[0], setError = es[1];
      var bs = useState(false), busy = bs[0], setBusy = bs[1];
      var lrs = useState(0), logRefresh = lrs[0], setLogRefresh = lrs[1];

      async function start() {
        var value = String(input || '').trim();
        if (!value) { setError('请填写本地音频或视频文件的完整路径'); return; }
        setBusy(true); setError(''); setJob(null);
        try {
          var r = await apiSend('POST', '/parse', { input: value });
          setJob({ jobId: r.jobId, status: r.status, stage: r.stage });
          // R1 (0.18.2): a successful submit makes the embedded log refresh immediately, so the new
          // active row appears and its 2s polling starts without a manual refresh. Failures never reach here.
          setLogRefresh(function (n) { return n + 1; });
        } catch (e) { setError('提交解析失败：' + errText(e)); }
        finally { setBusy(false); }
      }

      var jobId = job && job.jobId;
      var active = !!(job && (job.status === 'queued' || job.status === 'running'));
      useEffect(function () {
        if (!jobId || !active) return undefined;
        var stop = false;
        var timer = setInterval(function () {
          apiGet('/parse/' + encodeURIComponent(jobId)).then(function (d) {
            if (stop) return;
            if (d.status !== 'queued' && d.status !== 'running') { clearInterval(timer); }
            setJob(d);
          }).catch(function (e) {
            if (stop) return;
            clearInterval(timer);
            setError('查询进度失败：' + errText(e));
          });
        }, 700);
        return function () { stop = true; clearInterval(timer); };
      }, [jobId, active]);

      var running = !!(job && (job.status === 'queued' || job.status === 'running'));
      var failed = !!(job && job.status === 'failed');
      var tr = job && job.transcript ? job.transcript : null;
      var ok = !!(tr && tr.status === 'ok');
      var timings = ok && tr.timings && tr.timings.totalMs != null ? ' · 总耗时 ' + tr.timings.totalMs + ' ms' : '';
      var sentences = ok && Array.isArray(tr.sentences) ? tr.sentences : [];

      return h('div', { className: 'avu-parse' },
        h('div', { className: 'avu-card' },
          h('h2', { className: 'avu-card-title' }, '本地音频解析'),
          h('p', { className: 'avu-parse-desc' }, '输入本地音频或视频文件的完整路径。插件只提取音轨做 VAD + 语音识别，生成文本与时间轴产物；不调用模型、不生成回答，也不支持链接。'),
          h('div', { className: 'avu-parse-row' },
            h('input', { className: 'avu-input avu-parse-input', type: 'text', value: input, placeholder: '例如 D:/videos/clip.mp4 或 D:/audio/talk.m4a', spellCheck: false, disabled: running || busy, onChange: function (e) { setInput(e.target.value); }, onKeyDown: function (e) { if (e.key === 'Enter' && !running && !busy) start(); } }),
            h('button', { type: 'button', className: 'avu-btn avu-btn-primary', disabled: running || busy, onClick: start }, running ? '解析中…' : (busy ? '提交中…' : '开始解析'))),
          error ? h('div', { className: 'avu-error' }, error) : null,
          running ? h('div', { className: 'avu-parse-progress' }, h('span', { className: 'avu-parse-dot' }), '正在解析（' + (job.stage || job.status) + '）… 只处理音轨，完成前请稍候。') : null,
          failed ? h('div', { className: 'avu-error' }, '解析失败' + (job.failedStage ? '（阶段：' + job.failedStage + '）' : '') + '：' + (job.reason || '未知原因')) : null,
          tr ? h('div', null,
            ok ? h('div', { className: 'avu-parse-meta' }, '引擎：' + tr.engine + (tr.model ? ' · 模型：' + tr.model : '') + (tr.language ? ' · 语言：' + tr.language : '') + ' · ' + (tr.sentenceCount || 0) + ' 句' + timings) : h('div', { className: 'avu-error' }, '转写失败：' + (tr.error || '未知原因')),
            ok ? h('div', { className: 'avu-parse-meta' }, '产物目录：' + (job.artifactDir || '（未知）') + '　·　' + (tr.transcriptFile || 'audio/transcript.json')) : null,
            ok && tr.text ? h('pre', { className: 'avu-transcript' }, tr.text) : null,
            sentences.length ? h('div', { className: 'avu-parse-sentences' }, sentences.map(function (s, i) {
              return h('div', { key: s.index || i, className: 'avu-parse-sentence' },
                h('span', { className: 'avu-parse-time' }, Number(s.start).toFixed(2) + '–' + Number(s.end).toFixed(2) + 's'),
                s.text);
            })) : null) : null),
        h(LogsPanel, { refreshKey: logRefresh }),
        h('div', { className: 'avu-card' },
          h('h2', { className: 'avu-card-title' }, '说明'),
          h('p', { className: 'avu-parse-desc' }, '· 只接受本地文件路径（不支持 http/抖音/B站链接）；视频会先抽取音轨，不生成拼图。'),
          h('p', { className: 'avu-parse-desc' }, '· 使用与 av_analyze(audio:true) 相同的本地转写链路（Silero VAD + SenseVoice/Paraformer）；不做说话人分离、情绪识别或音频事件。'),
          h('p', { className: 'avu-parse-desc' }, '· 首次使用音频引擎时可能自动下载 ASR 模型，可在「模型管理」查看状态。'),
          h('p', { className: 'avu-parse-desc' }, '· 任务产物写入插件 results/<名称>_<时间戳>/：audio/ 下只有一份 transcript.json（0.16.0 起仅句级 index/text + 可选平台 chapters/summary；完整时间轴在 timeline.transcript），根目录为 run.log、job.json、timeline.json。')));
    }

    function AvuPage() {
      var ts = useState(DEFAULT_TAB), tab = ts[0], setTab = ts[1];
      var vs = useState(''), version = vs[0], setVersion = vs[1];
      useEffect(function () { apiGet('/config').then(function (d) { setVersion(d.version || ''); }).catch(function () {}); }, []);
      return h('div', { className: 'avu-page' },
        h('style', null, CSS + EXTRA_CSS + LOG_CSS),
        h('div', { className: 'avu-shell' },
          h('header', { className: 'avu-head' },
            h('div', null,
              h('h1', { className: 'avu-title' }, '音画理解（avu）'),
              h('p', { className: 'avu-sub' }, '本地视频粗看 / 按需精看 · 本地音频转写与解析' + (version ? ' · v' + version : '')),
              h('p', { className: 'avu-sub' }, '本地解析、参数设置与模型管理都在这里；插件页不再提供配置卡片。')),
            h('div', { className: 'avu-tabs', role: 'tablist' },
              TABS.map(function (t) {
                return h('button', { key: t[0], type: 'button', role: 'tab', 'aria-selected': tab === t[0], className: 'avu-tab', 'data-active': tab === t[0] ? '1' : '0', onClick: function () { setTab(t[0]); } }, t[1]);
              }))),
          h('div', { className: 'avu-body' },
            tab === 'audio-parse' ? h(AudioParseView) : null,
            ['video', 'audio', 'advanced'].map(function (sec) {
              return h('div', { key: sec, style: { display: tab === sec ? 'block' : 'none' } }, h(SettingsView, { section: sec }));
            }),
            tab === 'models' ? h(ModelsView, { onGoAdvanced: function () { setTab('advanced'); } }) : null)));
    }

    module.exports.name = PACKAGE + '-client';
    module.exports.inject = ['slots'];
    module.exports.apply = function apply(ctx) {
      // S4.2: sidebar entry + main panel. The old plugin-page config card is intentionally NOT registered.
      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: function () { return '音画理解（avu）'; } }, AvuIcon);
      });
      ctx.slots.inject('main', function () {
        return ctx.slots.register({ name: 'main', key: PANEL_ID, children: {}, inject: function () { return {}; } }, AvuPage);
      });
    };
    module.exports.FIELDS = FIELDS;
    module.exports.GROUPS = GROUPS;
    module.exports.TABS = TABS;
    module.exports.DEFAULT_TAB = DEFAULT_TAB;
    module.exports.SECTION_GROUPS = SECTION_GROUPS;
    module.exports.PANEL_ID = PANEL_ID;
    module.exports.API_PREFIX = API;
    return module.exports;
  },
});
