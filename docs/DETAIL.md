# 音画理解（avu）

`dsh-av-understand` 是 DSH 的全局 Host 插件，在任意会话中提供三个工具。0.4.0 起插件**只做确定性的取源、抽帧、切镜、拼图与落盘，不调用视觉模型**；描述、是否精看、看哪里、回答都由调用模型直接观看返回图片后自行完成。S4.1（0.9.0）起额外内聚了本地音频转写（Paraformer / SenseVoice small·int8 + Silero VAD），只返回文本与句级时间戳，同样不调用生成模型。

> 当前版本：**0.15.1**（2026-12-27 交接前阻断修复 H-1/H-2/M-1/L-1；0.15.0 的 T4 发布候选已被取代）。S4.4（0.12.0）起视觉切点权重 LNN/TRNN 不再随包分发，改由侧栏模型管理按需下载（固定 URL + sha256），缺 LNN 时粗看回退 HSV 并提示。0.12.1 起转写只保留句级时间与一份 `audio/transcript.json`；**0.13.0 起工具对模型只返回图片块、音频台词、必要警告和产物 `timeline.json` 路径提示**，详细时间轴不再直接返回。

- **av_analyze**：提交本地视频路径、本地纯音频文件（mp3/wav/m4a 等，S4.1 起），或抖音/B站视频链接（也可直接粘贴包含链接的分享文案）。插件内部完成链接识别、取源、下载校验、探针、抽帧、切镜、拼图与可选平台封面，**0.13.0 起只返回精简结果给模型**：`{jobId,status,stage,artifactDir,text,images}`；`images` 是**按“平台封面 cover（若有）→ 粗看拼图 sheet-1…”严格排序的图片**（0.7.1 起不单独返回固定首帧）；`text` 只含图片数量、必要警告、音频台词（若请求）与 `timeline.json` 路径提示（详见 0.13.0 节）。完整粗看时间轴在 `<artifactDir>/timeline.json`，不再直接返回。视频可传 `audio:true`，台词在粗看后追加；纯音频文件自动只做转写（状态 `audio_ready`、无图片/无 coarse）。超过等待上限时返回当前阶段，任务继续在后台执行。
- **av_status**：续查任务阶段；完成时返回与 `av_analyze` 相同的精简结果（不重复附图；`text` 中提示 `timeline.json` 路径）；失败时给出失败阶段、错误分类（`failureCode`）、`retryable`/`hint` 与原因。完整时间轴在产物 `timeline.json`。
- **av_inspect**：模型点名一个时间段（`from`/`to` 秒）或一组精确时刻（`times` 秒数组）和问题（必填）；默认 `mode='adaptive'` 按画面变化自适应（静态约 2s 一帧、动作区加密、尖峰必取），也可 `mode:'uniform'` 回滚旧固定等间隔档；**0.13.0 起只返回精简结果**（`{jobId,status,stage,artifactDir,text,images}`：本次放大拼图 + 简短提示），完整的 `deepView`（frames/sampling/activity/图号格号映射等）追加到产物 `timeline.json` 的 `deepViews[]`，不覆盖粗看。插件不生成 answer；问题只作为关注点记录。纯音频任务（`audio_ready`）没有画面，`av_inspect` 会明确拒绝并提示看 `timeline.json` 的 `transcript` / 台词。

每次提交的下载原视频、拼图、时间轴、日志都保存在 `<outputRoot>/<名称>_<时间戳>/` 下，方便回看。**0.11.0 起 `outputRoot` 默认是插件目录下的 `results/`**；任务目录内 `video/` 直接放 `sheet-N.png` 与 `inspect-N.png` 拼图（及链接任务的 `cover.png`），`audio/` 放唯一转写产物 `transcript.json`（`text` 全文 + 句级 `sentences[]`；0.12.1 起不再写 `transcript.txt`），根目录直接放 `run.log`、`job.json`、`timeline.json`。旧版产物位置（`sheets/`、`inspect/deep-XXX/`、`logs/`、`fixed/`、根目录 `transcript.*`）不再由新任务创建。

## 图片顺序与时间映射（0.4.0）

- `coarse.images[]` 是权威顺序表：`imageIndex` 从 1 开始，等于本次返回 `images` 数组的位置。`role` 为 `cover` / `sheet`（0.7.1 起无 `first`，旧 timeline 仍可能有）。
- 链接任务：`cover`（平台封面，`isVideoFrame:false`，仅排在时间轴最前，**不是视频 0s 画面**）→ `sheet-1…`。本地视频没有平台封面，从 `sheet-1` 开始。0.7.1 起不再单独抽取/返回 fixed 首帧（不写 `fixed/first.png`，本地任务 `fixedFrames=[]`、不建 `fixed/`）；片头画面由编号 1 的抽样帧代表（frameAt 以时间轴为准，未必恰为 0s）。封面下载失败不阻断任务，`coarse.fixed.cover='unavailable'`，此时图片序号顺延，文本与 `coarse.images[]` 仍一致。
- 这些映射（`coarse.images[]`、`shots[]`、`frames[]`、统一编号等）保存在 `timeline.json` 中；**0.13.0 起模型文本不再逐条列出镜头/帧/预算/帧号表**，只返回图片块与必要提示。`shots[].sheet` + `shots[].cell`（或 `frames[]`）对应拼图上的实际格子；图号不是格号，粗看统一编号 `frameNo`（0.7.1：封面 0（如有）/ 抽样 1..N 跨张连续）也不占 imageIndex 的位。
- `av_status` 不重复附图但保留同一套映射；`av_inspect` 的 `deepViews[].images[]` 同样以 1 起的 `imageIndex` 标识本次返回的放大拼图，`frames[]` 带 `sheet`、`cell`、起止秒与 `frameAt`。
- 0.4.0 起 `fixedFrames[]`、`shots[]` 不再有 `description` / `descriptionStatus`，`coarse` 不再有 `description`，`deepViews[]` 不再有 `answer` / `model` / `status`；`schemaVersion` 升为 `avu.timeline.v2`，没有 `describing` 阶段。

## 粗看抽帧（0.7.1 / S3.4 低变化时间底网）

- **只看粗看**：`av_inspect` 的 adaptive 2s 静态底网、uniform、times 都不变（编号语义也不变）。
- **时长 min–max 档表**：≤30s 10–30、30s<d≤3min 15–40、3min<d≤10min 24–40、10min<d≤20min 35–50、>20min 40–60。min 是硬底线、max 是硬顶（替换 0.6.0 按时长递减的 maxFrames/factor 机制）。
- **固定 3×5 网格**（avu 自有 `src/coarseRender.js`）：3 列×5 行=15 格/张、同格同尺寸（16:9 默认 798×737，单格 265×146）、所有张同骨架；最后一张不足 15 格是灰色无编号占位条。`maxSheets` 默认 4（1–4）→ 容量 60；有效 maxFrames = min(档表 max, maxSheets×15)；容量 < 该档 minFrames 时在扫描前明确报错。
- **锚点** = 真切点（runStoryboard lnn 链路；不能用 planOnly，会改成 hsv 切点；S4.4 起 LNN 权重未下载时整条 lnn 链路回退 HSV 并记录 `timeline.sceneDetector.note`）+ 积分点（同一次 mc scan 的 `integralMarks`）+ 0/片尾；每段先一个中点（`source:'anchor'`）。`integralSeconds` 全档统一 6，不再拉长。
- **floor**（`coarseFloorSec` 默认 5，2–30，0=关）：每个原始锚点段 >该值 → 对半分，两半中点各取一帧（原中点替换，净 +1，`source:'floor'`），不递归，段长从长到短优先，受 maxFrames 硬顶（舍弃记 skipped）。之后仍 <minFrames 时继续拆当前最长单位（`source:'min'`）。min 之上的剩余名额才做高分补位（`source:'fill'`，`score ≥ result.threshold` × mc 刻度，间距 ≥1/源fps）。锚点超 max 时按 storyboard 同款合并最短邻段（`anchorMerged`）。
- **统一编号 frameNo（仅粗看；0.7.1 起）**：平台封面（如有）=0 → 粗看抽样帧=1..N（按时间跨 sheet 连续不重置）；拼图左上角烧录的数字=frameNo（不是格号）；`shots[]/frames[]` 带 frameNo；`fixedFrames[]` 只有可选 cover（frameNo 0）。`coarse.numbering='cover0-sampled1'`。保留 `sheet`、`cell`（每张 1..15）、`imageIndex`（images 顺序）。文本每条 shot：`编号 N | 图 M 格 K | start-end s | frameAt | WxH | source`。**0.7.1 起无 fixed 首帧**（不写 fixed/first.png；本地 fixedFrames=[]）。0.7.0 的旧 timeline 无 numbering 标记（抽样 2..N）按旧口径显示。
- **`coarse.sampling`**：`tier,durationSec,minFrames,tierMaxFrames,maxFrames,maxSheets,capacity,floorSec,integralSeconds,budget,maxCanvasSide,counts{anchor,floor,min,fill},anchorCount,anchorMerged,floor{sec,enabled,longSegments,added,skipped},minSplit{target,added,reached},fill{added,threshold}`；另有 `coarse.floor`、`coarse.marks[]`、`coarse.threshold`、`coarse.layout={kind:'avu-grid',cols:3,rows:5,cellsPerSheet:15}`；旧 `factor` 已移除，`coarse.strategy` 不再写。`coarse.sheets[]` 每项加 `cols,rows,filled,capacity,cells[].frameNo`。
- **实测**：《一日一年》169.088s / 30fps：32 刀+2 积分点=35 锚点段；19 段 >5s；floor 名额 5 个 → 按最长取 5 段（含花段 41.533–61）→ 40 帧、3 张（15+15+10）、frameNo 1..40；花段帧 46.400 与 56.133（旧版只有 51.267 一格）。skipped=14、min=0、fill=0；无 fixed 首帧、imageIndex 1..3（3 张拼图）。
- **兼容**：schemaVersion 仍 `avu.timeline.v2`；旧 timeline 无 frameNo 时数据仍可读（0.13.0 起模型文本不再输出帧号表）。已退役（不在 schema/设置页）：`maxFrames`、`durationTiers`、`strategy`。`budget`/`maxCanvasSide` 仍用于 3×5 fitCanvas。
- **已知边界**：floor 只看时间不看语义；一次不递归；阈值未单独标定；极短源片受 1 源帧物理下限；不做口播/图文分类。粗看耗时增加（169s 实测约 8.4s：storyboard 3.4s + scan 2.7s + render 2.2s）。

## 侧栏可视化设置页（0.10.0 / S4.2；字段口径沿用 0.7.1–S3.4）

- **入口**：DSH 左侧栏「音画理解（avu）」（`sidebar.panellist`，id=`av-understand`）+ 主面板（`main`，key=`av-understand`）。**插件页配置卡片已移除**：`client.js` 只注册侧栏入口与主面板，不注册 `plugins.row.config`，插件详情页“设置”标签下没有 avu 配置卡片/按钮。`dsh.client.immediately=true` 保证入口在启动阶段加载。
- **0.11.0 / S4.3 banner 五分区**：`音频解析`（默认主页）/ `视频` / `音频` / `模型管理` / `高级设置`。旧的“设置”标签拆为视频（来源与热评、粗看抽帧、精看策略、精看进阶阈值、精看次数与等待、精看放大图）、音频（ASR/VAD）、高级设置（基础设施）；三个设置分区合计 41 个行为/基础设施配置项（0.15.0 起含「旧产物自动清理」2 项），另有 12 个云端 ASR 配置项在模型管理页（T2；全部 schema 共 53 项），每项显示当前生效值、默认值、范围/步长与中文说明（可展开），支持修改、撤销、单项“恢复默认”、保存；分区各自保留草稿。保存经 `configEditor.edit` 写回同一份 profile 配置；volatile 项即时生效，基础设施项保存后插件自动重载；恢复默认发送 `null` 以删除覆盖。
- **音频解析主页**：输入本地音频或视频路径，插件直接提取音轨并做 VAD + 语音识别，只生成文本与时间轴产物，**不调用模型、不生成回答**；状态 `audio_ready`，产物在 `<插件目录>/results/<名称>_<时间戳>/`（`audio/transcript.json`（唯一转写产物：`text` 全文 + 句级 `index/start/end/text`），根目录 `timeline.json`/`job.json`/`run.log`，`video/` 为空）。内部为 `audioOnly` 任务：对视频文件也只处理音轨，不抽帧、不建 coarse；与 `av_analyze` 的 `audio:true`（画面后再转写）区分。只接受本地路径，不支持链接。
- **模型管理（0.14.0 / T2 改版）**：顶部「本地引擎 / 云端引擎」两个页签。**本地引擎**：SenseVoice 多语 / Paraformer 中文两张引擎卡片（点击选中、非当前默认可「设为默认」写 `audioEngine`、当前默认有徽标），目录卡常驻显示实际 `<audioDataRoot>/models` 与视觉目录并提供「更改目录」跳高级设置；下方按引擎列出音频模型（Silero VAD、SenseVoice small·int8、Paraformer 中文、CT-Transformer 标点）的名称/用途/大小/sha256/已安装/实际占用/下载进度/失败原因/适用引擎/目录，可下载安装（进度、失败提示）、清理（二次确认）；清理限制：Silero VAD（两种引擎必需）、当前默认引擎需要的模型、下载中的模型、引擎忙或有音频任务运行/排队时拒绝并给出原因。**视觉模型（LNN/TRNN，S4.4）**不再内置：本地页独立卡片展示名称/用途/文件大小/sha256/固定下载源/目录/状态（未安装/下载中/已安装/失败/损坏），可下载/重试/清理（二次确认）；下载中或有视频任务运行/排队时禁止清理。**云端引擎**：5 家服务商卡片（已配置/未配置、当前云端引擎高亮）+ 选中后的凭据与设置面板，可保存、清除凭据、测试连接、启用并设为当前云端引擎、切回本地；详见 0.14.0 章节。
- **后端**：`src/settingsRoutes.js` 在 webServer 上注册 `/dsh-av-understand` 前缀路由：`GET/PUT /config`、`GET /models`、`POST /models/install`、`GET /models/install/:taskId`、`POST /models/remove`、`POST /parse {input}`、`GET /parse/:jobId`，以及 T2 的 `GET /cloud`、`PUT /cloud/credentials`、`POST /cloud/credentials/clear`、`POST /cloud/test`。配置用同一份 schemastery `Config` 校验；模型状态用 `ModelStore`；安装任务只在内存中跟踪进度/错误；`/parse` 提交 `manager.submit(input,{audioOnly:true})` 并返回任务状态/产物目录/转写结果。
- **客户端**：`client.js` 用 React slot 组件实现（自写控件，不导入宿主 Client 包），样式使用 `--dsw-alias-*` 主题 token；设置页数据写入/读取均走上面的 Host 路由。
- **验证**：开发记录与验收证据在工作区维护，不随发布包分发。

侧栏“设置”页的分组与 0.7.1–S3.4 的字段口径一致，每项都有相同口径的详细中文说明：

- `maxInspectsPerJob`（默认 0 = 不限；0–10000）：每个任务的精看次数上限；正整数则超限明确拒绝且不产生新 `deepView`/图片，检查发生在参数校验与抽帧之前（adaptive/times 同样受限）。`times/maxSheets` 不绕过它。用户明确要求更多次时可在 `av_inspect` 临时传 `maxInspects`。
- `inspectMode`（默认 `adaptive`；`adaptive`/`uniform`）：`adaptive` 按画面变化自适应——静态画面约每 2 秒一帧（`inspectStaticSec`），动作/变化区加密并优先保留高分尖峰；`uniform` 是旧的固定等间隔回滚档，不扫描、行为与 0.5.0 一致。只在想完全复现旧版或排查问题时选 `uniform`；工具参数 `mode` 可临时覆盖，不写回。
- `inspectFps`（默认 4，范围 **0.25–8**）：`adaptive` 下是“最快采样密度上限”，相邻取样最小间隔 = 1/fps（并受源帧率约束，不会密于源帧率），静态画面实际按 `inspectStaticSec` 更稀地取帧；`uniform` 下仍是均匀帧率（每 1/fps 秒一格）。调大→动作区允许更密、易抓快速中间态，但总帧数受 `inspectMaxFrames` 限制，看图开销随帧数增长；调小→更省帧但可能漏掉 0.25 秒内快动作，静态底网仍约 2 秒一帧。它与 `inspectMaxFrames`、`inspectStaticSec`、`inspectMotionEquivSec` 互相影响。
- `inspectMaxFrames`（默认 12；**adaptive 允许 1–48，uniform 仍 4–48**，超出范围按上下限夹取）：单次精看总帧数上限。adaptive 超限时优先保留尖峰（peak）/运动（motion）点，先裁补位/底网点；调大→更多中间态但更贵；调小→更省图。它与 `inspectMaxSheets` 无关（多张不抬高总帧数上限）；`times` 模式不使用本项（独立 48 点上限）。
- `inspectMaxSheets`（默认 1，范围 1–3）：单次精看最多几张放大拼图；工具参数同样只允许 1–3（0/4 明确拒绝）。总帧数不变时按时间顺序尽量均分（24 帧→2 张各 12 格、48 帧→3 张各 16 格），每格更大更清晰，不增加总帧数上限、不改变去重/阈值。调大→单格更清楚、图片数/开销增加；调小→更紧凑但格子更小。
- `inspectStaticSec`（默认 2，范围 1–10）：adaptive 静态底网间隔；窗口内等距取中点（0–3 秒→0.75/2.25 秒）。调小→静态区也更多帧、更费图；调大→更省图但可能漏掉静态区内的细小变化（字幕翻页、表情微动）。uniform 不使用本项；与 `inspectFps`、`inspectMaxFrames`、`inspectPeakAbs/fillFloor` 互相影响。
- `inspectMotionFloor`（默认 5，0–100；**进阶阈值，通常保持默认**）：积分去噪地板，每帧只有超过它的部分计入运动积分（压掉静态 0–6 分晃动/压缩噪声）。调高→更不敏感、动作区更稀更省图，但慢速连续运动可能不触发；调低→更敏感但静态噪声可能带来多余帧。与 `inspectMotionEquivSec`、`inspectPeakAbs/fillFloor`、`inspectFps` 互相影响。
- `inspectMotionEquivSec`（默认 0.75，0.1–5；**通常保持默认**）：积分阈值等价秒数，T = 4 × 30 × 本值（分数·帧）；积分每满 T 且距上一个运动点 ≥1/fps 就取一个 motion 点。调低→动作区更密更费图；调高→更稀更省图但可能漏掉连续变化。与 `inspectMotionFloor`、`inspectFps`、`inspectMaxFrames`、`inspectStaticSec` 互相影响。
- `inspectPeakAbs`（默认 15，1–100；**通常保持默认**）：尖峰必取的绝对分地板（在 ±`inspectPeakHalfWindowSec` 内局部最大且分数 ≥ 本值的帧，按分数优先保留）。调高→更严格、小变化不算尖峰（省帧但可能漏抓）；调低→易抓小变化但静态噪声（实测静态最高约 6 分）可能误入。与 `inspectPeakHalfWindowSec`、`inspectFillFloor`、`inspectFps`、`inspectMaxFrames` 互相影响。
- `inspectPeakHalfWindowSec`（默认 0.2，0.05–2；**通常保持默认**）：尖峰局部最大窗口半宽；分数相同的平顶只取最早一帧。调小→相邻近的高分帧更易各自成峰（更密/可能重复）；调大→只留稀疏大峰（省帧但压掉邻近小峰）。与 `inspectPeakAbs`、`inspectFps`（峰间仍需 ≥1/fps）、`inspectMaxFrames` 互相影响。
- `inspectFillFloor`（默认 10，0–100；**通常保持默认**）：高变化补位的最低分；有余量时按分数从高到低补入 ≥ 本值且与已选点间隔 ≥1/fps 的帧；静态窗口分数都低于本值，不补位。调低→补位更多更密更费图；调高→补位更少更省图但低谷变化可能不补。与 `inspectFps`、`inspectMaxFrames`、`inspectPeakAbs`、`inspectMotionEquivSec` 互相影响。
- `waitMs`（默认 150000）：`av_analyze` 同步等待上限。
- `fetchHotComments`（默认 false）：链接任务是否额外请求平台热评；关闭时不请求评论接口，`metadata` 不含热评字段。
- `coarseFloorSec`（默认 5，0=关闭，开启时 2–30）：粗看低变化时间底网；`integralSeconds`（默认 6，1–30，全档统一不再拉长）：积分锚点等价秒数；`maxSheets`（默认 4，1–4，3×5=15 格/张的容量）；`budget`（2400000）/ `maxCanvasSide`（1900）：3×5 均匀网格像素预算/长边（S3.5，16:9 默认 1302×1221、单格 433×243）。
- 已退役（不在 schema/设置页）：`maxFrames`、`durationTiers`、`strategy`。
- `inspectStrategy`（默认 full）：仅 uniform 回滚档透传 storyboard；adaptive/times 用精确渲染层固定等大网格，不使用本项。`inspectBudget`（默认 1200000）/ `inspectMaxCanvasSide`（默认 1300）：精看每张像素预算与长边上限；uniform 透传 storyboard，adaptive/times 用于精确渲染画布尺寸。

用户明确要求多抽几次、抽得更密/更稀、换模式或分多张时，模型可在 `av_inspect` 临时传 `mode`、`fps`（0.25–8）、`maxFrames`（adaptive 1–48 / uniform 4–48）、`maxSheets`（1–3）、`maxInspects`（0=不限或正整数）、`times`；不传则用配置值，**参数覆盖不写回配置**。`outputRoot`、音频模型数据根/下载源、浏览器与 ffmpeg/ffprobe 路径等基础设施项现也在侧栏页的「高级 / 基础设施」分组里修改（`cordis.patch.yml` 仍是底层持久化）。`describe`、`describeMaxTokens`、`inspectMaxTokens`、`visionModel` 已移除。

## 精看抽帧策略（0.6.0 / S3.3）

- **adaptive 默认**：对点名窗口调用 avu 内嵌视觉层的 `scanShots`（只用归一 `stats:[{t,score}]`，摘要写入 `activity`），再由纯函数规划器 `src/inspectPlan.js` 四步取点：① 静态底网 `staticEverySec=2` 秒等距中点（同时受 `minGap=1/fps` 约束）；② 运动积分 `acc += max(0, score - motionFloor)`，`T=4×30×motionEquivSec=90`，acc≥T 且当前帧分数大于去噪地板、距上一个 motion 点 ≥minGap 才取 motion 点并清零；③ 尖峰必取：±0.2s 内局部最大且 score≥15 的帧按分数优先、彼此 ≥minGap；④ 高变化补位：剩余名额按分数从高到低补入 score≥10 且间隔 ≥minGap 的帧（静态窗口不补位）。合并时同 minGap 内保留优先级 peak>motion>base；超过 `maxFrames` 时先裁 fill，再 base（高变化簇里的底网点先裁），再最低分 motion/peak；最终按时间升序并记录每点来源 `base/motion/peak/fill`（`sampling.counts/points`）。
- **精确渲染**：`src/inspectRender.js` 按规划时刻调用 `frames.extractFramesBatched`（稀疏时其内部走 `extractFrameWithFallback`）取帧，再 `sheet.composePacked` + `sheet.encodePngBuffer` 拼图编号编码，**不走 `runStoryboard/fillGaps`**。运行时只检查内嵌 `scanShots/fitCanvas/extractFramesBatched/extractFrameWithFallback/composePacked/encodePngBuffer` helper 齐全；helper 缺失、取帧不完整、拼图/编码失败都明确报错，不静默回退（0.8.0 起不再依赖或校验外部 storyboard 版本）。`scanShots` 不可用/失败/无分数时 adaptive 报“可重试”的中文错误，不回退等间隔（可重试或临时 `mode:'uniform'`）。
- **frameAt 与区间**：`frameAt` 按 ffmpeg 源帧语义 `ceil(T×源fps)/源fps` 计算并钳制到最后一个真实源帧（实际偏差 ≤1/源fps；30fps 下 5.83→5.833、0.75→0.767；稀疏逐帧路径 helper 返回的 seek 位置不会被误当实际帧时刻）。`frames[].start/end` 为兼容旧字段的邻域区间：adaptive 为规划点 ±minGap/2 并钳制在 [from,to]；times 为该点 ±半源帧并钳制在 [0,duration]。`frames[]` 仍严格是 `{cell,sheet,start,end,frameAt,width,height}`。
- **uniform 回滚**：`mode:'uniform'`（或配置 `inspectMode:'uniform'`）保留 0.5.0 的 `planInspectSampling` + `runStoryboard` 路径（固定等间隔、不扫描）；仅把 fps 上限从 4 放宽到 8（默认仍 4），fps 范围 0.25–8、maxFrames 4–48，maxSheets 传给 storyboard。默认参数下 3s@4fps/maxFrames12 仍 12 格、0.5s 短窗仍 4 格；旧字段与 0.5.0 等价，只新增可选 `mode/sampling/sheetCount/cellCount`。uniform 保留上游 `fillGaps` 的短窗限幅（0.4.1 已知）。
- **times 精确时刻**：`times:number[]` 绝对秒 1–48 个，每个 `0≤t<duration`（≥时长拒绝）；升序排序并去除间隔 <0.05s 的重复点（保留较早者），恰好 0.05s 保留；`question` 必填。与 `from/to/fps` 互斥（同时传明确中文报错且无副作用）；与 `mode:'uniform'` 同传也拒绝；空数组/超 48/非数组/非数字/负数/≥时长都在扫描/渲染前拒绝。不扫描、不插值，直接按点渲染；`range={from:min(times),to:max(times)}`、`mode:'times'`；`deepView.times` 保存原始请求数组；`sampling.timesActual[]` 与文本给出“请求点→实际帧时刻→偏差”；`maxFrames` 不作用于 times（48 点独立上限），`maxSheets` 生效。
- **多张拼图**：`maxSheets` 1–3（默认 1）按时间顺序把总帧数尽量均分到 `min(maxSheets,总帧数)` 张；每张等大网格（最接近方形且空位少，例如 12 格 4×3、16 格 4×4、24 格单张 5×5、48 格单张 7×7），画布宽高比随网格调整以保持每格源画面比例、不额外裁切；每张 `cell` 从 1 起、`sheet` 全局 1 起；0.11.0 起落盘到 `<job>/video/inspect-N.png`（跨 deepViews 连续编号，1 起；多张时为 inspect-1.png、inspect-2.png…），图片顺序与文本映射按 sheet 升序。不足整格的空位是无编号灰色占位条，不算帧。
- **deepView 字段**：旧字段全部保留（`id/createdAt/range/question/fps/requestedMaxFrames/inspectLimit?/frames/images/timings`）；新增可选 `mode`（`adaptive`/`uniform`/`times`）、`times`（仅 times 模式原始数组）、`sampling`（模式参数/来源统计/计划点/times 映射）、`activity`（adaptive 摘要 `{p50,p90,p95,max,frames,scanFps,scanMs}`）、`sheetCount/cellCount`；`timings` 增加可选 `scanMs/renderMs`。times 的 `fps/requestedMaxFrames` 为 `null`。`schemaVersion` 仍为 `avu.timeline.v2`；固定帧顺序、粗看/链接/热评开关、三工具名称、插件不调用视觉模型全部不变。
- **标定**：默认阈值 5 / 0.75 / 15 / 0.2 / 10 经 16 个真实窗口标定（8 个静态/低变化窗口+8 个快动作/混合窗口，含 PPT 换页、口播、MV、持续运动；数据表见工作区开发记录（不随发布包分发）），关键结果：电梯 0–3s→2 帧、10–13s→2 帧、游戏制作 9–12s→2 帧、PPT 6–9s→2 帧、口播 9–12s→2 帧；游戏制作 4.5–8.5s 默认 7 帧含 5.833/7.500，fps=8/maxFrames=24 共 11 帧且 6.0–7.6s 内 8 帧（6.133/6.333/6.467/6.633/7.033/7.233/7.367/7.500）。测试：`npm.cmd test` 98 项全过。S3.4 后为 115 项全过（新增粗看规划 10、粗看 3×5 渲染 6、frameNo 文案 2，含 0.7.1 的编号与无首帧调整）。
## 平台元数据与热评（0.5.0 / S3.2；热评默认关闭）

热评暂缓，配置 `fetchHotComments` 默认 `false`：avu 不请求抖音 `comment/list`，也不请求 B 站匿名 `finger/spi` / `nav` / `reply/wbi/main`；`source.metadata` 不写 `hotComments` / `commentsStatus` / `commentsReason` / `commentsMessage`。链接任务只保留标题、简介、封面、既有平台安全摘要、抽帧拼图与时间轴。需要时可开启该开关恢复下方 0.5.0 热评行为；热评后续主要由 Aurabot 的抖音/B 站模块提供。

链接任务的 `source.metadata` 在原有摘要上新增（只落安全摘要，不落 URL/Cookie/签名参数）：

- 抖音：`likes/comments/shares/collects`、`category[]`、`summary`、`chapters[]`、`music`、`authorSecUid`、`createdAt`（毫秒），取自同一份 `aweme_detail`（`statistics`/`video_tag`/`chapter_abstract`/`chapter_list`/`music`/`author.sec_uid`/`create_time`）。
- B 站：`play/like/reply/favorite/coin/share`、`tname`、`authorMid`、`pubdate`（毫秒），取自同一份 `view`（`stat`/`tname`/`owner.mid`/`pubdate`）。
- 热评（仅 `fetchHotComments=true` 时）：`hotComments: [{name,text,likes}]`（按赞数降序、最多 8 条、空文本丢弃），状态字段 `commentsStatus`（`ok` / `unavailable` / `failed`）、`commentsReason`（原因码）、`commentsMessage`（固定中文说明，不回显原始异常文本），元数据状态 `metadataStatus`（`ok` / `failed` + `metadataReason:'mapping_failed'`）。本地任务没有平台 `metadata`。
- 失败降级（开启时）：抖音评论走现有抖音页面同源 `comment/list`（`aweme_id,cursor=0,count=20,item_type=0`，页面自动签名）；B 站走匿名 `finger/spi` 取 `buvid3` + `nav` 取 WBI key + 签名 `reply/wbi/main`（`type=1,oid=aid,mode=3,plat=1,web_location=1315875`）。任一新增取数失败只记录状态，不阻断源解析、粗看与精看；工具文本会显示热评降级状态。状态归类：没有可用浏览器页面时 `commentsStatus=unavailable`，页面已存在但抖音页面调用连续两次抛错时 `commentsStatus=failed`，两者原因码均为 `browser_unavailable`。
- 凭据边界：不读取/写入用户 Cookie；B 站匿名 buvid3 只在内存请求头使用；WBI 签名 URL 只在本次请求使用；timeline/job.json/日志不含 Cookie、签名参数或带签名的媒体直链，错误说明不落原始异常文本。

## 当前限制


- 热评默认关闭；开启 `fetchHotComments` 后它是尽力而为的可选元数据：失败、评论区关闭或未登录时 `metadata.hotComments=[]`，并带 `commentsStatus`（`ok`/`unavailable`/`failed`）与 `commentsReason`，不影响源解析、粗看与精看。
- 0.4.1 已知限幅（仅 `uniform` 回滚档）：3–4 秒短窗口在较低 `fps` 下可能被上游单张拼图排布压回 4 格；需要更多画面时扩大 `from`/`to` 窗口，或临时调大 `maxFrames`/`fps`。adaptive（默认）与 `times` 走 avu 精确渲染层，不经过 `fillGaps`，规划/请求的时刻不会被均分重排，不受此限幅影响。
- S3.3 已知边界：自适应扫描以源帧为单位（>30fps 封顶 30fps），短于约 1/30s 的瞬时变化或低对比变化可能不达阈值；积分阈值固定按 30fps 基准（T=4×30×motionEquivSec），源帧率低于 30fps 时每秒帧数更少、运动点可能偏少（标定以 30fps 为主，另含 24fps 静态口播）；活动分数暗场增益可超过 255（同刻度标定）；静态约 2s 一帧可能漏掉静态区内细小变化，需要时调小 `inspectStaticSec` 或改用 `times`；单张空余格为无编号灰色占位条；运行时使用 avu 内嵌视觉层的 helper，helper 缺失会明确报错不回退；adaptive 不自动选高能段。
- S3.4 粗看边界：floor 只看时间、不递归；名额不足按最长优先并计 skipped；锚点超 maxFrames 只能合并最短邻段（anchorMerged）；极短视频受 1 源帧物理下限可能到不了 minFrames；高分补位阈值复用 cut 阈值（mc 刻度）未另标定；不做口播/静止/图文自动分类；粗看改由 avu 自有 3×5 渲染后，耗时比 0.6.0 略增。
- S4.1 音频边界：转写 + 句级时间戳（S4.1 早期曾把逐词 token 写入 `transcript.json`，0.12.1 起不再保留）；默认本地，云端 ASR 自 0.14.0 起为显式启用的可选转写路径（见 0.14.0）；不做说话人分离、音频事件、情绪/语气、人声伴奏分离、热词/降噪后处理；不提供 `av_timeline`/`av_query`。ASR 文本可能有专名或术语错误，需调用方校对；验收只覆盖 2 条本地视频，不外推。
- 链接支持抖音与 B 站的视频类链接；图文、直播、广告、其他平台、需要验证码/滑块的风控场景会明确失败（`unsupported_link` / `risk_control` 等）。
- 链接取源优先使用正在运行的 Aurabot 抖音专用 Edge（CDP 调试端口，沿用登录态）；没有时使用 avu 自带 Edge 资料目录（位于 `$DSH_HOME/plugins-data/avu/browser-profile`，离屏启动）。不读取或记录 cookie，也不把带签名的媒体直链写入产物。
- 需要调用模型支持图片输入；插件不生成描述或回答，只返回图片并落盘。若调用模型不支持图片输入，工具文本只提示图片已落盘/附图失败，不伪造描述（0.13.0 起该提示属于必要警告）。
- 任务状态保存在插件内存中，插件重载后旧 `jobId` 无法继续查询，但磁盘产物仍可查看。

## 音频转写（S4.1 / 0.9.0）

- 实现：`src/audio.js` 负责解码/模型/VAD/ASR/时间轴；`src/stt/` 是 dsh-voice-to-text 0.2.2 的 14 个文件（MIT，逐文件 SHA-256 见 `docs/S4.1-vendored-stt-manifest.json`），跑在独立 worker 子进程；`sherpa-onnx-node` 1.13.8 是 avu 自己的依赖。
- 结果：`timeline.transcript` = `{status:'ok', engine, model, language, durationSec, container, audioCodec, speechSpanCount, chunkCount, sentenceCount, text, sentences:[{index,start,end,text}], transcriptFile:'audio/transcript.json', timings}`（0.12.1 起无 `wordCount`、无 `sentences[].words`、无 `transcriptTextFile`）。`audio/transcript.json` 是唯一转写产物（pretty JSON，含 `text` 全文与句级时间戳；不再生成 `transcript.txt`）；句级 start/end 已钳制在 `[0, duration]` 并按时间升序。旧产物的 `words`/`transcript.txt` 保留原样，不迁移、不改写。
- 纯音频时间轴：`{schemaVersion:'avu.timeline.v2', status:'audio_ready', source, media:{kind:'audio',duration,container,audioCodec}, transcript, deepViews:[]}`；无 `video`/`coarse`/`shots`/`frames`。
- 视频 `audio:true`：视觉粗看照旧执行；转写成功追加 `timeline.transcript`；失败只写 `timeline.transcript={status:'failed',engine,error}`，粗看仍为 `coarse_ready`。
- 模型：`audioDataRoot`（默认 `<插件目录>`）下的 `models/`：silero-vad、sensevoice-small-int8、paraformer-zh-2023-09-14、punct-ct-transformer-zh-en-int8；缺模型时按 `audioModelOrigins` 下载并校验，默认顺序 modelscope → huggingface → hf-mirror。
- 不做：说话人分离/说话人标签、音频事件、情绪、人声伴奏分离、热词/降噪后处理。ASR 文本有专名/术语错误风险。云端 ASR（0.14.0 / T2）在显式启用后可用，见下；默认仍为本地。

## 视觉模型（S4.4 / 0.12.0）

- **不再随包**：`src/storyboard/lnn-model.json`、`trnn-model.json` 已从部署目录删除；`docs/S3.5-vendored-storyboard-manifest.json` 的 `files` 不含二者（46 → 44），新增 `removedWeights`；`src/storyboard/NOTICE` 有说明；npm tarball 不含它们（`npm pack --dry-run` 已核对）。
- **目录**（`src/visualModels.js` 的 `VISUAL_MODELS`；仅元数据，无写死 `installed`）：

| kind/id | 文件 | 用途 | 字节 | sha256 |
|---|---|---|---:|---|
| `visual/lnn` | `lnn-model.json` | 默认取帧算法 lnn 的切点模型 | 210134 | `0a87e1d60c5a35217d86d27e835a743463600afd0a4508d19d61bddc9eac5928` |
| `visual/trnn` | `trnn-model.json` | 显式 `sceneDetector:'trnn'` 时使用 | 447731 | `4fbdd908dc109eaf9d881088f038c610e4a7894e34eec8c37b37d93ed084866b` |

- **固定下载 URL**：`https://raw.githubusercontent.com/SAOS-3624/dsh-video-storyboard/3d9e74df8d9d567b4dcfd2833238d6f8402ea05d/src/storyboard/{lnn,trnn}-model.json`（commit 固定；已核对大小与 sha256 跟原先内嵌文件一致）。
- **落盘**：`<audioDataRoot>/models/visual/<file>`；`audioDataRoot` 留空为 `<插件目录>`。`audioDataRoot` 已同时覆盖音频与视觉模型（字段说明已改）。
- **下载安全**：`downloadVisualModel()` 复用 `ModelStore.download`（仅 https、Range、流式进度、`.part` 临时文件、大小 + sha256 校验、成功后原子 rename；失败/中断清理 `.part` 且不覆盖已有文件）。下载前 `useSystemCAs()` 在 Node 支持时把系统 CA 合并进默认信任列表（GitHub 证书兼容）。
- **API**：`GET /models` 增加 `visual:{root, models[]}` 与 `videoJobs`（移除 `builtin`）；视觉项字段 `kind:'visual', id, file, label, purpose, sizeBytes, sha256, url, installed, installedBytes, corrupt, missing, dir, path, usedByCurrent, removable, install{...}`。`POST /models/install {kind:'visual',id}` 与 `GET /models/install/:taskId` 同音频任务表（running/done/failed）；`POST /models/remove {kind:'visual',id}`：下载中 → 409；有视频任务（queued/running，非 audioOnly/纯音频）→ 409；未安装 → 409；路径必须位于 `models/visual` 内。LNN 允许清理（之后回退 HSV），TRNN 仅显式选择时使用。
- **缺模型行为**：`src/storyboard/shadow.js` 的 `resolveSceneModelChoice({sceneDetector, liquidModel, trnnModel, lazy})`：
  - 默认 / `lnn` / `liquid` 且 LNN 缺失 → `mode='hsv'`、`fallback=true`、`note='LNN 模型未下载（路径），本次粗看已回退 HSV（粗看仍可用）；到 DSH 左侧栏「音画理解（avu）」→「模型管理」→ 下载「LNN 场景/切点模型」后恢复 lnn 切点'`；`pipeline.js` 用该 `mode`，不加载模型；
  - 显式 `trnn` 且 TRNN 缺失 → 立即抛错（错误文本含缺失路径、模型管理下载指引、可改用 `sceneDetector: "hsv"` / 默认 `lnn`）；
  - 权重存在 → 返回 `mode='liquid'|'trnn'` 与 `modelPath`，行为与原先一致；`hsv` 不查模型；`planOnly`/`textOnly`/`precomputed`（lazy）不加载模型也不报缺失。
- **产物/返回**：`shadow.js` 的 `BUNDLED_MODEL`/`BUNDLED_TRNN_MODEL` 默认指向下载缓存（`AVU_VISUAL_MODEL_DIR` 可覆盖），不再指向源目录；`analyze.js` 通过 `visualModelPaths(config)` 显式传 `liquidModel`/`trnnModel`；`loadLiquidModel`/`loadSceneModel` 缺文件错误改为指向模型管理。
- **粗看记录**：有 `sceneDetector` 结论时写入 `timeline.sceneDetector = {algorithm, requested, applied, note?}`（默认 lnn 成功为 `{algorithm:'lnn', requested:'lnn', applied:'liquid'}`；回退 HSV 时为 `{algorithm:'hsv', requested:'lnn', applied:'hsv', note:'…'}`）；`run.log` 写 `scene detector: requested=… applied=… | note…`；`present.js` 的粗看文本在有 `note` 时输出「场景检测：requested=…，applied=…；…」（无 note 的正常 lnn 不增加此行）。
- **验证**：140/140 单测；2 个本地视频无 LNN vs 下载 LNN 两态（《可怜豆包：单人声口播》cutCount 79/68；《大肥鱼vr：双人声》2/1）；`trnn` 缺模型真实报错；UI 下载/清理/重新下载与重载一致（截图与开发记录在工作区维护，不随发布包分发）。
- **边界**：下载依赖 `raw.githubusercontent.com`；`av_analyze`/`av_inspect` 无 sceneDetector 工具参数（默认 lnn；trnn 通过内部 runStoryboard/上层可选）；下载任务只在内存，重载后不续接（文件保留）；界面未接 locale。
## 0.13.0：模型侧精简返回与 outputRoot 迁移（2026-12-27）

### 模型侧只保留必要信息

- 设计：用户要求工具“尽量只给模型返回 video 拼图块（粗看或精看）、audio 台词、必要的警告（如模型缺失）”，其他细节不直接返回，改为提示 `timeline.json` 的路径并注明“只看画面理解视频无需阅读”。
- `src/present.js`：重写 `coarseText` / `inspectText` / `transcriptLines` / `audioText`。
  - 粗看成功：`粗看完成：jobId=…` + `视频拼图：返回 N 张图片（S 张粗看拼图[ + 1 张平台封面（非视频帧）]，按图片顺序）。` + 必要警告（`警告（场景检测）：…` 仅在 `timeline.sceneDetector.note` 存在时；转写失败为 `警告（音频转写）：失败…`） + 音频台词（若 `transcript` 存在；句级 `#N | start-end s | text`） + `本次产物详细数据：<dir>/timeline.json（同目录还有 job.json、run.log 等；只看画面/台词理解视频无需阅读）。` + `需要更仔细看某段画面时，再调用 av_inspect({jobId, ...})。`
  - 粗看失败/等待：仅保留失败阶段/错误类型/原因/建议/产物目录，或 `任务仍在处理中：jobId=… status=… stage=…` 与 `av_status` 提示。
  - 精看成功：`精看完成：jobId=…（deep-00N，返回 N 张放大拼图，按图片顺序）。` + （附图失败警告） + `已追加到精看记录（deepViews 共 N 条）…` + `timeline.json` 提示 + 继续精看提示。
  - 纯音频：`音频转写完成：jobId=…` + 句级台词 + `本任务没有画面，不能调用 av_inspect。` + `timeline.json` 提示。
- `index.js`：`renderCoarse` 返回值不再包含 `timeline`；`av_inspect` 返回值不再包含 `deepView`；两者只返回 `{jobId,status,stage,artifactDir,text,images}`（失败另有 `failedStage/failureCode/retryable/hint/reason`）。工具描述同步为精简返回口径。
- 详细数据仍完整保存在 `<artifactDir>/timeline.json`（`coarse`/`shots`/`frames`/`cuts`/`marks`/`deepViews`/`transcript` 等）与 `job.json`/`run.log`；程序需要时读文件，不依赖工具返回值。
- 测试：`test/present.test.mjs` 重写为精简文本断言（图片数量、警告、音频台词、路径提示；不含镜头/预算/帧号/热评等）；`test/audio.test.mjs`、`test/comments.test.mjs`、`test/layout.test.mjs` 同步。真实 `av_analyze({audio:true})`（job `avu-20261227-195135-434698be`）与 `av_inspect` 证实返回 keys 只有 `jobId/status/stage/artifactDir/text/images`，不带 `timeline`/`deepView`；文本只含上述必要内容；`timeline.json` 仍含 14 shots、4 句 transcript 与 deepViews。

### outputRoot 保存卡住与旧产物迁移

- 现象：用户在侧栏把 `outputRoot` 改为自定义的 `…\测试产物` 后保存，界面成功提示后停在“正在重载/待加载”，旧任务仍在 `<插件目录>/results`。
- 原因 1（未迁移）：此前 `outputRoot` 只影响之后新任务的 JobManager 根目录，保存配置不会移动旧产物（S4.3 时约定“旧产物不迁移”；本次按用户要求补上迁移）。
- 原因 2（保存后界面卡住）：`saveConfig` 在 HTTP 请求内 `await editor.edit(...)`；修改基础设施项会让 Loader 重载本插件，旧实例在响应写出前被释放，`PUT /config` 的响应可能丢失/迟迟不返回，前端 `getConfigRetry` 一直等不到新值。
- 修复（`src/settingsRoutes.js`）：
  - 保存前先按当前生效配置 + patch 做一次 schema 预校验（400 仍同步返回）。
  - 对含 `RESTART_KEYS` 的保存（`outputRoot`/`audioDataRoot`/ffmpeg 路径/浏览器等）：**先返回成功响应**，再异步启动 `editor.edit`（不 await 重载）；客户端保存后轮询 `GET /config` 直到重读到本次保存的值（最多 30 次 × 450ms），初始读取重试也延长到 20 次；超时会显示明确错误而不是一直等。
  - `outputRoot` 变化时：先检查是否有 queued/running 任务（有则 409 拒绝）；再调用 `src/artifactMigration.js` 的 `migrateArtifacts`。只迁移旧目录下含 `job.json` 或 `timeline.json` 的任务子目录；同名目标存在则不覆盖并记入 conflicts；非任务目录留在原处（skipped）；同盘 rename、跨盘 copy+delete；失败自动回滚已移动的任务。迁移后更新 `job.json.dir/timelinePath` 与 `timeline.json.source.artifactDir`（按任务目录名匹配，兼容改名前的旧路径）。配置保存若在后台失败会尝试回滚迁移并记日志。
  - 响应新增 `migration: {oldRoot,newRoot,moved,skipped,conflicts}`；前端保存提示显示“已迁移 N 个旧产物任务 / N 个同名目录未迁移 / N 个非任务目录留在原处”。
- 现场处理（2026-12-27 19:50 左右）：用同一迁移函数把 `<插件目录>/results` 下 7 个旧任务（约 21MB）移到当前配置的 `测试产物/`，并修复 `job.json`/`timeline.json` 路径；`测试产物/T1独立验收-测试鱼-20261227-1927/` 不是任务目录，保持原样。新任务（job `avu-20261227-195135-434698be`）实际写入 `测试产物/`。
- 测试：新增 `test/migration.test.mjs`（迁移/路径重写/冲突不覆盖/非任务保留/回滚/嵌套拒绝；API 保存迁移；运行中任务 409；editor.edit 永不 resolve 时 PUT 仍 1s 内返回 200）；`test/settings.test.mjs` 的输出目录测试改用临时目录。`npm.cmd test` **143 / 143**。

### 0.13.1：实际目录淡灰显示 + audioDataRoot 模型迁移

- `GET /config` 新增 `paths`：`outputRoot/defaultOutputRoot`、`dataRoot/defaultDataRoot`、`modelsRoot/visualModelsRoot`（当前实际）、`defaultModelsRoot/defaultVisualModelsRoot`；均按 `readConfig + audioDataRoot()` 与 env 回退计算。
- `client.js` 的 `SettingsView`：`outputRoot` 与 `audioDataRoot` 字段下新增 `.avu-path-hint`（淡灰 tertiary 色）常驻显示实际目录，随输入实时变化（未保存草稿时显示“保存后实际…”；默认空值时显示实际默认目录）；`audioDataRoot` 提示同时列出 `<dataRoot>/models` 与 `<dataRoot>/models/visual`。空输入的 text 控件额外用 placeholder 显示默认路径。
- `audioDataRoot` 变化时 `saveConfig` 调用 `migrateModelStore`：移动 `<旧数据根>/models/*`（跳过 `.gitkeep`；含音频模型目录与 `visual/`）到 `<新数据根>/models/*`；同名目标不覆盖并记入 conflicts；旧 `.gitkeep` 保留；新旧数据根互相包含则拒绝；有 queued/running 任务、ASR busy 或模型下载进行中 → 409；失败回滚。响应带 `modelMigration{oldRoot,newRoot,moved,skipped,conflicts}`，界面提示迁移数量；后台配置保存失败时同时回滚 outputRoot 与模型迁移。
- 现场（2026-12-27 20:00 左右）：用户把 `audioDataRoot` 改到 `...\插件-音画理解\模型` 后新目录为空、模型仍在部署目录；已用该函数把部署目录 `models/` 下 4 个音频模型目录与 `visual/`（lnn）移动到 `模型/models/`（旧目录只留 `.gitkeep`）。随后真实 `av_analyze({audio:true})`（job `avu-20261227-200107-1ecba3ec`）转写成功，`timeline.transcript.dataRoot` 为 `...\模型`；真机界面高级设置显示淡灰“当前实际目录”，模型管理显示 `...\模型\models` 且四个音频模型已安装。
- 测试：`test/migration.test.mjs` 增加 `migrateModelStore` 单元与 API 测试（audioDataRoot 保存迁移、`GET /config.paths`、busy ASR 409）；`test/config.test.mjs` 增加前端路径提示/迁移消息断言。`npm.cmd test` 145/145。
- 边界：`audioDataRoot` 语义仍是“数据根”，模型在其下 `models/`，不是把模型直接放在该目录；只迁移 `models/` 内容，不动数据根下其它文件；视觉权重与音频模型一起迁移。

## 0.14.0：模型管理改版 + 五家云端 ASR（T2，2026-12-27）

- 目标与范围：按原 `dsh-voice-to-text`「语音模型」页（`docs/参考图-原插件语音模型页-20261227.png`）的「本地引擎 / 云端引擎」页签、引擎卡片与下方配置面板版式改造 avu「模型管理」；本地仍只有 SenseVoice 多语 / Paraformer 中文（不新增 Whisper）；云端新增 5 家（阿里云百炼 DashScope、腾讯云 ASR、讯飞语音、火山引擎、OpenAI 兼容接口）。真实云连通性/弱网按用户 2026-12-27 20:42 口径暂缓，mock/单测必须覆盖请求格式、显式启用才上传、凭据不进日志/GET 明文。

### 模型管理页（client.js）

- 结构：顶部 `.avu-subtabs`「本地引擎 / 云端引擎」；页面分为白底描边的引擎卡片 `.avu-engine-grid/.avu-engine-card` 与下方配置面板。`ModelsView` 接收 `onGoAdvanced`（由 `AvuPage` 传入 `setTab('advanced')`）。
- **本地页**：两张引擎卡片（点击选中、`data-active` 描边）；非当前默认卡片有「设为默认」→ `PUT /config {audioEngine}`；当前默认有徽标与所需模型清单。目录卡常驻显示真实 `data.modelsRoot`（=`<audioDataRoot>/models`）与 `data.visual.root`，「更改目录」跳到高级设置，保存复用 0.13.1 的 `audioDataRoot` 迁移。模型行保留 0.13.x 的下载/重试/清理/进度/失败、共用必需/当前默认引擎需要等状态；视觉 LNN/TRNN 仍在本地页独立卡片（固定下载源、sha256）。
- **云端页**：5 家卡片显示已配置/未配置与当前云端引擎高亮；面板内显示各 provider 的凭据字段（已保存的只标“已配置”，密码框留空=不修改）与 `configKeys` 对应的非敏感设置（Base URL、模型、引擎类型、语言等），通过 `FieldControl` 编辑。操作：保存（`PUT /config` 非敏感项 + `PUT /cloud/credentials` 仅提交非空凭据，然后刷新）、测试连接（`POST /cloud/test`，用已保存的凭据）、清除凭据（内联二次确认，`POST /cloud/credentials/clear`）、启用并设为当前云端引擎（先保存草稿，再 `GET /cloud` 确认 configured，未齐则提示缺哪些字段；最后 `PUT /config {cloudAsrEnabled:true, cloudEngine}`）、切回本地（`PUT /config {cloudAsrEnabled:false}`）。页面顶部状态行显示当前实际使用本地/云端引擎并可直接切回本地；有任务进行时切换只影响之后的任务。
- 样式：`EXTRA_CSS` 追加 `.avu-subtabs`、`.avu-subtab[data-active="1"]`、`.avu-engine-grid`、`.avu-engine-card[data-active="1"]`、`.avu-engine-name/.avu-engine-desc/.avu-engine-panel-title`、`.avu-dir-card/.avu-dir-row/.avu-dir-label/.avu-dir-path/.avu-dir-sub`、`.avu-cloud*`、`.avu-test-ok/.avu-test-err` 等，沿用 `--dsw-alias-*` tokens。注意新增 CSS 字符串里的换行必须写成 `\n`（单反斜杠转义）；本次曾误写成双重转义导致浏览器看到字面量 `n`、选择器失效，已修正。
- `FIELDS` 新增 12 个 `cloud` 组字段（总数 39 → 51）；`GROUPS` 增加 `cloud` 组（说明“在模型管理 → 云端引擎配置”）；`SECTION_GROUPS` 不含 cloud（设置三区仍 39 项，云配置只在模型管理页出现）。

### 配置与凭据

- **新模块 `src/cloudAsr.js`**：导出 `CLOUD_PROVIDER_IDS=[dashscope,tencent,xfyun,volcengine,openai]`、`CLOUD_PROVIDER_INFO`（label/purpose/baseUrlKey/configKeys/fields）、`CLOUD_CONFIG_DEFAULTS`（12 项）、`createCloudSecrets`、`cloudCredentialStatus`、`assertCloudReady`、`resolveTranscriptionEngine`、`transcribeCloud`、`testCloudProvider`、`tc3Sign`、`xfyunSignature`、`dashscopeBase` 等。来源为原插件 `dsh-voice-to-text` 0.2.2（MIT，iTraceur）`host/providers/cloud.js` 与 `host/uploaders.js` 的改写；去掉说话人分离、用户自有对象存储（S3/R2/OSS/COS/MinIO）与上传队列，按 avu 无对象存储的环境改成各 provider 直传方式（见下）。
- **凭据**：`createCloudSecrets(credentials, pluginId='dsh-av-understand')` 用 DSH `credentials` seam，key 为 `dsh-av-understand/<provider>`，记录 `{kind:'grant',payload:{字段:值}}`；`get/fields/update/clear`；update 中空串删除该字段，全部清空则 `deleteRecord`；未注入 credentials 时 `available=false`、update 抛“凭据服务不可用”。`fields` 来自 `src/stt/shared/constants.js` 的 `SECRET_SCOPES`：openai/dashscope/volcengine = apiKey；tencent = secretId + secretKey；xfyun = appId + accessKeyId + accessKeySecret。`index.js` inject 增加 `credentials`，构造 `cloudSecrets = createCloudSecrets(ctx.credentials)` 并传给 `runCoarse` 与设置路由。凭据不在 schema/profile。
- **配置字段（src/config.js，全部 live）**：`cloudAsrEnabled`(false)、`cloudEngine`('')、`cloudOpenaiBaseUrl`(`https://api.openai.com/v1`)、`cloudOpenaiModel`(`gpt-4o-transcribe`)、`cloudDashscopeBaseUrl`(`https://dashscope.aliyuncs.com`)、`cloudDashscopeModel`(`paraformer-v2`)、`cloudVolcengineBaseUrl`(`https://openspeech.bytedance.com`)、`cloudTencentBaseUrl`(`https://asr.tencentcloudapi.com`)、`cloudTencentEngineType`(`16k_zh`)、`cloudXfyunBaseUrl`(`https://office-api-ist-dx.iflyaisol.com`)、`cloudXfyunLanguage`(`autodialect`)、`cloudPollSeconds`(5，1–30)。Base URL schema 要求 https；均不在 `RESTART_KEYS`。
- **显式启用才上传**：`resolveTranscriptionEngine(config)` 只在 `cloudAsrEnabled === true` 且 `cloudEngine` 为 5 家之一时返回 `{kind:'cloud',provider}`；否则 `{kind:'local',audioEngine}`；启用但 engine 无效抛 `cloud/not-configured`。`transcribeMedia` 在 probe、模型安装与解码之前先判定 route；云端分支先 `assertCloudReady`（缺字段抛 `cloud/credentials-missing`，不发半截请求），之后才可能 `transcribeCloud`；本地分支完全不调用云代码/fetch。默认配置必为本地。云端模式仍用本地 Silero VAD 分块，但不安装/不使用本地 ASR 模型。

### 云端适配（直传，不需要用户对象存储）

| provider | 提交/上传 | 轮询/结果 | 解析 | 模型/language |
|---|---|---|---|---|
| openai | `POST <base>/audio/transcriptions`，multipart（file+model+response_format；`gpt-4o*`→`json`，否则 `verbose_json`），`Authorization: Bearer` | 同步响应 | `segments[]`（秒）或 `text`（整段用 chunk duration） | `cloudOpenaiModel`；language 空 |
| dashscope | ① `GET /api/v1/uploads?action=getPolicy&model=…`（Bearer）取临时 OSS 策略；② multipart 上传 `upload_host`（OSSAccessKeyId/Signature/policy/key/file）；③ `POST /api/v1/services/audio/asr/transcription`（`X-DashScope-Async: enable`，`input.file_urls:[oss://...]`） | 轮询 `GET /api/v1/tasks/:id` 直到 SUCCEEDED/FAILED，再下载 `transcription_url` | `transcripts[].sentences[]` begin_time/end_time（ms→s）；无 sentences 用 text | `cloudDashscopeModel`（默认 paraformer-v2） |
| volcengine | `POST /api/v3/auc/bigmodel/recognize/flash`（极速版同步），`X-Api-Key`、`X-Api-Resource-Id: volc.bigasr.auc_turbo`、`X-Api-Request-Id`、`X-Api-Sequence: -1`、JSON body `audio.data`=base64 WAV | 同步响应；`x-api-status-code` 非 `20000000` 或 HTTP 非 2xx 视为失败 | `result.utterances[]` start_time/end_time（ms→s）或 `result.text` | 固定 `bigmodel` |
| tencent | `POST /` `CreateRecTask`（TC3-HMAC-SHA256 签名；`EngineModelType`、`ChannelNum:1`、`ResTextFormat:3`、`SourceType:1`、`Data`=base64 WAV、`DataLen`、`SpeakerDiarization:0`；不再需要公网 Url） | 轮询 `DescribeTaskStatus`，Status 2 完成 / 3 失败 | `ResultDetail[]` StartMs/EndMs/FinalSentence（ms→s），无明细用 `Result` | `cloudTencentEngineType`（默认 16k_zh），region ap-shanghai |
| xfyun | `POST /v2/upload` `fileStream`（默认，不传 audioMode/audioUrl）：query appId/accessKeyId/dateTime/signatureRandom/fileSize/fileName/durationCheckDisable/language/standardWav=1，`Content-Type: application/octet-stream`，body 为该块 WAV bytes；`signature` 头 = 对排序参数 HMAC-SHA1(secret) base64 | 轮询 `POST /v2/getResult`（orderId/resultType=transfer，body `{}`），orderInfo.status 4 完成 / -1 失败 | `content.orderResult` JSON 的 `lattice[].json_1best.st` bg/ed（ms→s），拼接 `rt[].ws[].cw[].w`（wp!=g） | `lfasr-llm`；language=`cloudXfyunLanguage` |

- 分块与时间：`audio.js` 用 VAD 得到 spans，`buildChunks` 合并为 chunk；`transcribeCloud` 对每个 chunk 调 `readWavSlice(wavPath, chunk.start, chunk.end)` 取内存 WAV，调用 provider；provider 返回的相对时间加上 `chunk.start` 并钳制在 chunk 内，过滤空文本/非正时长，最后按开始时间排序。`onLog` 只写 `cloud <provider>: chunk i/n -> N sentence(s) [model]`，不含凭据；错误信息经 `redact(secret values)` 替换为 `***`（值长度 ≥4）。
- `testCloudProvider`：OpenAI `GET <base>/models`；DashScope `GET /api/v1/uploads?action=getPolicy&model=…`；腾讯云/讯飞/火山引擎没有无副作用的探测接口，只校验凭据完整性并返回明确说明（沿用原插件策略）。
- `audio.js` 的 transcript：`engine` = provider id，`model` = 实际模型/引擎类型（如 `gpt-4o-transcribe`、`paraformer-v2`、`16k_zh`、`lfasr-llm`、`bigmodel`），`language` 优先 provider 返回值，否则 `guessLanguage(fullText)`/auto；`dataRoot` 仍为本地模型数据根。仍只写 `audio/transcript.json`（句级 index/start/end/text，无 words/txt）。

### API（src/settingsRoutes.js，均在 `/dsh-av-understand` 前缀）

- `GET /cloud` → `{localEngine, enabled, engine, credentialsAvailable, providers:[{id,label,purpose,baseUrlKey,configKeys,fields:[{name,label,secret,configured}],missing,configured,settings,defaults}], notice}`。`enabled` 仅当 `cloudAsrEnabled === true` 且有合法 engine；`engine` 不合法时为 null。响应不含任何凭据值。
- `PUT /cloud/credentials` body `{provider, fields}`：provider/字段白名单校验（未知 400）；忽略 undefined 与空串；至少一项非空（否则 400）；`secrets.update`；日志只记 provider 与字段名；返回 `{ok, provider, configured, fields, missing}`（无值）。
- `POST /cloud/credentials/clear` body `{provider}`：白名单校验；`secrets.clear`；日志只记 provider；返回 `{ok:true, provider}`；重复清除幂等。
- `POST /cloud/test` body `{provider}`：调用 `testCloudProvider`；成功 `{ok:true, provider, detail}`，失败 **HTTP 200** `{ok:false, provider, message}`（缺凭据/网络/HTTP 错误均转可读中文并脱敏）；未知 provider 400。
- 设置页：`PUT /config` 保存 `cloudAsrEnabled/cloudEngine` 等 12 个云字段返回 `restart:false`、即时生效；`GET /config` 含云端非敏感配置（无凭据）。

### 失败语义与回归

- 云端转写失败：纯音频任务失败并给可读错误；视频 `audio:true` 保留已完成的粗看，只写 `timeline.transcript={status:'failed',engine,error}`，任务仍 `coarse_ready`（沿用 analyze.js 的 catch）。可到模型管理切回本地后重新转写。若已启用云端但 engine 无效，`resolveTranscriptionEngine` 会在 probe 前抛错；若是视频 audio:true，同样只影响 transcript 阶段。
- 真实本地回归（2026-12-27 21:01）：插件重载后 `phase=active`（含新增 credentials 注入）；`av_analyze({input:测试资料\大肥鱼vr：双人声.mp4,audio:true})` job `avu-20261227-210114-11b18b1b` 成功：4 句、`transcript.status=ok`、`engine=sensevoice`、`model=sensevoice-small-int8`、`dataRoot=...\模型`，说明默认仍走本地且 0.14.0 未破坏转写。
- 测试：新增 `test/cloudAsr.test.mjs`（12 用例）覆盖 5 家 provider 的请求 URL/头/签名/请求体/响应解析与分块偏移、TC3/Xfyun 签名、凭据 seam 存取删与无服务降级、GET 状态不含值、缺凭据不发 fetch、错误脱敏、连接测试策略、未知 provider；新增 `test/cloudRoutes.test.mjs`（6 用例）覆盖 GET /cloud 无明文、PUT 白名单/空值/日志不含值、清除、测试成功/失败 HTTP 200 与脱敏、显式启停配置（restart:false）、credentials 不可用降级。`test/config.test.mjs` 更新为 51 字段/cloud 组/默认关闭/新 UI 接线，`test/inlineVision.test.mjs` 版本 0.14.0。`npm.cmd run check` 0，`npm.cmd test` **163/163**。
- 真机 UI（2026-12-27 21:15 左右复测）：已实际打开侧栏「模型管理」看到 0.14.0、「本地引擎/云端引擎」胶囊页签、本地两张引擎卡片（当前默认描边/徽标、非当前「设为默认」）、目录卡（实际 `<audioDataRoot>/models` 与视觉目录、右侧「更改目录」）与模型清单；云端页 5 家卡片（均未配置、选中描边）+ DashScope 的 API Key/Base URL/模型字段与保存/测试连接/清除凭据（禁用）/启用按钮；未配置时点「测试连接」显示可读红色错误（缺少 API Key），无云请求。首轮发现新增 CSS 转义问题（样式未生效），已修正并重载后复测。未保存任何真实凭据（未连接真实云）。
- 未验/暂缓：真实云账号的连通性、鉴权细节与返回结构、额度、配额/限流、弱网/超时/取消/重试、真实并发与任务运行中切换；火山极速版凭据字段（按 vendored `SECRET_SCOPES` 用单个 apiKey）、讯飞大模型 orderResult 结构、DashScope 临时 OSS 实际限制都需真实账号复核；UI 点击凭据保存/测试/启用/切回的真机流程待测试鱼验收（单测覆盖路由层）；未做云端说话人分离、热词、降噪、对象存储上传队列、跨任务断点续传；每块音频单独计费请求。

### 已知边界

- `av_status` 不再返回 timeline 对象；外部脚本若依赖旧返回值需改读 `timeline.json`。`av_analyze`/`av_inspect` 同样不返回完整对象。
- 迁移只识别顶层任务目录（含 job.json 或 timeline.json），不移动历史旧格式目录（如只有旧 `sheets/` 的目录）、不递归子目录、不合并同名冲突；`audio/`、`video/`、`source/` 随任务目录整体移动。
- 输出目录互相包含（如把新目录设在旧目录内部）会被拒绝；运行中任务期间禁止修改 outputRoot。
- 界面“保存后重载”的真实 UI 流程需再在用户空闲时复测；自动化已覆盖“PUT 不等待重载”与“重载后按新值轮询”的核心路径。
## 0.15.0：旧产物自动清理（T3，2026-12-27）

- 配置（`src/config.js`）：`artifactCleanupEnabled`（boolean，默认 `true`）、`artifactCleanupRetentionDays`（number，1–365、step 1，默认 `3`）；均为 live，不在 `RESTART_KEYS`。客户端 `FIELDS` 增加这两项（`group:'cleanup'`，全部 53 项），`GROUPS` 增加「旧产物自动清理（保存即生效，无需重启）」，`SECTION_GROUPS.advanced` 增加 `cleanup`（仍属「高级设置」分区）。
- 模块 `src/artifactCleanup.js`：
  - `assertSafeCleanupRoot(root)`：拒绝空目录、磁盘根（如 `C:\`）、用户主目录及其上级（防止误把 home/整盘当输出根）；解析为绝对路径。
  - `latestTaskActivityMs(dir)`：分别读取顶层 `timeline.json` 与 `job.json`：若 JSON 有可解析的 `updatedAt` 用它，否则用文件 `mtime`；两者取**较新者**。没有顶层标记文件的目录不算任务。
  - `performArtifactCleanup({root,retentionDays,now,manager,audioRuntime,isModelDownloading})`：只扫描当前 `root` 顶层目录（跳过文件、符号链接、保留名 `models/results/src/docs/test/tests/locale/node_modules/.git/.avu-poc`），要求目录直接包含普通文件 `job.json` 或 `timeline.json`；`last < now - N 天`（严格早于）才删除，先统计目录字节再 `rm(dir,{recursive:true})`。普通非任务目录、`.gitkeep`、用户文件不动；不跟随 junction/符号链接，符号链接目标不会被删。删除失败记入 `failed` 并继续，不抛出中断整轮。
  - 活动保护：`manager.running===true` 或 `manager.jobs` 中有 `queued/running` 任务、`audioRuntime.engine.status().busy===true`、`isModelDownloading()` 为真时**整轮跳过**（`skipped` 分别为 `active-job` / `audio-busy` / `model-download`）；不会删除正在写文件的任务目录。
  - `createArtifactCleanupController({getConfig,manager,audioRuntime,isModelDownloading,log,now,...})`：`start()` 立即执行一次（startup）并以 `CLEANUP_INTERVAL_MS=60*60*1000` 每小时一次；`timer.unref()`；`stop()` 清除定时器并拒绝后续运行；同一时刻只允许一个 in-flight scan；配置关闭时跳过并记日志；异常/非法根不会抛到插件外。
  - 日志：`[avu cleanup] artifact cleanup (reason): root=… removed=N freed=BYTES failed=M scanned=K`；失败目录逐条 `delete failed: name: reason`。
- 触发与接线：`index.js` 在注册工具/路由后创建 controller 并 `cleanup.start()`；卸载 disposer 中 `cleanup.stop()`；`registerSettingsRoutes` 返回 `{isDownloading:()=>...}` 供清理跳过模型下载中的轮次，并接收 `onConfigSaved`：非重启保存成功后调用；仅当 patch 含 `artifactCleanupEnabled` 或 `artifactCleanupRetentionDays` 时 `cleanup.runNow('config')`。插件启动/重载也会立即扫一次（`startup`）。
- 测试：新增 `test/artifactCleanup.test.mjs` 13 项（默认值/范围/live；空/根/主目录拒绝；timeline/job updatedAt 与 mtime 取较新；严格边界与 7 天/3 天；近期精看重置；活动/ASR/下载整轮跳过；删除失败继续；junction 不跟随；controller 启动/小时/unref/停止；配置 API 回调；index 接线）；`test/config.test.mjs` 更新 53 字段/cleanup 组；`test/inlineVision.test.mjs` 版本 0.15.0。`check` 0；`npm test` **176/176**。
- 真实环境：当前 `outputRoot=测试产物` 中 16 个顶层 avu 任务均不超过 1 天，启动清理不删除任何内容；真机 0.15.0「高级设置」已显示「旧产物自动清理（保存即生效，无需重启）」分组：自动清理开关=开、保留天数=3（默认 1–365/步长 1）；真实 `av_analyze({audio:true})` job `avu-20261227-214716-30d0abdb` 本地转写成功（4 句、sensevoice），确认插件启动/清理接线未破坏任务。
- 边界：`now` 取当前时间；只清理当前 `outputRoot` 顶层，不做递归清除/跨目录；`artifactCleanupEnabled=false` 时任何自动清理都不执行；`models` 等保留名即使含任务标记也不处理；部署/Git/发布不在 T3 范围。

## 工具接口补充

`av_analyze({ input, audio? })`：`input` 必填，字符串；`audio` 可选布尔（视频任务是否追加音频转写，默认 false；纯音频任务无需传）。链接来源失败时返回 `status='failed'`、`failedStage`、`failureCode`、`reason`，部分错误带 `retryable` 与 `hint`。成功返回 `{jobId,status,stage,artifactDir,text,images}`（0.13.0 起不再返回 `timeline`；`images` 与 `timeline.coarse.images[]` 同序；纯音频任务为空），完整数据在 `<artifactDir>/timeline.json`。纯音频任务成功时 `status='audio_ready'`。

`av_status({ jobId })`：返回结构与 `av_analyze` 相同（0.13.0 起同为精简结果）；图片只在任务首次成功回传时附带，之后 `images=[]`，文本提示不重复附图；`timeline.json` 路径在 `artifactDir`/text 中。

`av_inspect({ jobId, question, from?, to?, times?, mode?, fps?, maxFrames?, maxSheets?, maxInspects? })`：`jobId/question` 必填。区间模式必须给 `from`/`to`（秒，`to` 不超过视频时长，`to-from` 至少 0.2s，更短明确拒绝并提示可用区间），可选 `mode:'adaptive'|'uniform'`（缺省取配置 `inspectMode`，默认 adaptive）；`fps` 省略取 `inspectFps`（默认 4，范围 0.25–8，超出夹取；adaptive 为最快密度上限并受源帧率约束，uniform 为均匀帧率）；`maxFrames` 省略取 `inspectMaxFrames`（默认 12；adaptive 1–48、uniform 4–48，超出夹取）。精确时刻模式用 `times`（1–48 个绝对秒，`0≤t<duration`；升序、<0.05s 去重保留较早者；与 `from/to/fps` 及 `mode:'uniform'` 互斥）；`maxSheets` 1–3 缺省取 `inspectMaxSheets`（默认 1，0/4 等拒绝）；`maxInspects` 省略取 `maxInspectsPerJob`（0=不限）。所有参数校验与次数上限检查都在扫描/渲染/落盘之前，被拒绝的请求不新增 `deepView`、不建目录、不写图片、不做扫描/取帧。0.13.0 起工具不再返回 `deepView` 对象，只返回 `{jobId,status,stage,artifactDir,text,images}`；完整 `deepView`（旧字段 `frames[]` 仍严格是 `{cell,sheet,start,end,frameAt,width,height}`、`images[]`、`question`、`range`、`fps`、`requestedMaxFrames`、`timings`，新增可选 `mode`、`times`、`sampling`、`activity`、`sheetCount`、`cellCount`；无 `answer`/`model`）写入 `<artifactDir>/timeline.json` 的 `deepViews[]`。`images` 为本次返回的放大拼图（按 sheet 升序；本任务精看次数上限仍生效）。`frameAt` 为源帧对齐后的实际取帧时刻（偏差 ≤1/源 fps；末帧周期内钳制到最后真实源帧），`start/end` 为兼容旧字段的邻域区间；`times` 的 `range` 取最小/最大请求点。实际帧数/时刻以返回 `frames` 与 `sampling` 为准。
## 0.15.0 T4：许可、第三方声明、隐私审计与打包（2026-12-27）

- **顶层 LICENSE**：MIT，版权行 `Copyright (c) 2026 F1sh`（不写 contributors）；`package.json` 增加 `"license": "MIT"`，`package-lock.json` 根包同步；`files` 增加 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`CREDITS.md`、`CHANGELOG.md`。
- **THIRD_PARTY_NOTICES.md / CREDITS.md**：列明 `src/storyboard`（Apache-2.0，Copyright 2026 SAOS-3624；保留 `src/storyboard/LICENSE`、`NOTICE`、`CREDITS.md`）、`src/stt`（14 文件，dsh-voice-to-text 0.2.2，MIT，Copyright 2026 iTraceur；许可在 `docs/S4.1-vendored-stt-LICENSE.txt`）、改写来源 `src/cloudAsr.js`、`sherpa-onnx-node`/平台原生包（Apache-2.0）、FFmpeg（外部、不随包）以及模型（Silero VAD、SenseVoice、Paraformer、CT-Transformer 标点、LNN/TRNN）的来源/许可提示；权重不随包分发。
- **CHANGELOG.md**：覆盖 0.15.0/T3、0.14.0/T2、0.13.1/0.13.0、0.12.1/0.12.0、0.11.0/0.10.0/0.9.0/0.8.0 等主要节点，并如实列出 T2-D1、真实云/弱网未验、T3 实机等待项。
- **隐私与数据出口审计**：`docs/T4-隐私与数据出口审计-20261227.md`。盘点链接解析/媒体下载、可选热评、模型固定来源、云端 ASR（仅显式启用；只发该次 WAV 分块）、本地 HTTP 路由（DSH webServer 承载，无独立端口）、日志/产物/timeline 残留、凭据存储与掩码、无 telemetry；列出 vendored storyboard 中未被 avu 调用的远端 ASR/字幕等休眠能力与残余风险。
- **发布源清洗（非凭据）**：`cordis.patch.yml` 原包含开发者本机 `outputRoot`，改为只含 bundle insert（运行时默认来自 `src/config.js`，用户覆盖留在 profile）；`docs/S3.5-vendored-storyboard-manifest.json` 的 `source` 本机路径替换为通用来源标识；README/DETAIL 中指向工作区的开发记录链接清理，避免发布包指向不存在的本机文件。profile 的 `cordis.patch.yml` 未改。
- **验证**：`npm.cmd run check` 退出 0；`npm.cmd test` **176/176**；`npm.cmd pack --dry-run --json` = 103 文件、约 554 KB tarball（解包 约 1.48 MB），含 LICENSE/THIRD_PARTY_NOTICES.md/CREDITS.md/CHANGELOG.md，不含 node_modules、models、results、test、scripts、测试资料/产物、profile/凭据、`.env`。部署源 `cordis.patch.yml` 清洗后真机重载 `phase=active`；真实 `av_analyze({audio:true})` job `avu-20261227-222029-897f6a97` 成功（4 句、sensevoice）。
- **边界**：T4 不改功能代码；版本仍为 0.15.0。Git 初始化/发布/上传由部署会话处理；未自行删除工作区资料。发布前文件核查交测试鱼。

### T4 发布前核查修复（T4-D1/T4-D2，2026-12-27 22:45）

- 测试鱼报告：`测试产物/T4发布前核查-测试鱼-20261227/0.15.0-T4发布前文件核查报告.md`（核心通过；两项文件一致性问题）。
- T4-D1：`docs/S3.5-vendored-storyboard-manifest.json` 的 `files[]` 更新 `pipeline.js`/`shadow.js` 当前 bytes/SHA-256，新增 `modifiedFiles[]` 记录上游基线与 S4.4 修改原因；`test/visualModels.test.mjs` 增加 manifest 与包内文件逐项 bytes/sha256 一致性断言（不增用例数）。
- T4-D2：README 热评入口改为侧栏「音画理解（avu）」→「视频」分区 `fetchHotComments`；清理“当前本机 outputRoot=测试产物”措辞为中性说明；已知问题补齐真实下载失败/重试/损坏权重、真实并发 409、链接任务联调等暂缓项。
- 重新验证：`npm.cmd run check` 0；`npm.cmd test` 176/176；`npm.cmd pack --dry-run --json` = 103 文件、tarball 约 554 KB、解包 约 1.48 MB；LICENSE/notices/CREDITS/CHANGELOG/隐私审计在包内，排除项不变。`package.json` 的 `"private": true` 保留（npm publish 前由部署会话确认）。

## 0.15.1：交接前阻断修复（H-1/H-2/M-1/L-1，2026-12-27）

- 背景：交接前代码审查（`测试产物/交接前代码审查-测试鱼-20261227/交接前代码审查-测试鱼-20261227.md`）发现 H-1/H-2 两项高风险、M-1 中风险与 L-1 等低风险；T4 0.15.0 封版被阻断。本轮只做最小修复，不改许可/第三方声明原文，不动测试鱼证据、profile 与真实模型。

### H-1 本地 ASR/ffmpeg 超时与取消
- `src/stt/host/engine.js`：`send` 读取 `options.timeoutMs` 或构造参数 `requestTimeoutMs`（默认 30 分钟）；超时 timer 触发内部 AbortController，外部 signal 同样中止 ensure/HTTP/响应流。超时映射 `engine/request-timeout`，取消映射 `job/cancelled`；任何传输失败/超时/取消都会 `this.stop()` 终止 worker（`/vad`、`/asr`、`/diarize` 一视同仁），下一次请求 lazy 重建；响应流读取也被 abort 监听，worker 卡在 native 计算时不会永久占用队列。
- `src/stt/host/process.js`：新增 `waitForProcess(proc,{signal,timeoutMs,timeoutCode,timeoutMessage})`：abort/timeout 时 kill 并立即 reject；`runProcess` 使用它，新增 `timeoutMs`；`canRun('ffmpeg -version')` 15 秒上限。
- `src/stt/host/ffmpeg.js`：`probeMedia` 支持 `{signal,timeoutMs,spawn}`（兼容旧 spawn 参数），默认 probe 60 秒；`decodeToWav` 支持 `timeoutMs`（默认 30 分钟），默认 `env/decode-timeout`，超时/取消杀子进程并删除半成品 WAV；probe 超时/取消保留 `env/ffmpeg-timeout`/`job/cancelled` 码，不再被包成 ffmpeg-missing。
- `src/audio.js`：新增 `AUDIO_TIMEOUTS={probeMs:60000,decodeMs:1800000,vadMs:600000,asrMs:1800000}`；`transcribeMedia` 入口检查 signal，probe/decode 传 signal+阶段 timeout，`/vad` 与 `/asr` 请求传 `{signal,timeoutMs}`；取消/超时沿原有错误处理向上抛出。
- `src/analyze.js`：`runCoarse`/`runAudioOnly` 接收 `signal`；视频 `audio:true`、纯音频与 `runAudioOnly` 的两处转写调用都传 signal；`runCoarse` 入口 `throwIfAborted`；audio-only/视频回退的 probe 传 `{signal,timeoutMs:AUDIO_TIMEOUTS.probeMs}`。`runAudioOnly` 导出并接受可注入 `transcribe`（仅测试 seam）。
- `src/jobs.js`/`index.js`：JobManager 为每个 job 建 AbortController，`drain` 以 `onJob(job,{signal})` 调用；index 将 signal 传给 `runCoarse`；任务结束删除 controller。超时任务在 drain catch 进入 failed（或视频 audio 的 `timeline.transcript.status=failed`，粗看保留），串行队列继续；清理/迁移的 active 检查只看 queued/running，失败的 job 不阻塞。
- 超时值：probe 60s、decode 30min、VAD 10min、ASR 30min；`EngineClient` 默认 30min，可按请求 `timeoutMs` 覆盖；属于“按阶段”的合理默认，正常大文件不会被粗暴缩短。未新增用户配置项。

### H-2 browser 启动错误与超时清理
- `src/browser.js`：`launchOwnBrowser` 导出并支持注入 spawn/find/readPort/alive/sleep/mkdir/now/launchTimeoutMs（测试用）。spawn 后立即 `child.on('error')` 记录异步错误，轮询中快速 reject 为 `browser_unavailable`（绝不产生未捕获 error）；同步 throw 也转 `browser_unavailable`。轮询超时/启动失败进入 catch 时 `killChild()`；成功时保留后台浏览器（不 kill）。

### M-1 Job persist 失败回滚
- `JobManager.submit` 在首次 `persist` 外包 try/catch；失败删除 `jobs` 条目、回收未入队的 controller、`rm` 新建任务目录并重抛。不再留下 queued zombie；`probe-job-zombie` 现输出 `jobsCount:0, queueLength:0, cleanupSkipped:null`。

### L-1 清理配置变更重扫 + 资源回收
- `artifactCleanup` controller 记录 `rerunReason`/queued waiter：in-flight 时 `runNow('config')` 返回独立的新 promise，在当前扫描完成后再次读取配置/执行（trailing rerun），新保留天数即时生效；普通启动/interval join 仍复用 active。`probe-cleanup-config-race` 现显示 `secondRunReusedFirstPromise:false, secondRunReason:'config', secondRunRemoved:['five-days']`。
- JobManager `controllers` 完成后删除；`jobs` 只保留最近 500 个 terminal job（构造 `maxFinishedJobs` 可配），防止 timeline/历史无限增长；`settingsRoutes` 的 `installs` 保留最近 100 个已结束记录，安装完成/失败和 startInstall 时裁剪。

### 清单与测试
- `docs/S4.1-vendored-stt-manifest.json` 更新 engine.js/process.js/ffmpeg.js 当前 bytes/SHA-256，新增 `modifiedFiles[]` 上游基线与修改原因；`test/audio.test.mjs` 在既有用例中增加 manifest 逐文件哈希断言。`THIRD_PARTY_NOTICES.md` 同步说明三个 stt 本地修改文件。
- 新增 `test/engine.test.mjs`（3 项）与 `test/runtimeSafety.test.mjs`（9 项）：EngineClient 默认/显式 timeout 回收重建、`/vad`/`/asr` 取消回收、ffmpeg probe/decode 超时/abort、browser ENOENT 不崩、browser 超时 kill、persist 回滚、队列释放、job signal/裁剪、cleanup trailing rerun、分析入口 abort、audio-only signal 贯通。`npm.cmd test` **188/188**；`check` 0。
- 测试鱼原始探针在当前代码上的结果：engine 探针 `settledBeforeAbort:true`、error `engine/request-timeout`、worker `stopped`；job 探针 `jobsCount:0, cleanupSkipped:null`；cleanup 探针 `secondRunReusedFirstPromise:false`、`fiveDaysStillOnDiskAfterConfigSaveScan:false`。
- 版本 0.15.1；`package.json`/`package-lock.json` 同步；T4 0.15.0 不再作为封版号；README、CHANGELOG、T4 部署交接清单同步。
- 未修（低风险/风格，未在本轮必须清单）：review L-3（保存/迁移与清理无共享 mutex、并发保存未串行化）、L-5（client fetch 无超时/轮询无 in-flight 防重入）、S-1/S-2 结构风格。T2-D1 仍按 21:43 暂缓。真实云/弱网等既定暂缓项未变。
