# dsh-av-understand（avu）

DSH 的全局 Host 插件：把**本地视频**或**抖音 / B 站视频链接**交给插件内部完成**粗看**，模型再按需**点名精看**。0.4.0（S2.7）起插件**只做确定性的取源、抽帧、切镜、拼图与落盘，不调用任何视觉模型**：粗看只返回按顺序排列的画面（0.13.0 起模型侧只收到拼图块与必要提示；0.16.0 起不再注入带时间戳的台词，改为指向清洁的 audio/transcript.json 文件；完整时间轴在 timeline.json），画面描述、是否精看、看哪里、如何回答都由拿到结果的调用模型自行完成。S4.1（0.9.0）起还内聚了本地音频转写（Paraformer / SenseVoice small·int8 + Silero VAD）：本地纯音频文件始终可直接转写；0.16.0 起本地视频默认自动追加转写（显式 `audio:false` 关闭；云端 ASR 已启用时视频/链接需显式 `audio:true` 才转写/上传），结果写入 `timeline.transcript`（完整文本 + 句级时间戳）与清洁的 `audio/transcript.json`；仍不调用任何生成模型，不做说话人分离与情绪识别。

> **默认插件目录在 C 盘，建议先调整插件内模型和产物目录。**
>
> 当前版本 **0.18.2**（P4 R1 修复版：首页 `/parse` 提交成功后自动刷新内嵌日志栏，新 active 行出现并启动 2 秒轮询；补有状态交互 smoke。保留 0.18.1 的 `item` 作用域修复与渲染 smoke。首页「音频解析」内嵌解析日志栏，独立 TaskHistory 台账跨 T3 保留、约 1000 条；`/logs` 列表/详情/清空接口与二次确认清空按钮。保留 0.17.0 封面入格/LNN 策略诊断、0.16.1 长视频停止与 P1 全部能力；P3 暂缓）。
>
> 0.15.1 的交接前阻断修复（ASR/ffmpeg 超时与取消、browser 启动错误处理、Job 写入失败回滚、清理配置竞态）仍保留。

## 当前提供 3 个工具

| 工具 | 作用 |
|---|---|
| `av_analyze({input, audio?})` | 唯一入口。`input` 可以是本地视频路径、本地纯音频文件（mp3/wav/m4a 等）、抖音/B站链接或分享文案。插件完成取源/下载校验/探针/抽帧/切镜/拼图/可选平台封面，**0.16.0 起默认按视频时长自动等待到完成/失败**（超预算才返回 pending，任务继续；可用 `av_status` 续等，不取消任务）。模型侧只返回 `jobId`、按 sheet-1… 顺序的粗看拼图（平台封面不再单独附图，0.17.0 并入 sheet-1 第 1 格）、必要警告与产物路径；**不再注入带时间戳台词**。视频/链接在本地默认 `audio:true`；显式 `audio:false` 跳过；云端 ASR 已启用时未显式 `audio:true` 不转写/不上传（纯音频任务始终转写并使用当前引擎）。 |
| `av_status({jobId, waitMs?})` | 续查并可按等待模式继续等待。省略 `waitMs` 按当前设置（默认 `waitMode=auto` 动态；`fixed` 用 `waitMs` 固定上限）；可传 `waitMs` 0–840000 临时覆盖（0=立即）。超预算返回 pending（含 jobId），任务继续，不取消后台任务。完成时返回精简结果（`jobId`、首次成功交付的图片、警告与产物路径），**台词只给清洁文件指针**；图片只在首次成功回传时附图。完整句级时间轴在 `timeline.json`。 |
| `av_inspect({jobId, question, from?, to?, times?, mode?, fps?, maxFrames?, maxSheets?, maxInspects?})` | 模型点名精看：两种用法——① 区间 `{from,to}`（`to-from` ≥ 0.2s）：默认 `mode=adaptive`（自适应，静态约 2s 一帧、动作区加密、尖峰必取；`fps` 是“最快采样密度上限”，默认 4、范围 0.25–8；`maxFrames` 是总帧数上限，默认 12，adaptive 允许 1–48）；传 `mode:'uniform'` 回到旧固定等间隔回滚档（不扫描、行为同 0.5.0；`fps` 上限同样 8、`maxFrames` 仍 4–48）。② 精确时刻 `{times:[秒…]}`：1–48 个绝对秒（`0≤t<视频时长`），升序排序、间隔 <0.05s 去重保留较早者；不扫描直接精确渲染；与 `from/to/fps` 互斥，同时传明确报错且无副作用。`maxSheets` 1–3（默认取配置 1）把总帧数按时间顺序尽量均分到多张更大的等大格拼图，不增加总帧数上限。`question` 必填（仅记录关注点，插件不调用视觉模型、不生成 answer）；`maxInspects` 临时覆盖每任务精看上限（0=不限），超限在参数校验/抽帧之前拒绝且无副作用；所有临时参数不写回配置。返回带图号/格号/秒数映射的放大拼图并追加到 `timeline.deepViews`，不覆盖粗看（`range`：区间模式为 `[from,min(to,duration)]`，`times` 为 `[min(times),max(times)]`）。 |

已取消 `av_timeline`、`av_query`。S4.1（0.9.0）起时间轴可带可选字段 `timeline.transcript`（转写文本 + 句级时间戳）；**0.12.1 起不再保留逐词/逐字 token，也不再生成 `transcript.txt`**，唯一转写产物是 `audio/transcript.json`；**0.16.0 起该文件改为清洁副本**（每句仅 `index`/`text`，平台有非空 `chapters`/`summary` 时附带；完整 start/end/engine/language/timings/失败信息只在 `timeline.transcript`，旧产物不改写/不迁移）。工具仍只有 3 个，不新增音频工具。说话人分离、音频事件、情绪识别仍不做。

**已知限幅（仅 uniform 回滚档）**：`mode:'uniform'` 走旧的 storyboard 拼图链路，3–4 秒短窗口在较低 `fps` 下仍可能被上游 `fillGaps` 排布压回 4 格（0.4.1 已知限幅，保留原样以保持 0.5.0 逐字段行为一致）；需要更多画面时扩大 `from`/`to` 窗口，或临时调大 `maxFrames`/`fps`。adaptive（默认）与 `times` 使用 avu 自有精确渲染层，不经过 `runStoryboard`/`fillGaps`：规划的时刻/请求的时刻不会被均分重排，帧数严格等于规划/去重后的点数（受总上限约束），因此不受此限幅影响；它们只受源帧率与 `maxFrames`/`48` 上限约束。


### 动态自动等待、清洁 transcript 与长视频停止（0.16.0 / 0.16.1）

- **等待预算**：`av_analyze` 默认 `waitMode=auto`，按视频时长动态等待（约 2× 实测解析时间）。基准 = 工作区 21 个已成功视频/链接任务（18 个既有 + 0.16.1 新增 3 个；createdAt → run.log 首个 `stage=done`，不含后续精看）：≤30s 共 11 个、解析 1.1–3.2s（预算 60s）；30s–3min 共 5 个、4.2–16.5s（预算 60s）；3–10min 共 2 个、48.6–57.1s（预算 120s）；10–20min 共 1 个（829.488s 视频，解析 370.8s，2×=741.6s，预算 780s）；>20min 共 2 个（同为 1314.971s 视频：仅画面 145.5s、带音频 209.7s；2×max=419.4s，预算受 600s 停止策略约束为 660s）；时长尚未取得/纯音频未知时回退 300s。总等待上限 780s；超预算返回带 jobId 的 pending，后台继续、不取消。`av_status` 同样支持动态长等待，`waitMs` 参数 0–840000 可临时覆盖。
- **与工具超时匹配**：`av_analyze`/`av_status` 的 `timeoutMs=960000`（16 分钟），`fixed`/显式 `av_status.waitMs` 最大 840000，留 120 秒收尾/附图余量；DSH 的工具超时是协作式的，工具会响应 `exec.signal` 并收尾。剩余未实测项见工作区开发记录。
- **旧 `waitMs` 兼容**：`waitMode`（默认 `auto`）是 0.16.0 的等待开关；`waitMs` 只在 `waitMode=fixed` 时生效。旧 profile 单独写的 `waitMs=15000` 在默认 auto 下不再截断动态等待；设置页/日志会显示兼容提示直到删除该行或改为 fixed。设置页可把 `waitMode` 改成 `fixed` 并用 `waitMs` 指定固定上限；profile 文件由部署/用户自行清理。
- **台词文件**：`av_analyze`/`av_status` 成功文本不再包含带时间的台词；只给 `<artifactDir>/audio/transcript.json` 指针。文件为 `{sentences:[{index,text}], chapters? , summary?}`；失败不写该文件，完整失败信息留在 `timeline.transcript`。首页「音频解析」的 `/parse` 仍读取完整 timeline，因此首页句子时间显示不变。
- **0.16.0 breaking**：`audio/transcript.json` 不再含 `start/end/engine/language/timings` 等字段；外部消费者需改读 `timeline.transcript`。旧产物不迁移、不改写、不双写旧 schema。
- **L1（0.16.1）**：粗看成功文本按**本次实际附图数**生成：首次 N 张才写“返回 N 张图片”；重复查询/宿主无 attachments 时为 0 张，写“本次未附图”并保留投递说明，不再宣称已返回 N 张。
- **L2（0.16.1）**：设置页、配置文件说明和 DETAIL 中残留的“transcript.json = text 全文 + 句级时间戳”等旧描述改为“句级 index/text + 可选平台 chapters/summary；完整时间轴在 timeline.transcript”；`audio.test.mjs` 旧测试名同步。
- **>20min 停止（0.16.1）**：视频时长 probe 确认 >1200s 后，从任务开始执行起 600s 硬停止（`waitMs=660000` 的自动等待留出 60s 收尾）。停止时若拼图已渲染，仍交付已生成的粗看拼图并跳过/中止音频，结果带 `timeline.longVideo.warning='视频时长大于20min，解析可能不完全。'` 与 `stoppedAtTimeout`；若在成图前停止，则以 `video_long_video_timeout` 失败并携带同一警告，不伪造时间轴。≤20min 视频在 probe 后清除该临时计时器。
- **实测（0.16.1）**：10–20min 抖音样本（829.488s，4K）370.8s 完成、4 张拼图/50 格、198 句；>20min 样本（1314.971s，1080p）带音频 209.7s 完成且未触发 600s 停止，4 张拼图/60 格、331 句，平台非空 `chapters:["第三集"]` 进入清洁 transcript、空 `summary` 省略；另用缩短截止的真实本地跑到期测试：到期于渲染期间时保留 4 张拼图并跳过音频，到期于成图前时明确失败。

### 封面并入 sheet-1 与场景检测（0.17.0 / P2）

- **封面入格**：先归一化判定、再采样。平台封面（链接任务且 `source/cover.<ext>` 存在）成功归一化为 cell 尺寸后占 **sheet-1 cell 1 / frameNo 0**（烧入编号 0，不占 `frames[]/shots[]` 的视频语义）；`source/cover.jpg` 原样保留，`video/cover.png` 仅作中间规范化文件。新任务的 `coarse.images[]` **只有 sheet**，不再有 `role:"cover"`，模型收到的图片数因此比旧版少 1（原 1 张封面 + 3 张 sheet → 3 张 sheet）。
- **采样公式**：设视频采样数 N、成功入格封面 c∈{0,1}。可用视频容量 `capacity = maxSheets×15 − c`；`sheetCount = ceil((N+c)/15)`；冲突 `capacity < minFrames`；`minSheetsNeeded = ceil((minFrames+c)/15)`。有封面时第 n 个视频帧：`sheet=floor(n/15)+1`、`cell=(n%15)+1`（n=1→sheet1 cell2，n=14→cell15，n=15→sheet2 cell1）；无封面沿用旧公式。边界：N=14/15/29/30 时 sheet 数（有封面/无封面）=1/1、2/1、2/2、3/2。容量冲突（如 30s–3min、minFrames=15、maxSheets=1 + 封面：14<15）在采样前明确报错并提示至少 2 张。
- **失败/无封面**：没有平台封面或本地视频 c=0，完全沿用旧采样/渲染路径；封面归一化/转格失败 c=0，不预留格、不放空槽，错误记入 `coarse.cover.errors` 与 `coarse.fixed.errors`，`coarse.fixed.cover="failed"`，拼图照常交付。采样计划确定后不会因封面失败重排。
- **新增诊断字段**：`coarse.cover = {embedded:true,sheet:1,cell:1,frameNo:0,file:"source/cover.jpg",...}`（失败/无封面为 `{embedded:false,state:"failed"|"unavailable"|"not_applicable"}`）；`coarse.sampling` 增 `cellCapacity/coverReserved/minSheetsNeeded`；`coarse.sheets[0].cells` 含 `{cell:1,frameNo:0,source:"cover"}`，`filled` 含封面。`shots[]/frames[]/coarse.cellCount` 仍只统计 N 个视频采样。旧 v2 只读兼容（旧 `coarse.images` 含独立 cover 或旧 `fixedFrames` 仍按旧顺序读，不迁移/不改写）。
- **第 7 项（LNN）**：**默认仍为 `lnnPolicy="ratio"`，`LIQUID_MIN_RATIO=0.4` 不改、不强制 LNN、不降阈值**。新增显式 `lnnPolicy`：`off`（显式禁用 LNN 接管，只用 HSV 且不跑模型）、`force`（显式跳过 0.4 兜底，只要模型出点就接管，带“可能漏切”警告）；两者都不是默认。
- **诊断**：`shadow-cuts.jsonl` 与 `timeline.sceneDetector.diagnostics` 增 `cutsHsvClustered/cutsLiquidClustered`（切点按源帧取整、相邻间隔 ≤0.5s 合并为事件簇）、`lnnRecallNonBurst`（对“非密集 HSV 簇”的 LNN 召回；密集簇=簇内 ≥4 刀，容差仍为 ±2 帧；仅诊断，不参与门禁）、`lnnRecallMatched/Total/BurstClusters`、`clusterGapSec/burstMinCuts`、`scanCacheHit`（配合已有 `framesFrom: tap|decode` 与 `cutsHsv/cutsLiquid`）。
- **实测（2026-12-29，现有素材）**：495.676s 替代样例（`134408` 源）：新缓存 tap → LNN **89**/HSV **262**（聚类 108/80，召回 0.619=60/97，`framesFrom=tap`、`scanCacheHit=false`），缓存命中 decode → **93**/262（聚类 108/84，召回 0.649=63/97，`framesFrom=decode`、`scanCacheHit=true`）；两者都因 <40% 回退 HSV。1315s 长视频（同源 233939）：LNN **335**/HSV **365**（聚类 355/334，召回 0.927=329/355，tap、scanCacheHit=false），比值 0.918>0.4，默认接管 `applied=liquid`。显式 `off` 实跑 262 刀 HSV、无模型日志；显式 `force` 实跑接管 89 刀并带警告。
- **域外保护**：29min 动效（历史 HSV 213 / LNN 4）当前工作区**没有原始素材/任务**，只按历史基准 + `liquidDecision({cutsHsv:213,cutsLiquid:4})` 函数回归（仍拒绝接管）验收；默认门禁未放宽，待原素材到位再补实跑。
- **顺带修复 P1.1 文案（0.17.0）**：长视频到期跳过音频的警告去掉重复句号并改为停止语义（不再建议“检查引擎/audio:false”）；probe 前/短时长触发的看门狗不再声称“已知 >20min”，`longVideoStop.knownLong` 区分措辞；45s/3s 到点证据已按新源码重跑记录。

### 首页解析日志（0.18.0 / P4）

- **独立台账**：`$DSH_HOME/plugins-data/avu/task-history.json`（未设 `DSH_HOME` 时为 `%USERPROFILE%\.dsh\plugins-data\avu\task-history.json`），**不在 outputRoot 下、不随 T3 清理**。JobManager 是唯一生产者；台账只保存精简单条（jobId/createdAt/updatedAt/输入类型/平台/sourceLabel/状态阶段/失败码与截断原因/mediaKind/durationSec/sheetCount/hasTranscript/artifactDir/endedAt），不存原始分享文案、inputRaw、凭据或 transcript 全文。默认保留最近约 **1000** 条终态，active 不裁剪。
- **写入/恢复**：单一串行写队列 + 同目录临时文件 + 原子 rename；写失败不阻断任务，保留 dirty，下次更新/启动重试。JSON 损坏/截断会保留为 `task-history.corrupt-<时间戳>-<随机>` 并标记 `historyDegraded`，从当前 outputRoot 只读回填（幂等）后重建。启动次序：`manager.init()` → 台账 load → 当前 outputRoot 回填 → 协调 queued/running（磁盘可确认终态则补终态，否则 `interrupted`，原因“插件已重载/崩溃，任务已中断”）→ 注册路由 / 启动 T3。回填不修改旧任务文件。
- **API**：`GET /dsh-av-understand/logs?limit&cursor&status=all|active|failed|done|interrupted`（默认 20、上限 100；按 `updatedAt desc, jobId desc`；不透明游标 `(updatedAt,jobId)` 稳定分页；非法 cursor/limit/status 返回 400 `invalid_cursor`/`invalid_limit`/`invalid_status`；当前内存任务与台账合并去重、active 实时优先；列表不含 artifactDir、input 路径、transcript 全文或原始分享文案）。`GET /dsh-av-understand/logs/:jobId` 只从 manager/台账精确归属查找；artifactDir 必须是当前/记录 outputRoot 的直接任务子目录、非符号链接/junction、`job.json.id` 一致，否则 `artifactState:"unavailable"`；目录已不存在（T3 清理）返回 `artifactState:"cleaned"`、`artifactAvailable:false`、`logAvailable:false`、`recentLog:null`。`run.log` 仅只读尾部（最多 64KB/200 行，标注 truncated），统一脱敏 URL userinfo/query/fragment、本机绝对路径、Authorization/Cookie/Bearer/api key/token/secret 等。`DELETE /dsh-av-understand/logs` 必须 `{confirm:true}`（否则 400 `confirmation_required`），只清空台账/历史记录（保留进行中任务、清空 watermark 使旧终态不从内存列表回显），**不删除任何任务产物、图片、音频、timeline**。
- **首页 UI**：`AudioParseView` 内嵌 `LogsPanel`（**TABS 仍五项、DEFAULT_TAB 仍 audio-parse**），位于解析输入/当前结果之后、说明卡片之前；标题统计（进行中/累计）、刷新、状态筛选、列表行（状态/平台/输入类型/标题或文件名/jobId/时间/阶段/失败码/summary/产物状态）、点击展开详情（artifactDir、失败原因、脱敏 run.log 尾部）。支持稳定“加载更多”、空态/筛选空态/错误态重试/台账损坏降级；有 active 时每 2 秒轮询（in-flight 防重入、切走/卸载清定时器、不清空旧列表）；0.18.2 R1：首页 `/parse` 提交成功后自动通知日志栏重新加载（仅成功提交触发，失败不触发），新 active 行无需手动刷新即出现并启动轮询，终态后轮询停止；清空按钮需内联二次确认，文案明确“不会删除任务产物、图片、音频或 timeline”，清空后刷新为空态（若有 active 只保留进行中）。

### 调用模型的职责与图片编号

- 调用模型直接阅读返回的图片：自行写画面描述；结合画面与（若已转写的）音频文本决定是否精看；阅读精看放大图后自行回答。若调用模型不支持图片输入，工具文本会给出明确的图片已落盘提示，不伪造描述。
- `coarse.images[]` 是粗看图片的权威顺序表：`imageIndex` 是从 1 开始的**返回图片序号**（不是格号），新任务（0.17.0 起）`role` 只有 `sheet`。旧 timeline（≤0.16.1）仍可能含 `cover`/`first`，只读兼容，不迁移/不改写。
- `shots[].sheet` + `shots[].cell`（或 `frames[]` 同名字段）定位该段画面在**哪张拼图的哪一格**；`coarse.images[]` 的 `imageIndex` 给出这张拼图是本次返回的第几张图。0.7.1 起另有粗看统一编号 `frameNo`（平台封面 0（如有）→ 抽样帧 1..N，跨张连续），拼图格左上角烧录的数字就是 `frameNo`；0.17.0 起封面为 sheet-1 cell 1，第一个视频采样在 cell 2（N=15 起为 sheet-2 cell 1）；这些字段（`shots/frames/coarse.images` 等）保存在 `timeline.json` 中；**0.13.0 起模型文本不再逐条返回镜头/帧/预算/帧号表**，只给图片块与必要提示。
- `av_status` 已回传图片后不重复附图；完整映射在 `timeline.json` 的 `coarse.images[]`。`av_inspect` 的 `deepViews[].images[]` 同样记录本次返回的放大拼图顺序（1 起），`frames[]` 给出每格的图号归属与秒数——这些明细在 `timeline.json` 中，0.13.0 起不再进入模型文本；`av_inspect` 不生成 `answer` / `model`。

### 模型实际收到什么（0.13.0 起）

- **粗看（`av_analyze` / `av_status`）**：只收到返回的图片块 + 一段简短文本。0.16.0 起文本包含 `粗看完成：jobId=…`、返回图片数量（0.17.0 起只数 sheet；封面入格时说明“平台封面已拼在 sheet-1 第 1 格（编号 0），不单独返回”）、必要警告（如 LNN 缺失回退 HSV、转写失败、附图失败、长视频停止/解析可能不完全）、台词文件指针（`<产物目录>/audio/transcript.json`，共 N 句；仅成功时；**不再逐句注入时间戳台词**），以及“本次产物详细数据：`<产物目录>/timeline.json`…”和继续 `av_inspect` 的提示。
- **精看（`av_inspect`）**：只收到本次放大的拼图块 + 简短文本（`精看完成：jobId=…（deep-00N，返回 N 张放大拼图）`、`deepViews` 累计条数、必要警告、`timeline.json` 路径提示）。
- **纯音频 / 音频转写**：只收到台词文件指针与 `timeline.json` 提示（不再注入句级台词）；纯音频还会提示“没有画面，不能调用 av_inspect”。
- **结构化返回值**也只含 `jobId/status/stage/artifactDir/text/images`（失败时另有 `failedStage/failureCode/retryable/hint/reason`）；**不再返回 `timeline` 或 `deepView` 对象**。完整 `shots/cuts/marks/frames/deepViews/transcript` 等在产物 `timeline.json` 里，程序需要细节时自行读取该文件；只看画面理解视频时无需阅读。

## 精看抽帧策略（0.6.0 / S3.3；adaptive 默认）

### adaptive（默认，按画面变化自适应）

- **不做内容理解、不自动选段**：模型仍点名区间（`from/to`）或精确时刻（`times`）；插件只在点名窗口内决定“哪些时刻值得取帧”，不调用视觉模型、不生成描述或回答。
- **活动度扫描**（`src/activity.js`）：对窗口调用 avu 内嵌视觉层（`src/storyboard`，来源 `dsh-video-storyboard 0.9.0`）的 `scanShots`（`threshold:'auto'`，只用返回的归一逐帧分数 `stats:[{t,score}]`，0–255 刻度，暗场/黑边已由上游归一）。扫描帧率取源帧率、源高于 30fps 时封顶 30fps；摘要 `p50/p90/p95/max/frames/scanFps/scanMs` 写入 `deepView.activity`。若 `scanShots` 缺失/执行失败/无可用分数，adaptive **明确报错（带原因、可重试）**，绝不静默回退等间隔；可稍后重试或临时传 `mode:'uniform'`。
- **自适应规划器**（`src/inspectPlan.js`，纯函数，四步）：
  1. **静态底网（base）**：`staticEverySec=2` 秒，窗口内等距取中点（0–3s→0.75/2.25s；4.5–8.5s→5.5/7.5s）；同时受最快密度上限 `minGap=1/fps` 约束（例如 fps=0.25 时 minGap=4s，3s 窗口只留 1 个中点），且不会密于源帧率。
  2. **变化量积分（motion）**：按时间遍历扫描帧，`acc += max(0, score - motionFloor)`；`T = 4 × 30 × motionEquivSec = 90`（默认）；`acc ≥ T` 且当前帧分数大于去噪地板、距上一个 motion 点 ≥ `minGap` 时取当前帧并清零。静态噪声/轻微晃动（分数 ≤5）不积分、不产生运动点。
  3. **尖峰必取（peak）**：在 ±`peakHalfWindowSec`（默认 0.2s）内为局部最大且 `score ≥ peakAbs`（默认 15）的帧；按分数从高到低取，峰之间仍需间隔 ≥ `minGap`；分数相同的平顶只取最早一帧。尖峰在合并时优先于 motion/base，解决 5.83s/7.50s 这类一闪而过的动作被等间隔/积分漏掉的问题。
  4. **高变化补位（fill）**：已选点（base+motion+peak 去重后）少于 `maxFrames` 时，用剩余扫描帧按分数从高到低补入 `score ≥ fillFloor`（默认 10）且与已选点间隔 ≥ `minGap` 的帧，直到补满或候选耗尽；静态窗口所有分数都低于 fillFloor，所以不补位、保持约 2s 一帧。
- **合并/裁剪**：同一 `minGap` 内保留优先级更高者（peak > motion > base）；超过 `maxFrames` 时从低优先级开始裁：先 fill，再 base（离其他已选点最近、位于高变化簇中的底网点先裁），然后 motion、peak 中分数最低者。最终按时间升序，每个点记录来源 `base/motion/peak/fill`；来源计数与计划时刻写入 `deepView.sampling.counts / sampling.points`。
- **精确渲染层**（`src/inspectRender.js`）：按规划时刻调用 avu 内嵌视觉层的 `frames.extractFramesBatched`（稀疏时其内部走 `extractFrameWithFallback`）取帧，再用 `sheet.composePacked` + `sheet.encodePngBuffer` 拼图、编号、编码；**不再走 `runStoryboard`/`fillGaps`**。运行时只检查内嵌 helper（另含 `fitCanvas`）齐全；helper 缺失/取帧不完整/拼图或编码失败都明确报错，不静默回退。0.8.0 起不再依赖或校验外部 storyboard 版本。`frameAt` 按 ffmpeg 源帧语义 `ceil(T×源fps)/源fps`、并钳制到最后一个真实源帧，为对齐后的实际取帧时刻（偏差 ≤ 1/源 fps；例如 30fps 下请求 5.83s→5.833s、0.75s→0.767s）；`start/end` 为该点邻域（±minGap/2，钳制在请求区间内），保持旧字段兼容。
- **multi-sheet（多张拼图）**：`maxSheets` 1–3、默认取配置 `inspectMaxSheets`（默认 1）；adaptive 与 times 都按时间顺序把总帧数尽量均分到 `min(maxSheets, 总帧数)` 张（例如 24 帧→2 张各 12 格，48 帧→3 张各 16 格）。每张用等大网格（由该张帧数与画面宽高比取最接近方形、少空位的列×行；如 12 格→4×3、16 格→4×4、24 格单张→5×5），画布宽高比随网格调整使每格保持源画面比例、不额外裁切；不足整格的空位是无编号灰色占位条（如 7 帧→4×2 最后一格为占位）。每张 `cell` 从 1 起、`sheet` 全局从 1 起；落盘 `inspect/<viewId>/sheet-1.png … sheet-N.png`，返回的图片顺序与文本映射按 sheet 升序；**多张只改变单格大小/清晰度，不增加总帧数上限 `maxFrames`**。
- **fps 语义**：adaptive 下 `fps` 是“最快采样密度上限”，相邻取样最小间隔 `minGap = max(1/fps, 1/源fps)`（30fps 源且 fps≤8 时即 1/fps）；它不是“每 1/fps 秒必取一帧”，静态画面由 2s 底网决定、实际更稀。默认 4、范围 0.25–8；`maxFrames` 默认 12、adaptive 允许 1–48（uniform 仍 4–48；超出范围按上下限夹取）。临时传参不写回配置。

**四步默认阈值（S3.3.1 标定后常量；标定记录在工作区维护，不随发布包分发）**：`staticEverySec=2`、`motionFloor=5`、`motionEquivSec=0.75`（T=90 分数·帧）、`peakAbs=15`、`peakHalfWindowSec=0.2`、`fillFloor=10`；均可在配置页“精看抽帧策略/进阶”逐项调整（带详细中文解释）。

### uniform（回滚档，0.5.0 行为）

- `mode:'uniform'`（或配置 `inspectMode:'uniform'`）执行旧的 `planInspectSampling` + `runStoryboard`：固定等间隔、不扫描活动度；默认参数下 3s@4fps/maxFrames12 仍 12 格、0.5s 短窗仍 4 格，返回的 `frames/images` 旧字段与 0.5.0 等价，只新增可选 `mode/sampling/sheetCount/cellCount`。`fps` 上限由 4 放宽到 8（默认仍 4）；`maxFrames` 仍 4–48；`maxSheets` 可传 1–3（默认 1，传给 storyboard 的 `maxSheets`）。该档保留上游 `fillGaps` 原有行为，不承诺消除 0.4.1 已知的短窗限幅。

### times（精确时刻，不扫描）

- `times: number[]`，绝对秒，1–48 个点，每个 `0 ≤ t < duration`（等于或超过时长会被拒绝）；内部按升序排序并去掉间隔 <0.05s 的重复点（保留较早者）；恰好 0.05s 相邻保留。`question` 仍必填。
- `times` 与 `from/to/fps` **互斥**：同时传入明确中文报错、不抽帧、不写 deepView、不建目录；`mode:'uniform'` 与 `times` 同时传也拒绝；空数组、非数组、非数字、负数、≥时长、超过 48 个都会在扫描/渲染前被拒绝。`times` 不使用 `maxFrames`（48 点是独立上限），`maxSheets` 仍生效。
- 不扫描、不插值，直接按去重后的点渲染；`range={from:min(times),to:max(times)}`、`mode:'times'`；`deepView.times` 保存原始请求数组，`sampling.timesActual[]` 在 `timeline.json` 中逐点记录“请求点 → 实际帧时刻 → 偏差（秒）”（0.13.0 起不进入模型文本）；`frameAt` 按源帧对齐（`ceil(t×源fps)/源fps`，并钳制到最后一个真实源帧；偏差 ≤ 1/源 fps），`start/end` 为该点 ±半源帧邻域。例：30fps 下 `times:[7.5,5.83,6.13,6.53]` → 实际帧时刻 `5.833/6.133/6.533/7.5`（4 帧、1 张、升序）。
- 例如 `times` 24 点 + `maxSheets:2` → 2 张各 12 格、每张 `cell` 1–12、`sheet` 1/2、24 帧无漏无重且按时间连续；48 点 + `maxSheets:3` → 3 张各 16 格；48 点即使配置 `inspectMaxFrames=12` 仍成功渲染全部 48 点（`times` 用独立 48 上限），49 点仍被拒绝。

### deepView 新增可选字段（旧字段全部保留）

- 旧字段不变：`id/createdAt/range/question/fps/requestedMaxFrames/inspectLimit?/frames/images/timings`；`frames[]` 仍严格是 `{cell,sheet,start,end,frameAt,width,height}`，`images[]` 仍带 `imageIndex/role/sheet/image/width/height/cellW/cellH/cellUniform/cells`。uniform 的 `fps` 是均匀帧率；adaptive 的 `fps` 是最快密度上限；times 的 `fps` 与 `requestedMaxFrames` 为 `null`。
- 新增：`mode: 'adaptive'|'uniform'|'times'`；`times`（仅 times 模式，原始请求数组）；`sampling`（adaptive：`mode/fpsCeiling/maxFrames/maxSheets/minGap/params{staticEverySec,motionFloor,motionEquivSec,peakAbs,peakHalfWindowSec,fillFloor,baseFps,integralThreshold}/sourceFps/counts{base,motion,peak,fill}/points[{t,source,score}]/sheetCount/cellCount`；uniform：`mode/fps/maxFrames/maxSheets/targetFrames/cuts/minGap`；times：`mode/requestedCount/normalizedCount/dedupedCount/dedupeGapSec/sorted/times/timesActual[{requestedAt,frameAt,deltaSec,cell,sheet}]/maxSheets/sheetCount/cellCount`）；`activity`（仅 adaptive：`{p50,p90,p95,max,frames,scanFps,scanMs}`）；`sheetCount/cellCount`（三种模式均有）；`timings` 增加可选 `scanMs/renderMs`。`schemaVersion` 仍为 `avu.timeline.v2`。
- 日志与持久化：精看参数/模式/来源计数/耗时写入产物根目录的 `run.log`；`timeline.json` 保存完整 deepViews；插件仍无模型调用。

## 输入与链接解析（S2 回归保留）

支持：

- 本地视频文件路径；
- 抖音：`v.douyin.com` 短链、分享文案中的链接、`douyin.com/video/<id>`、`modal_id=<id>`、`iesdouyin.com/share/video/<id>`；
- B 站：`bilibili.com/video/BV...`、`av<号>`、`m.bilibili.com`、`b23.tv` 短链及分享文案；带 `?p=N` 时取对应分 P。

分享文案：链接取文案中**最后一个 `http(s)`**；抖音在最后一个 `:/` 之后、URL 之前取「标题 + `#` 标签」（并剥掉开头形如 `:2pm` 的时间标记、`03/12` 类的日期标记与 `H@v.fb` 类随机码）；B 站在 `【…】` 中取标题（支持嵌套括号）。解析出的 `shareTitle` / `shareTags` 写入时间轴；正式标题仍以平台接口为准，`shareTitle` 作为兜底与对照。

解析流程：提取 URL → 短链跟随跳转取 id → **已打开的 Aurabot 抖音 Edge**（读取其 `DevToolsActivePort` 并用 CDP 在抖音页面内调 `aweme_detail` 详情接口，沿用其登录态；不读取 cookie）→ 取得元数据、视频地址与封面图地址 → 带 UA/Referer 下载视频与封面（`source/cover.<ext>`）→ `ffprobe` 校验可解码 → 进入与本地视频相同的粗看/精看管线。B 站走公开的 `view` / `playurl` 接口（Node fetch，不依赖浏览器），封面取 `view.data.pic`，必要时支持分段下载后 ffmpeg 合并。封面下载失败不阻断粗看，`source.cover` 缺失、`coarse.fixed.cover` 记为 `unavailable`。

浏览器候选顺序：

1. `browserCdpPort` / 环境变量 `AVU_BROWSER_CDP_PORT` 指定的调试端口；
2. 已运行的 Aurabot 抖音专用 Edge：按 `$DSH_HOME/plugins-data/aurabot/douyin/edge-profile/DevToolsActivePort` 发现并连接（只连接正在运行的实例，不启动、不修改它）；
3. avu 自带 Edge 持久化资料目录：`$DSH_HOME/plugins-data/avu/browser-profile`（可用 `browserProfileDir` 覆盖）。不存在可用浏览器时由插件以带界面的 Edge 启动并放到屏幕外（`--window-position=-2400,-2400`），首次启动较慢；不登录的干净资料目录也能读取公开视频详情（开发侧已实测 `status_code=0`），需要登录/遇到风控时会返回明确错误并提示登录。

调试/测试时可用环境变量 `AVU_BROWSER_OWN=1` 强制只使用 avu 自带浏览器。DSH 内置浏览器本次未找到可由 Host 插件直接调用的公开 CDP 入口，未作为依赖。

### 平台元数据与热评（0.5.0 / S3.2；热评默认关闭）

> **热评默认暂缓**：配置开关 `fetchHotComments` 默认 `false`。关闭时 avu **不请求任何评论接口**（不调用抖音 `comment/list`，也不调用 B 站匿名 `finger/spi` / `nav` / `reply/wbi/main`），`source.metadata` 不写 `hotComments` / `commentsStatus` / `commentsReason` / `commentsMessage`，链接任务只保留标题、简介、封面、既有平台安全摘要、抽帧拼图与时间轴。需要恢复 0.5.0 热评取数时，在侧栏「音画理解（avu）」→「视频」分区把 `fetchHotComments`（“获取平台热评（默认关闭）”）设为开启并保存（配置保存即生效）；热评本身后续主要交由 Aurabot 的抖音/B 站模块处理。

链接任务的 `source.metadata` 在原有安全摘要上补全（只落安全摘要，不落 URL/Cookie/签名参数）：

- **抖音**（同一份 `aweme_detail`，参考 Aurabot `normalizeAweme` 口径）：`likes`/`comments`/`shares`/`collects`（`statistics.digg_count/comment_count/share_count/collect_count`）、`category`（`video_tag[].tag_name`，≤10）、`summary`（`chapter_abstract`，≤600 字）、`chapters`（`chapter_list` 的 `desc：detail`，≤8 条）、`music`（`title - author`，≤60 字）、`authorSecUid`、`createdAt`（毫秒）；保留原有 `awemeId/title/desc/author/durationMs/tags`。
- **B 站**（同一份 `view`，参考 Aurabot `view()` 字段映射）：`play`/`like`/`reply`/`favorite`/`coin`/`share`、`tname`（分区）、`authorMid`、`pubdate`（毫秒）；保留原有 `bvid/aid/cid/page/pages/title/author/desc/durationMs`。
- **热评（仅 `fetchHotComments: true` 时）**：统一写入 `hotComments: [{name,text,likes}]`，按 `likes` 降序、空文本丢弃、最多 8 条；另有 `commentsStatus`、`commentsReason`（非 ok 时的原因码）、`commentsMessage`（固定中文说明，不回显原始异常文本），以及 `metadataStatus`（`ok`；整理异常时为 `failed` + `metadataReason='mapping_failed'`）。开关关闭时这些热评字段全部不存在。
- **状态语义（开启时）**：`commentsStatus=ok` 取数成功（列表可为空）；`unavailable` 平台要求登录、评论区关闭/不可用、未取得匿名 buvid 或 WBI key、没有可用的浏览器页面（原因码均为 `browser_unavailable`）；`failed` 已发起取数但网络/HTTP/风控/空响应/非 JSON/业务错误码失败，以及抖音页面调用连续两次抛错（原因码 `browser_unavailable`）。本地任务没有平台 `metadata`。热评取数失败只记录状态，绝不阻断粗看/精看，`coarseText` 会显示降级状态。
- **抖音热评（开启时）**：在现有抖音浏览器页面内同源 fetch `/aweme/v1/web/comment/list/`（`aweme_id, cursor=0, count=20, item_type=0`，签名由页面脚本自动加），失败最多重试 1 次。
- **B 站热评（开启时）**：匿名 `x/frontend/finger/spi` 取 `buvid3` → `nav` 取 WBI key → WBI 签名调用 `/x/v2/reply/wbi/main`（`type=1, oid=aid, mode=3, plat=1, web_location=1315875`）。匿名 buvid 只在内存中作为本次请求头使用；不读取/写入用户 Cookie，签名 URL 只存在于本次请求。

### 失败分类

链接任务失败时，`av_analyze` / `av_status` 的返回、文本与 job.json 都带 `failedStage` 与 `failureCode`：

| `failureCode` | 含义 | 可重试 |
|---|---|---|
| `unsupported_link` | 不是抖音/B站链接、无法识别 id，或图文作品/直播/广告没有可下载视频 | 否 |
| `login_required` | 平台接口要求登录 | 否（登录后重试） |
| `risk_control` | 接口返回空内容/非 JSON/业务风控码/验证页 | 否（按 `hint` 处理） |
| `source_unavailable` | 作品不存在、已删除、私密或不可见 | 否 |
| `expired` | 媒体地址已失效（403/404/410 或返回网页而非视频流） | 是（重新提交任务） |
| `network_error` | 网络错误或平台 5xx | 是 |
| `browser_unavailable` | 没有可用浏览器 / 页面执行失败 | 否（按 `hint` 启动或登录浏览器） |
| `download_failed` | 下载中断、超限或其它下载错误 | 视情况 |
| `decode_failed` | 下载完成但 ffprobe 读不出有效视频（损坏/非视频）或分段合并失败 | 否 |

凭据边界：不读取、不记录、不回显用户 cookie；只读调试端口与页面同源 `fetch`。开启 B 站热评时仅使用匿名 spi 返回的 `buvid3` 作为内存请求头，WBI 签名参数只在请求 URL 中即时使用；持久化的错误说明来自固定原因码文案，不回显原始异常文本。时间轴、job.json、日志只写安全摘要（标题、作者、id、页面地址、清晰度、字节数、平台统计数、热评文本与状态），**不写带签名的媒体直链、签名参数、Cookie 或请求头**。

## 产物

每次 `av_analyze` 或侧栏「音频解析」在 `outputRoot` 下新建一个文件夹。**0.11.0 起 `outputRoot` 默认是插件目录下的 `results/`**（`<插件目录>/results`），每次任务目录为 `<名称>_<YYYYMMDD-HHmmss>/`：

```
<插件目录>/results/<名称>_<YYYYMMDD-HHmmss>/
  video/
    sheet-N.png             粗看拼图（N 从 1 起）
    inspect-N.png           精看放大拼图（跨 deepViews 连续编号，N 从 1 起）
    cover.png               平台封面规范化中间图（链接任务；0.17.0 起已并入 sheet-1 cell 1/frameNo 0，不再单独返回）
  audio/
    transcript.json         清洁转写（sentences[].index/text + 可选平台 chapters/summary；完整时间戳在 timeline.transcript；无音频任务时目录为空）
  source/<平台>_<id>.mp4    链接任务下载的本地视频（本地任务没有此目录）
  source/cover.jpg          链接任务的平台封面原图（扩展名随图片格式）
  run.log                   阶段日志
  job.json                  任务状态快照
  timeline.json             权威时间轴（schemaVersion=avu.timeline.v2；与视频绑定，当前放根目录）
```

- 仅音频转写（`av_analyze` 纯音频 / 侧栏「音频解析」）时没有 `video/` 内容（目录保留为空），`audio/` 只有 `transcript.json`（0.12.1 起不再写 `transcript.txt`；0.16.0 起是清洁副本），根目录有 `run.log`、`job.json`、`timeline.json`。本地视频显式 `audio:false`、或云端已启用但未显式 `audio:true` 时，`audio/` 为空。
- 链接任务的目录名为 `<抖音|哔哩哔哩|链接>_<时间戳>`；下载文件名为 `douyin_<awemeId>.mp4` 或 `bilibili_<BV>.mp4`。
- 0.11.0 之前的旧产物仍保留在旧位置（`sheets/`、`inspect/deep-XXX/`、`logs/`、`fixed/`、根目录 `transcript.*`）；新任务不再创建这些旧目录。
- **修改 `outputRoot` 时自动迁移（0.13.0）**：在侧栏「高级设置」修改产物目录并保存时，把旧目录下含 `job.json` 或 `timeline.json` 的 avu 任务子目录移到新目录；同名冲突不覆盖并在提示中计数；非任务目录留在原处；有任务运行/排队时拒绝修改（409）。迁移后更新 `job.json` 的 `dir`/`timelinePath` 与 `timeline.json` 的 `source.artifactDir`；随后插件自动重载。

时间轴中的 `shots`、`frames`、`deepViews[].range/frames` 全部以**秒**为时间基准。`source` 在本地任务中为 `{ kind:'local', path, localPath, name, artifactDir }`；链接任务额外带 `kind: 'douyin'|'bilibili'`、`input`（原始分享文案/链接）、`url`、`pageUrl`、`id`（B站另带 `bvid`/`cid`/`page`）、`title`、`author`、`shareTitle`/`shareTags`、`desc`、`durationMs`、`quality`、`cover`（`{file,bytes,contentType}`，不落 URL）、`bytes`、`metadata`（含 0.5.0 的平台统计/分类/摘要/章节/配乐/分区与 `metadataStatus`；`hotComments` 及 `commentsStatus`/`commentsReason`/`commentsMessage` 仅在 `fetchHotComments=true` 时存在，见上）、`downloadedAt`；`source.path`/`localPath` 指向下载后的本地文件。

### 粗看时间轴：图片顺序、平台封面、统一编号 frameNo 与 sampling 字段（0.7.1 / S3.4）

- **`coarse.images[]`**：按实际回传顺序排列，`{ imageIndex, role, file, width, height, ... }`。**新任务（0.17.0 起）只含 `role:"sheet"`**，`imageIndex` 仍从 1 开始并等于 `images` 数组位置；旧 timeline 的 `cover`/`first`（含 `label`、`isVideoFrame`、`frameAt`）只读兼容。`sheet` 另带 `sheet`、`cellW/cellH`、`cellUniform`、`cells[]`、`cols`、`rows`、`filled`、`capacity`。
- **固定帧 `fixedFrames[]`**：0.17.0 起新任务一律为空数组（封面已入格）；旧 timeline（≤0.16.1）可能含单独的平台封面固定帧，只读兼容，不迁移/不改写。旧 timeline 还可能含 `role:'first'` 和 `coarse.fixed.first`。
- **抽样帧 `shots[]` / `frames[]`**：0.7.0 起由 `src/coarsePlan.js` 规划、`src/coarseRender.js` 渲染（不再用 storyboard 的 tier/strategy 格子排版）。`shots[]` 字段：`id,index,frameNo,cell,sheet,start,end,frameAt,width,height,source`；`frames[]` 另带 `id,shotId,timestamp,image,requestedAt,source`。`source ∈ anchor|floor|min|fill`。`shots[].start/end` 是该点所在单位的区间（fill 点是 ±半源帧邻域）；`frames[].requestedAt` 是规划时刻，`frameAt` 是源帧对齐后的实际取帧时刻（`ceil(t×源fps)/源fps`，并钳到末帧）。
- **统一编号 `frameNo`（仅粗看；0.7.1 / `coarse.numbering='cover0-sampled1'`）**：平台封面（如有）= **0** → 粗看抽样帧 = **1..N**（按时间升序、**跨 sheet 连续不重置**）。本地无封面任务从 1 起。**拼图格左上角烧录的数字 = frameNo，不是格号**；`sheet`（1..N）、`cell`（每张 1..15）与 `coarse.images[].imageIndex` 的含义不变。0.17.0 起 cover 在 sheet-1 cell 1 烧编号 0（只出现一次，占 1 个已填格）；`frames[]/shots[]` 仍只含 frameNo≥1 的 N 个视频采样（第一个视频帧在 sheet-1 cell 2）。旧 timeline 的 cover 是独立图、不进 sheet 格，只读兼容。**不再有独立 fixed 首帧；片头画面由编号 1 的抽样帧代表（frameAt 以时间轴为准，未必恰为 0s）**。`av_inspect` 的编号语义不变（每条 deepView 仍从自己的格号 1 起）。0.7.0 旧 timeline（无 `coarse.numbering` 标记、抽样从 2 起）文本仍自动按旧口径显示。
- **`coarse.sampling`（0.7.x）**：`{tier,durationSec,minFrames,tierMaxFrames,maxFrames,maxSheets,capacity,floorSec,integralSeconds,budget,maxCanvasSide,counts{anchor,floor,min,fill},anchorCount,anchorMerged,floor{sec,enabled,longSegments,added,skipped},minSplit{target,added,reached},fill{added,threshold}}`。0.17.0 起增 `cellCapacity=maxSheets×15`、`coverReserved`（c=0/1）、`minSheetsNeeded=ceil((minFrames+c)/15)`，`capacity=maxSheets×15−c`（可用视频采样容量），`maxFrames` 是生效顶线 = `min(tierMaxFrames, capacity)`；另有 `coarse.floor`（同 floor 摘要）、`coarse.marks[]`（积分锚点）、`coarse.threshold`（cut 检测阈值）、`coarse.layout={kind:'avu-grid',cols:3,rows:5,cellsPerSheet:15}`。旧的 `factor` 字段已移除。
- **`coarse.sheets[]` / images 的 sheet 项**：`{sheet,file,width,height,cellW,cellH,cellUniform,cols,rows,filled,capacity,cells[]}`，`cells[]` 为 `{cell,width,height,frameNo}`（封面格另带 `source:"cover"`，`{cell:1,frameNo:0}`）；`cells.length === filled`，最后一张不足 15 格的位置是灰色无编号占位条（不代表帧）。
- **旧 timeline 兼容**：0.6.x 旧 timeline 没有 `frameNo` 时 `coarseText` 自动退回旧版「shot-N | 图…」文本，`coarseImagesOf` 也仍能读旧 `coarse.sheets`。新 timeline 的 `schemaVersion` 仍是 `avu.timeline.v2`，只新增可选字段。`coarse.strategy` 不再写入。
- `coarse.fixed`：0.7.1 起为 `{cover: 'ok'|'unavailable'|'failed'|'not_applicable', errors: []}`（不再有 `first`）。0.17.0 增 `coarse.cover`：成功 `{embedded:true,sheet:1,cell:1,frameNo:0,file,normalizedFile,width,height}`；失败/无封面 `{embedded:false,state:'failed'|'unavailable'|'not_applicable',errors?}`；`coarse.fixed.cover` 仍为 `ok` 时 `embedded:true` 才表示入格成功。0.7.0 旧 timeline 仍可能带 `first`。`coarse.numbering='cover0-sampled1'` 是 0.7.1 新时间轴的标记。

拼图几何字段：`coarse.sheets[]` 的 `width`/`height` 是整张 PNG 的尺寸；0.7.x 的粗看每张都是 3×5 均匀骨架（16:9 默认 798×737、单格 265×146），每张 `cols=3, rows=5`，`cellW/cellH` 跨张相同。旧 timeline 或精看 `deepViews[].images[]` 仍可能是多级布局，此时坐标/显示换算必须使用 `cells[]` 或 `shots[].width/height`，不要用 `cellW`/`cellH` 套整张图。

任务阶段：`queued → resolving → downloading → validating → probing → extracting → done`（失败时停在对应阶段）。**0.4.0 起没有 `describing` 阶段，也没有插件侧视觉模型调用。** 链接任务的 job.json 另含 `inputKind: 'url'`、`platform`、`inputUrl`、`inputRaw` 与解析后的 `sourceInfo`。

## 粗看抽帧策略（0.7.1 / S3.4；低变化时间底网）

- **只改粗看**：`av_inspect`（adaptive 2s 静态底网 / uniform / times）的规划、文案与编号全部不变。
- **时长 min–max 档表**（替换 0.6.0 的“越长越少”降频）：

| 时长 | tier | minFrames（硬底线） | maxFrames（硬顶） |
|---|---|---:|---:|
| ≤30s | `<=30s` | 10 | 30 |
| 30s<d≤3min | `30s-3min` | 15 | 40 |
| 3min<d≤10min | `3-10min` | 24 | 40 |
| 10min<d≤20min | `10-20min` | 35 | 50 |
| >20min | `>20min` | 40 | 60 |

- **固定 3×5 均匀网格**（avu 自有 `src/coarseRender.js`，不再走 storyboard 的 tier/strategy/fillGaps 排版）：每张 3 列×5 行 = 15 格，同格同尺寸（16:9 默认 798×737、单格 265×146），所有 sheet 同一骨架；最后一张不足 15 格留灰（无编号占位条，不放大剩余格）。`maxSheets` 默认 4、范围 1–4 → 容量 = maxSheets×15（默认 60）；**有效 maxFrames = min(档表 maxFrames, maxSheets×15)**。若 maxSheets×15 < 该档 minFrames，在扫描/取帧之前明确报错并提示所需张数（不悄悄缩格、不降低 min）。
- **锚点**：真实切点（`runStoryboard` 的 lnn 检测结果，不能用 planOnly，planOnly 会改走 hsv 切点）+ 同一次 mc 扫描算出的积分点（`integralMarks`，`equivSeconds=integralSeconds` 默认 6，**不再按时长拉长**）+ 0/片尾；相邻锚点之间为一个锚点段，先给一个中点采样（`source:'anchor'`）。间隔 <0.08s 的边界按 storyboard `framesFromBounds` 同口径略去。
- **floor（低变化时间底网）** `coarseFloorSec` 默认 5、范围 2–30、0=关：对每个**原始锚点段**长 > 该值的段（无切点、无积分点），对半分，两半的中点各取一帧（原中点被替换，净 +1 帧，`source:'floor'`）；**不递归**，按段长从长到短优先，最多用到 maxFrames；被顶线舍弃的长段计入 `skipped`。只看时间，不看分数。
- **min 补拆**：floor 后仍 < minFrames → 继续把**当前最长**单位对半拆（新点 `source:'min'`），直到 minFrames（短到不能再小于一个源帧时停）。
- **高分补位**（可选，min 之上有余量才发生）：用同一次 mc scan 的 stats（`score ≥ result.threshold`，即 cut 检测的自适应阈值），按分数从高到低补入与已有点间隔 ≥1/源fps 的帧，直到 maxFrames；`source:'fill'`，`start/end` 是该点 ±半源帧邻域。不混用 adaptive 的 abs 刻度阈值。
- **锚点超顶线**：若锚点自身就 > maxFrames，用 storyboard 同款“合并最短邻段”压到 maxFrames（记录 `anchorMerged`）；此时名额已满，floor 无份。
- **实测（《一日一年》169.088s，30s-3min 档 min15 max40）**：32 刀 + 2 积分点 → 35 锚点段（19 个 >5s）；floor 名额 40−35=5 → 按最长选 5 段（含花段 41.533–61），**40 帧、3 张（15+15+10）、frameNo 1..40**；花段得 41.533–51.267 @46.400 与 51.267–61 @56.133（旧版只有 @51.267 一格）。其余 14 个长段因 max40 舍弃（skipped=14，`minSplit.added=0`, `fill.added=0`）。无 fixed 首帧、3 张拼图依次为图1/图2/图3（imageIndex 1..3）。
- **实现**：`src/coarsePlan.js`（纯规划：锚点→floor→min→fill）、`src/coarseRender.js`（3×5 渲染与 frameNo 烧录）、`src/sampling.js`（档表/容量/floor 配置）、`src/analyze.js`（先跑一次 `runStoryboard` 仅为切点链路，其排版与拼图丢弃；再 `scanShots`+`integralMarks` 取锚点，按规划自行渲染）。
- **退役的粗看配置**：`maxFrames`、`durationTiers`、`strategy` 不再在 schema/设置页中（旧 profile 里残留的键不生效）。`budget`/`maxCanvasSide` 仍用于 3×5 的 fitCanvas 格尺寸。

## 旧产物自动清理（T3 / 0.15.0）

- **默认开启**：`artifactCleanupEnabled=true`；保留天数 `artifactCleanupRetentionDays=3`，可在侧栏「高级设置 → 旧产物自动清理」改为 1–365 的整数。两项都是 live 配置（保存即生效，不重载插件）。
- **触发**：插件初始化完成后立即扫一次；之后每小时扫一次（定时器 `unref`，插件卸载时清理）；保存清理开关或保留天数时再立即扫一次。
- **年龄口径**：对每个 avu 任务目录，取 `timeline.json` 的 `updatedAt`（没有则用该文件 mtime）与 `job.json` 的 `updatedAt`（没有则用该文件 mtime）中**较新者**；只有它早于「现在 − N 天」（严格早于）才删除。近期做过 `av_inspect` 会更新 timeline，因此会重新计时。
- **范围**：只处理当前 `outputRoot` 顶层、且直接含 `job.json` 或 `timeline.json` 的目录，整个目录删除。`models`、`results`、`src`、`docs`、`node_modules`、`.git`、locale 等保留名即使含标记也不处理；普通非任务目录、`.gitkeep`、用户文件、profile、部署源码不会动；指向根外的符号链接/junction 直接跳过，不跟随。
- **活动保护**：只要有任务在运行/排队、ASR worker 正忙，或模型下载正在进行，本轮整轮跳过并等下一轮；删除失败只记日志并继续处理其他目录，绝不影响插件启动与任务。
- **安全拒绝**：输出目录为空、磁盘根目录、用户主目录或其上级会被拒绝清理；清理日志记录扫描数、删除数、释放字节数与失败数/原因（插件 logger 的 `[avu cleanup]`）。
- **注意**：若你把 `outputRoot` 指向测试产物等自定义目录，启用默认后，超过 3 天未更新且顶层含 `job.json`/`timeline.json` 的任务目录会被清掉；验收报告/截图/测试资料目录若不含顶层任务标记则不会被清。默认 `outputRoot` 是 `<插件目录>/results`。
- 开发记录与验收证据在工作区维护，不随发布包分发；本版变更摘要见 CHANGELOG.md。

## 安装 / 配置（desktop profile）

本仓库目录就是本地 bundle，可在 DSH 的 **Plugins > Add plugin** 选择本目录，或由已有权限的会话执行 `plugin_manager install_bundle`。

### 侧栏页（0.11.0 / S4.3）：音频解析 / 视频 / 音频 / 模型管理 / 高级设置

从 DSH 左侧栏的 **「音画理解（avu）」** 进入（不再走插件页）。页面 banner 分五个分区，默认显示 **音频解析** 主页：

- **音频解析（主页）**：输入本地音频或视频文件的完整路径，点击「开始解析」，插件直接提取音轨并做 VAD + 语音识别，只生成转写文本与时间轴产物——**不调用任何模型、不生成回答、不需要模型工具调用**。0.18.0 起本页另内嵌「解析日志」区域（独立台账 + 分页/筛选/详情/清空，见上文）。结果写入 `<插件目录>/results/<名称>_<时间戳>/`：`audio/` 下只有一份 `transcript.json`（0.16.0 起为清洁副本：`sentences[].index/text` + 可选平台 chapters/summary；首页时间轴仍从 `timeline.transcript` 读取）；0.12.1 起不再保留 `words`/`wordCount`，也不再写 `transcript.txt`，根目录 `timeline.json`、`job.json`、`run.log`。支持常见音频格式与带音轨的视频（只解析音轨，不抽帧）；只接受本地文件路径，不支持链接；只做转写，不做说话人分离/情绪/音频事件。Host 接口：`POST /dsh-av-understand/parse {input}` → `jobId`；`GET /dsh-av-understand/parse/:jobId` → 状态/阶段/产物目录/转写结果；状态完成时为 `audio_ready`。
- **视频**：视频相关默认参数（8 组中的 6 组：来源与热评、粗看抽帧、精看抽帧策略、精看进阶阈值、精看次数与等待、精看放大图）。
- **音频**：本地音频转写（ASR）与 VAD 参数。
- **高级设置**：基础设施与路径（`outputRoot`、`audioDataRoot`、`audioModelOrigins`、ffmpeg/ffprobe、浏览器等），保存后插件自动重载；另有「旧产物自动清理（保存即生效，无需重启）」分组（默认开启、保留 3 天、可自定义 1–365 天）。
- 三个设置分区合计 43 个行为/基础设施配置项（含 0.16.0 的 waitMode、0.17.0 的 lnnPolicy 与 T3 的 2 个自动清理项）；其余 12 个云端 ASR 配置项在「模型管理 → 云端引擎」页编辑（见「云端 ASR」一节），全部 55 个 schema 配置项都能在侧栏页找到。每项显示当前生效值、默认值、范围/步长与中文说明（可展开），支持修改、撤销、单项“恢复默认”和保存。保存写回 DSH 的同一份插件配置（经 `configEditor`）；volatile 项立即生效，基础设施项保存后插件自动重载。恢复默认会移除该字段在 profile 里的覆盖。每个分区各自保留未保存的草稿（切换分区不丢失）。
- **模型管理页（0.14.0 改版）**：顶部是「本地引擎 / 云端引擎」两个页签，版式参考原 `dsh-voice-to-text` 的语音模型页。
  - **本地引擎**：SenseVoice 多语 / Paraformer 中文两张引擎卡片（点击选中，非当前默认可点「设为默认」写 `audioEngine`，当前默认有徽标与模型清单）。上方卡片常驻显示当前实际模型目录（`<audioDataRoot>/models`）与视觉目录，并提供「更改目录」入口跳到高级设置的 `audioDataRoot`；保存时按 0.13.1 规则迁移模型。模型清单按引擎标出共用必需/当前默认引擎需要，显示名称、用途、大小、sha256、下载进度与失败原因，可下载/重试/清理（二次确认）；Silero VAD（两种引擎共用必需）、当前默认引擎需要的模型、下载中的模型，以及有音频转写运行/排队时拒绝清理。**视觉模型（LNN/TRNN）不再内置**：同一页的「视觉切点模型（本地，按需下载）」列出名称、用途、大小、sha256 与固定下载源，可下载/重试/清理（见下节 S4.4）；有视频任务运行/排队或正在下载时不能清理。
  - **云端引擎**：5 家服务商卡片（已配置/未配置、当前云端引擎高亮）；选中后编辑凭据（存入 DSH credentials，不回显明文）与各家的 Base URL/模型/引擎类型/语言，支持保存、清除凭据、测试连接、启用并设为当前云端引擎、切回本地；页顶始终显示当前实际使用本地还是云端。默认全部关闭，见「云端 ASR」一节。
- **插件页配置卡片已正式弃用**：`client.js` 不再注册 `plugins.row.config`（插件详情页的“设置”标签下没有 avu 配置卡片/按钮）；`cordis.patch.yml` 只作底层持久化与备份，不是面向用户的配置入口。

下面表格是这 39 项中行为参数的参考（分组以侧栏页为准）。这些值是模型在 `av_analyze` / `av_inspect` 中未显式传参时的默认值；用户明确要求多抽几次、抽得更密/更稀、换模式或分多张时，模型可在 `av_inspect` 中临时传 `mode`、`fps`、`maxFrames`、`maxSheets`、`maxInspects`、`times` 覆盖（不写回配置）：

| 字段 | 默认 | 说明（是什么 / 范围 / 调大调小 / 何时改 / 互相影响） |
|---|---:|---|
| `fetchHotComments` | false | 是否额外请求平台热评。默认关闭：不请求抖音/B 站评论接口，`metadata` 不含热评字段；开启后恢复 S3.2 的热评取数与降级逻辑。 |
| `maxInspectsPerJob` | 0 | 每个任务默认精看次数上限；0 = 不限，正整数 = 上限。次数在参数校验/抽帧之前检查，超限明确拒绝且不产生新 deepView/文件；`av_inspect.maxInspects` 可临时覆盖（0 = 不限）。`times/maxSheets` 不绕过它。 |
| `inspectMode` | adaptive | 精看抽帧模式：`adaptive`（默认，按画面变化自适应）——静态画面约每 2 秒一帧（由 `inspectStaticSec` 决定），动作/变化区自动加密，并优先保留高分尖峰时刻；`uniform` 是旧的固定等间隔回滚档，不扫描画面、行为与 0.5.0 一致，只在想完全复现旧版或排查问题时选它。调 strategy/阈值都不需要改本项；`av_inspect` 可临时传 mode 覆盖，不写回配置。 |
| `inspectFps` | 4 | 精看的默认帧率（帧/秒），默认 4，范围 **0.25–8**。adaptive（默认）下它是“最快采样密度上限”：相邻取样最小间隔 = 1/fps，动作再快也不会比它更密，但静态画面实际按 `inspectStaticSec`（默认 2 秒）更稀地抽帧；uniform 下仍是旧的均匀帧率语义（每 1/fps 秒均匀取样）。调大→动作区允许更密、更容易抓到快速中间态，但总帧数仍受 `inspectMaxFrames` 限制，看图开销随帧数增长；调小→动作区最大密度变低、更省帧，但可能漏掉 0.25 秒内的快动作，静态底网仍是 2 秒一帧。只有觉得动作区还不够密/太费图、或想回滚旧均匀档时才改；它与 `inspectMaxFrames`（总帧数上限）、`inspectStaticSec`（静态底网）、`inspectMotionEquivSec`（运动积分密度）互相影响。 |
| `inspectMaxFrames` | 12 | 单次精看默认最多返回多少格（总帧数上限），默认 12。adaptive 模式允许 **1–48**：超限时优先保留尖峰（peak）和运动（motion）点，先裁补位/底网点；uniform 回滚档仍按 **4–48** 处理（配置小于 4 时按 4）。调大→能看到更多中间态、动作区更密，但单次看图更贵（与 `inspectMaxSheets` 无关，图片张数不会抬高这个总上限）；调小→更省图。只有用户明确要求多看动作细节或只要 1 帧时才临时在 `av_inspect` 传 maxFrames 覆盖（不写回配置）；它与 `inspectFps`（最大密度）、`inspectStaticSec`、`inspectMaxSheets`（怎么分成多张）互相影响。`times` 模式不使用本项。 |
| `inspectMaxSheets` | 1 | 单次精看最多返回几张放大拼图，默认 1，范围 **1–3**（工具参数 `maxSheets` 同样只能 1–3，0/4 会被明确拒绝）。总帧数不变时，多张会把总帧数按时间顺序尽量均分（例如 24 帧→2 张各 12 格、48 帧→3 张各 16 格），每格更大更清晰，但不增加总帧数上限 `inspectMaxFrames`，也不会多抽帧。调大→单格更清楚、看图张数/开销增加；调小→更紧凑省图但格子更小。只在帧数多或画面文字/细节看不清时临时在 `av_inspect` 传 maxSheets，或把默认值改大；它不改变去重/阈值，只改变排版分张。 |
| `inspectStaticSec` | 2 | adaptive 模式的静态底网间隔（秒），默认 2，范围 **1–10**：无论画面多静，每约这么多秒至少保留一帧（在窗口内等距取中点，如 0–3 秒→0.75/2.25 秒）。调小→静态区也会多抽、时间分辨率更高但更费图（同时受 `inspectMaxFrames` 上限约束）；调大→更省图，但可能漏掉静态区内的细小变化（如字幕翻页、表情微动）。只在需要“静态也看更细”或想更省图时改；uniform 模式不使用本项。它与 `inspectFps`（最快密度上限）、`inspectMaxFrames`、`inspectPeakAbs/fillFloor`（静态高分是否另取）互相影响。 |
| `inspectMotionFloor` | 5 | **【自适应进阶阈值，通常保持默认，仅在想更敏感/更省图时调整】** 变化量积分去噪地板（score，0–100）：每帧只有超过它的那部分分数才计入运动积分，用来压掉静态画面里 0–6 分的轻微晃动/压缩噪声。调高→更不敏感、动作区更稀更省图，但慢速连续运动可能不触发积分；调低→更敏感、更容易触发运动点，但静态噪声可能带来多余帧。只在确认静态画面被误抽或慢动作漏抽时微调；它与 `inspectMotionEquivSec`（积分阈值）、`inspectPeakAbs/inspectFillFloor`（尖峰/补位门槛）、`inspectFps` 互相影响。 |
| `inspectMotionEquivSec` | 0.75 | **【通常保持默认】** 变化量积分阈值等价秒数（0.1–5）：运动积分阈值 T = 4 × 30 × 本值（分数·帧），积分每满 T 且距上一个运动点至少 1/fps 就取一个 motion 点。调低→动作区更密、更容易出现运动点（更费图）；调高→动作区更稀、更省图，但可能漏掉连续变化。只在觉得连续动作区抽得太少/太多时调整；它与 `inspectMotionFloor`（积分每帧计入多少）、`inspectFps`（最小间隔）、`inspectMaxFrames`（上限）、`inspectStaticSec`（底网）互相影响。 |
| `inspectPeakAbs` | 15 | **【通常保持默认】** 尖峰必取的绝对分地板（score 1–100）：在 ±`inspectPeakHalfWindowSec` 内是局部最大、且分数不低于本值的帧会作为高分峰按分数优先保留，确保一闪而过的动作/换页不被积分或底网漏掉。调高→更严格、小变化不再算尖峰（省帧但可能漏抓小尖峰）；调低→更容易抓到小变化，但静态噪声（实测静态最高约 6 分）或轻微晃动可能误入为尖峰。只有某些低对比素材确实漏了明显变化，或静态窗口出现误报时才改；它与 `inspectPeakHalfWindowSec`（局部窗口）、`inspectFillFloor`（补位门槛）、`inspectFps`（峰间距 minGap）、`inspectMaxFrames` 互相影响。 |
| `inspectPeakHalfWindowSec` | 0.2 | **【通常保持默认】** 尖峰局部最大窗口的半宽（秒，0.05–2）：某帧要在前后各 0.2 秒内分数最高才算局部最大尖峰（分数相同的平顶只取最早帧）。调小→窗口更窄、相邻近的多个高分帧更容易各自成峰（动作区可抽到更密的小峰，但可能多出重复点）；调大→只保留更稀疏的大峰（省帧但会压下邻近小峰）。只有想抓更密的小尖峰或想合并相邻峰时才改；与 `inspectPeakAbs`（必须达到的分数）、`inspectFps`（峰之间仍需 ≥1/fps）、`inspectMaxFrames` 互相影响。 |
| `inspectFillFloor` | 10 | **【通常保持默认】** 高变化补位的最低分（score 0–100）：尖峰/底线/运动点确定后，若还有名额，就按分数从高到低补入“分数不低于本值且与已选点间隔 ≥1/fps”的帧；静态窗口分数都低于本值，所以不会补位。调低→补位更多、动作区更密（更费图，接近上限）；调高→补位更少、更省图，但低谷变化可能不被补到。只在动作区补位不足/过多、或想调整省图程度时改；与 `inspectFps`（最小间隔）、`inspectMaxFrames`（剩余名额）、`inspectPeakAbs`（哪些已先占位）、`inspectMotionEquivSec` 互相影响。 |
| `waitMode` | auto | 等待模式：`auto`（默认）按视频时长动态等待；`fixed` 使用 `waitMs` 固定上限。旧 profile 的 `waitMs` 在 auto 下不再截断动态等待，设置页会提示清理。 |
| `waitMs` | 150000 | **仅 `waitMode=fixed` 时生效**的固定等待上限（1000–840000 毫秒）；超时返回 pending 和 jobId，任务继续，用 `av_status` 续查。 |
| `coarseFloorSec` | 5 | 粗看低变化时间底网（秒），0=关闭，开启时 2–30：相邻切点/积分锚点段 > 本值就对半分补 1 帧（原中点替换，净 +1），段越长越优先；floor 帧优先于高分补位，受 maxFrames 硬顶约束（舍弃的长段记 skipped）。调小→更密更费；调大→更省帧但长段可能只留一帧；0=关闭（只在 minFrames 不足时才拆最长段）。只看时间不看分数；不影响 av_inspect 的 2s 底网。与 minFrames/maxFrames、maxSheets 互相影响。 |
| `integralSeconds` | 6 | 粗看积分锚点等价秒数（1–30）：T=4×30×本值，累够 T 才加一个积分点；S3.4 起所有时长档统一用本值，不再按时长拉长。调小→积分点更密；调大→更稀。只影响锚点。 |
| `maxSheets` | 4 | 粗看最多几张拼图（1–4）。每张固定 3×5=15 格（同格同尺寸），容量=maxSheets×15；有效 maxFrames=min(档表 maxFrames, 容量)。容量 < 该档 minFrames 时扫描前报错并提示至少需要几张。调大→可容纳更多帧、张数/费用增加；调小→省图，但可能压低有效帧数或触发冲突。 |
| `budget` / `maxCanvasSide` | 2400000 / 1900 | 粗看 3×5 均匀网格的每张像素预算与长边上限（fitCanvas 定统一格尺寸：16:9 默认 1302×1221、单格 433×243；0.8.0 起提高以看清字幕/细节）。调大→可能更清晰但 token 更多；调小→更省但格子变小。 |
| `inspectStrategy` | full | 仅在 uniform 回滚档透传给 storyboard 的排版策略；adaptive/times 使用精确渲染层的固定等大网格，不使用本项（保留以兼容旧配置）。 |
| `inspectBudget` / `inspectMaxCanvasSide` | 1200000 / 1300 | 精看放大拼图每张像素预算与长边上限；uniform 透传 storyboard，adaptive/times 用于精确渲染画布尺寸。越大单格可能越清晰、看图 token 越多。 |
| `audioEngine` | sensevoice | 音频转写引擎：`sensevoice`（SenseVoice small·int8，中/英/日/韩/粤，自带标点与数字规整、自动语言）或 `paraformer`（Paraformer 中文 zh-2023-09-14 + CT-Transformer 标点）。只影响之后的任务；切换后首次会按需下载对应模型。 |
| `audioMaxThreads` | 4 | 本地语音模型 CPU 线程数（1–32）。调大在核多时可能更快但更占 CPU；调小更省资源。推理在独立 worker 子进程，不阻塞 DSH 主进程。 |
| `audioChunkMaxSeconds` | 30 | 送入 ASR 的单块最长秒数（10–60）；VAD 语音段按此合并。调大→上下文更完整、峰值内存/单次耗时略升；调小→更细碎。不改变句级时间戳。 |
| `audioVadThreshold` | 0.5 | Silero VAD 语音概率阈值（0.05–0.95）。调高→更严格、可能漏掉轻声；调低→更敏感、可能把背景音当人声。 |
| `audioVadMinSilenceSec` | 0.5 | 静音持续多久算一段结束（0.1–2s）。调大→片段更长更少；调小→切得更碎。 |
| `audioVadMinSpeechSec` | 0.25 | 短于本值的语音段丢弃（0.05–1s）；调大过滤更多短促噪声但可能漏掉短应答。 |
| `audioVadMaxSpeechSec` | 15 | 单段语音最长秒数（5–60）；超过由 VAD 切开。调大→长段更完整但单段推理更久。 |

已退役（0.7.1 起不在 schema / 设置页，旧 profile 残留也不生效）：`maxFrames`、`durationTiers`、`strategy`（粗看改由时长 min–max 档表 + 3×5 自有渲染器决定）。

**基础设施路径**也可在侧栏页的「高级设置」分区里修改（`cordis.patch.yml` 仍是底层持久化）：`outputRoot`（默认 `<插件目录>/results`；profile 不再覆盖）、`audioDataRoot`（avu 的模型数据根，默认 `<插件目录>`；其下 `models/` 放音频模型，`models/visual/` 放 LNN/TRNN 视觉模型）、`audioModelOrigins`（音频模型下载源，逗号分隔；留空用内置顺序 modelscope → huggingface → hf-mirror）、`browserCdpPort`、`browserProfileDir`、`browserPath`、`useAurabotBrowser`（默认 true）、`maxDownloadBytes`（默认 2GB）、`downloadTimeoutMs`（默认 10 分钟）、`ffmpegPath`、`ffprobePath`（默认 PATH）。修改 `outputRoot`、`audioDataRoot` 等基础设施项后插件会自动重载；volatile 行为参数立即生效。

`describe`、`describeMaxTokens`、`inspectMaxTokens`、`visionModel` 已在 0.4.0 移除；插件不再使用宿主 `llm` 服务。

## 音频转写（S4.1 / 0.9.0）

- **用法（0.16.0）**：本地纯音频文件（mp3/wav/m4a/aac/flac/ogg/opus 等）直接 `av_analyze({input})`，始终转写；本地视频不传 `audio` 默认 `audio:true`（粗看后本地转写），显式 `audio:false` 才只做画面；**云端 ASR 已启用时，视频/链接未显式 `audio:true` 不转写/不上传**（显式 `true` 才会发给已启用云端）；纯音频仍按当前引擎转写（云端已启用时会发送）。侧栏「音频解析」主页还可在不经模型/工具的情况下直接解析本地音频或视频音轨（内部提交 `audioOnly` 任务，同一条转写链路）。
- **结果**：可选字段 `timeline.transcript` 包含 `status`/`engine`/`model`/`language`/`durationSec`/`sentenceCount`/`text`/`sentences[{index,start,end,text}]`/`transcriptFile`/`timings`；**0.12.1 起不再有 `wordCount` 与 `sentences[].words`，也不再生成 `audio/transcript.txt`**。`audio/transcript.json` 是唯一转写产物；0.16.0 起写入**清洁副本**（每句仅 `index`/`text`，平台有非空 `chapters`/`summary` 时附带；不再含 `start/end`/引擎/耗时/词级 token）。完整句级时间轴和失败/引擎/耗时信息在 `timeline.transcript`；旧产物保持原样、不迁移/不改写。句级 start/end 已在完整 timeline 中钳制在 `[0, duration]` 并按时间升序。
- **纯音频任务**：`status='audio_ready'`，`timeline.media={kind:'audio', duration, container, audioCodec}`，没有 `coarse`/`shots`/`frames`，不返回图片；`av_inspect` 会明确拒绝并指向 `timeline.transcript`；`av_status` 返回同一份 timeline。
- **视频音频阶段**：粗看完成后进入 `stage='transcribing'`；成功追加完整 `timeline.transcript`（清洁副本落 `audio/transcript.json`）；失败只写入 `timeline.transcript={status:'failed',engine,error}`、不写清洁文件，并保留已完成粗看，任务仍为 `coarse_ready`。等待超预算返回 pending，用 `av_status` 续查。
- **引擎与模型**：`sensevoice`（默认，SenseVoice small·int8，中/英/日/韩/粤，自带标点/ITN、自动语言）与 `paraformer`（Paraformer 中文 zh-2023-09-14 + CT-Transformer 标点模型），由 `audioEngine` 选择。
- **0.15.1 超时/取消**：本地转写链路带阶段上限——probe 60 秒、decode 30 分钟、VAD 10 分钟、ASR 30 分钟（`EngineClient` 默认 30 分钟，可按请求覆盖）；超时/取消会真正 reject、终止并重建卡死的 worker（`/vad`/`/asr` 与 `/diarize` 一致），ffmpeg 超时/取消会杀掉子进程并清理半成品；任务失败按既有语义进入 failed（纯音频）或 `coarse_ready` + `transcript.status=failed`（视频 `audio:true`），串行队列继续，清理/迁移不会被永久挡住。avu 只使用自己目录下的模型（`audioDataRoot` 默认 `<插件目录>`）：silero-vad、sensevoice-small-int8、paraformer-zh-2023-09-14、punct-ct-transformer-zh-en-int8；缺失时按 `audioModelOrigins` 自动下载并校验大小/哈希。

## 云端 ASR（T2 / 0.14.0）

默认仍是**完全本地**。只有同时满足 `cloudAsrEnabled === true` 且 `cloudEngine` 为有效的 5 家之一，才会把**该次任务的 16k 单声道 WAV 音频切片**发送给所选服务商；只选服务商或只保存凭据不会上传，关闭/切回本地后云端选择保留但不生效。配置在「模型管理 → 云端引擎」。`resolveTranscriptionEngine(config)` 是唯一判定点；云端分支在任何上传/解码之前先 `assertCloudReady` 检查凭据完整性，缺字段直接抛出可读错误（不发半截请求）。

| 云端引擎 | 凭据字段（DSH credentials） | 直传方式（无需自备对象存储） | 结果解析 |
|---|---|---|---|
| 阿里云百炼（DashScope） | apiKey | 用阿里云内置「临时 OSS 上传策略」上传 WAV，再提交异步 `/api/v1/services/audio/asr/transcription` 并轮询 `/api/v1/tasks/:id` | `transcripts[].sentences[]`（ms→s） |
| 腾讯云 ASR | secretId、secretKey | TC3-HMAC-SHA256 签名；`CreateRecTask` 用 `SourceType=1` + base64 `Data`（每块 <5MB）与 `DataLen`，`SpeakerDiarization=0`，再轮询 `DescribeTaskStatus` | `ResultDetail[]`（StartMs/EndMs/FinalSentence） |
| 讯飞语音 | appId、accessKeyId、accessKeySecret | 录音文件转写大模型 `/v2/upload` 用 `fileStream`（二进制 WAV 请求体、`Content-Type: application/octet-stream`，不传 audioMode/audioUrl），再轮询 `/v2/getResult` | `orderResult` JSON 的 `lattice[].json_1best.st`（bg/ed ms） |
| 火山引擎 | apiKey | 豆包大模型录音文件识别极速版同步接口 `POST /api/v3/auc/bigmodel/recognize/flash`，`X-Api-Key`、`X-Api-Resource-Id: volc.bigasr.auc_turbo`、`X-Api-Sequence: -1`，body 的 `audio.data` 为 base64 WAV | `result.utterances[]`（start_time/end_time ms）或 `result.text` |
| OpenAI 兼容接口 | apiKey | `POST <Base URL>/audio/transcriptions` multipart（Bearer；`gpt-4o*` 用 `response_format=json`，否则 `verbose_json`），可自定义 https Base URL 与模型 | `segments[]`（start/end 秒）或 `text` |

- **凭据安全**：凭据通过 DSH `credentials` seam 读写，scope 为 `dsh-av-understand/<provider>`，**不在 cordis 配置/schema 中**。`GET /cloud`、`PUT /cloud/credentials`、`POST /cloud/test` 的响应只返回字段名、`configured` 布尔与缺失字段标签，**不回传明文**；凭据值不写日志（更新/清除只记 provider 与字段名；云请求错误信息脱敏为 `***`）。`GET /config` 只含云端非敏感设置。12 个云字段均为 live 配置，保存无需重启插件。
- **界面入口与交互**：侧栏「模型管理」→「云端引擎」页签。每家卡片展示已配置/未配置与当前云端引擎高亮；面板内可保存凭据与 Base URL/模型等、清除凭据（二次确认）、测试连接、启用并设为当前云端引擎、切回本地。页顶显示当前实际使用本地还是云端引擎；凭据输入框不回显已保存值（留空表示不修改）。
- **云端失败不影响粗看**：纯音频任务失败会得到明确可读错误；视频 `audio:true` 的粗看产物保留，只把 `timeline.transcript` 写为 `{status:'failed', engine, error}`，任务仍 `coarse_ready`。可切回本地后重试。
- **transcript 记录**：云端转写 `engine` 为 provider id（`openai` / `dashscope` / `tencent` / `xfyun` / `volcengine`），`model` 为实际模型或引擎类型（如 `gpt-4o-transcribe`、`paraformer-v2`、`16k_zh`、`lfasr-llm`、`bigmodel`）；句子仍是 `index/start/end/text`，时间戳按任务内分块偏移归一化。`dataRoot` 仍记录本地模型数据根；云端模式仍用本地 Silero VAD 分块，但不需本地 ASR 模型。
- **云端配置字段（12 项）**：`cloudAsrEnabled`（默认 false）、`cloudEngine`（默认空）、`cloudOpenaiBaseUrl` / `cloudOpenaiModel`（`https://api.openai.com/v1` / `gpt-4o-transcribe`）、`cloudDashscopeBaseUrl` / `cloudDashscopeModel`（`https://dashscope.aliyuncs.com` / `paraformer-v2`）、`cloudVolcengineBaseUrl`（`https://openspeech.bytedance.com`）、`cloudTencentBaseUrl` / `cloudTencentEngineType`（`https://asr.tencentcloudapi.com` / `16k_zh`）、`cloudXfyunBaseUrl` / `cloudXfyunLanguage`（`https://office-api-ist-dx.iflyaisol.com` / `autodialect`）、`cloudPollSeconds`（默认 5，1–30）。Base URL 必须 https。
- **测试连接**：OpenAI 调 `GET <Base>/models`，DashScope 调 `GET /api/v1/uploads?action=getPolicy&model=...`（均为鉴权但不消耗转写额度的轻量请求）；腾讯云/讯飞/火山引擎没有无副作用的探测接口，只校验凭据完整性并明确说明“实际提交转写时验证”。连接测试失败以可读消息返回（HTTP 200 + `ok:false`）并脱敏。
- **代码来源**：`src/cloudAsr.js` 的 provider/签名/上传思路改写自原 `dsh-voice-to-text` 0.2.2（MIT，iTraceur）的 `host/providers/cloud.js` 与 `host/uploaders.js`；去掉说话人分离、用户自有对象存储（S3 等）与上传队列，按 avu 无对象存储的环境改用上述直传方式；`src/stt/shared/*` 仍为原有 MIT 内嵌核心。真实云连通性与弱网验证按用户口径暂缓（不阻塞本版），由 mock/单测覆盖请求格式与安全边界。
- 开发记录与验收证据在工作区维护，不随发布包分发；本版变更摘要见 CHANGELOG.md。

## 视觉模型（S4.4 / 0.12.0）

视觉切点模型不再随插件或 npm 包分发，改为在侧栏「模型管理」按需下载：

| id | 名称 | 用途 | 大小 | sha256 |
|---|---|---|---:|---|
| `lnn` | LNN 场景/切点模型 | 默认取帧算法 lnn 的切点模型（LNN/CfC cut 头） | 210,134 B | `0a87e1d60c5a35217d86d27e835a743463600afd0a4508d19d61bddc9eac5928` |
| `trnn` | TRNN 文字重识别模型 | 显式 `sceneDetector:'trnn'` 时使用 | 447,731 B | `4fbdd908dc109eaf9d881088f038c610e4a7894e34eec8c37b37d93ed084866b` |

- **固定下载 URL**（上游 `SAOS-3624/dsh-video-storyboard`，固定 commit `3d9e74df8d9d567b4dcfd2833238d6f8402ea05d`）：`https://raw.githubusercontent.com/SAOS-3624/dsh-video-storyboard/3d9e74df8d9d567b4dcfd2833238d6f8402ea05d/src/storyboard/lnn-model.json` 与同目录 `trnn-model.json`。
- **落盘路径**：`<audioDataRoot>/models/visual/lnn-model.json`、`trnn-model.json`；`audioDataRoot` 留空时即 `<插件目录>/models/visual/`，自定义时跟随。**注意 `audioDataRoot` 是数据根，模型实际在其下 `models/`（音频模型）与 `models/visual/`（视觉权重）**；侧栏字段下方会淡灰常驻显示当前实际模型目录。
- **修改 `audioDataRoot` 时自动迁移（0.13.1）**：把旧位置 `<旧数据根>/models/*` 的内容（silero-vad、sensevoice/paraformer 等音频模型目录与 `visual/`）移动到 `<新数据根>/models/`；旧 `.gitkeep` 留在原处；同名冲突不覆盖；有任务运行/排队、转写进行中或模型下载中时拒绝修改；失败回滚。无模型的空目录只创建新 `models/`。下载使用 `.part` 临时文件，先校验大小与 sha256，再原子改名；失败/中断不覆盖已有模型。
- **模型管理状态**：未安装 / 下载中（进度）/ 已安装 / 下载失败（错误原因、可重试）；文件大小或 sha256 不符显示「文件损坏 / 哈希不符」。可清理本机权重（二次确认）。有视频任务运行/排队或该模型正在下载时禁止清理；清理 LNN 后粗看回退 HSV 并提示，直到重新下载。
- **缺 LNN 时**：粗看仍能完成，自动回退 HSV，并给出明确提示（`run.log`、粗看返回文本与 `timeline.sceneDetector.note`，`applied='hsv'`、`requested='lnn'`），提示到模型管理下载「LNN 场景/切点模型」。不会静默假装用了 lnn。
- **缺 TRNN 且显式选 `sceneDetector:'trnn'` 时**：给出可操作错误（到模型管理下载 TRNN，或改用 `hsv` / 默认 `lnn`），不会静默回退。
- **下载后**：粗看恢复原 lnn 行为，返回 `timeline.sceneDetector={algorithm:'lnn', requested:'lnn', applied:'liquid'}`（无 note）；`av_inspect` 不跑切点模型。说明：`av_analyze` / `av_inspect` 工具参数目前没有 `sceneDetector` 选项，默认始终是 lnn，trnn 通过内部 `runStoryboard` / 上层调用可选。
- **离线/网络**：下载需要访问 `raw.githubusercontent.com`；无镜像或离线包。插件下载前会把系统 CA 合并进 Node 的默认信任列表（`tls.getCACertificates('system')`，Node 支持时），以避免 `unable to verify the first certificate`。
- 实机验收（2026-12-27）：2 个本地视频在无 LNN（回退 HSV）与下载 LNN 后（lnn）两态均跑通；LNN 下载/清理/重新下载，TRNN 下载/清理，插件重载 + 刷新后状态与磁盘一致。开发记录与验收证据在工作区维护，不随发布包分发。

## 测试

- `npm.cmd run check`：退出 0（语法检查，含 `src/visualModels.js`、`src/artifactMigration.js`、`src/cloudAsr.js`、`src/artifactCleanup.js`）。
- `npm.cmd test`：**225 / 225 pass**（0.18.2；`test/logs.test.mjs` 12 项，含实际执行客户端组件渲染的 smoke 与有状态交互 smoke（start→日志刷新→active→2s 轮询→终态停止/失败不刷新）；现含 0.17.0 的 `test/cover.test.mjs` 3 项与 `test/scenePolicy.test.mjs` 3 项——0.18.0 起才加入 package test 清单；0.16.1 为 201、0.16.0 为 197、0.15.1 为 188）。0.16.0 覆盖动态等待表/回退、旧 waitMs=15000 不截断、av_status 覆盖与取消、本地/云端 audio 默认、清洁 transcript/平台字段、并发附图、`/parse` 回归；0.15.1 的 `test/engine.test.mjs`（3 项）与 `test/runtimeSafety.test.mjs`（9 项）覆盖：假 worker 不回复时超时 settle/回收与重建、`/vad` 与 `/asr` 取消回收、ffmpeg probe/decode 超时/取消并杀子进程、browser spawn ENOENT 不产生未捕获异常与超时 kill、JobManager persist 失败回滚且不阻断清理、超时任务释放串行队列、清理配置变更后 trailing rerun、分析链 signal 传递。新增 `test/artifactCleanup.test.mjs`（13 项）覆盖：默认开启/保留 3 天/1–365 自定义、live 配置、根/主目录/空目录拒绝、timeline/job 取较新时间与 mtime 回退、严格边界、7 天与 3 天、近期精看重置、活动/ASR/下载整轮跳过、删除失败继续、符号链接/junction 不跟随、定时器启动/每小时/unref/停止、配置保存触发回调、索引接线。新增 `test/cloudAsr.test.mjs` 与 `test/cloudRoutes.test.mjs` 覆盖：5 家 provider 的请求格式/签名/响应解析（全部 mock，无真实网络）、分块时间偏移、缺凭据不发请求、凭据只存 DSH credentials 且 GET/PUT/测试响应与日志不含明文、显式启用才走云端、连接测试策略、未启用/切回本地不生效。`test/present.test.mjs` 断言模型侧文本只含图片数量（0.16.1 起为本次实际附图数）/必要警告/清洁台词文件指针/`timeline.json` 提示，不含镜头、预算、帧号、热评等明细，且 `inspectText` 不再输出帧表；`test/settings.test.mjs`、`test/migration.test.mjs` 覆盖：修改 `outputRoot` 时迁移旧任务、修改 `audioDataRoot` 时迁移音频+视觉模型（保留 `.gitkeep`、冲突不覆盖、回滚、busy ASR 拒绝）、`GET /config.paths` 返回实际目录、路径重写、运行中任务阻止修改、保存请求不因插件重载而挂起；`test/config.test.mjs` 断言 `pathHintFor`/淡灰路径提示/`modelMigration` 前端接线；`test/audio.test.mjs` 覆盖句子归一化与纯音频文本；`test/layout.test.mjs` 断言只引用 `timeline.json` 与句级台词；`test/config.test.mjs` 断言 54 个字段、cleanup/cloud 组与默认值、模型页本地/云端页签与 CSS。

## 许可、第三方与隐私

- **自有代码许可**：MIT License，版权行 `Copyright (c) 2026 F1sh`；全文见根目录 [LICENSE](LICENSE)。
- **第三方代码/组件**：完整清单与许可说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；来源/致谢速览见 [CREDITS.md](CREDITS.md)。内嵌的 `src/storyboard`（Apache-2.0）、`src/stt`/`src/cloudAsr.js` 所基于的 `dsh-voice-to-text`（MIT）、`sherpa-onnx`（Apache-2.0）及模型来源均已列明；第三方不适用 avu 的 MIT 许可。
- **模型权重**：不随 npm 包/部署目录分发；Silero VAD、SenseVoice、Paraformer/标点、LNN/TRNN 均由模型管理按需从固定上游下载并校验大小/sha256。模型的许可以各自模型卡/上游仓库为准（详见 THIRD_PARTY_NOTICES 第 3 节）。
- **隐私与数据出口**：完整审计见 [T4 隐私与数据出口审计](docs/T4-隐私与数据出口审计-20261227.md)。要点：无遥测；默认本地；云端 ASR 仅在显式启用后发送该次任务的 16 kHz WAV 分块给所选服务商；凭据仅存 DSH credentials，GET/日志/产物无明文；本地路径/转写/画面不上传。
- **变更记录**：见 [CHANGELOG.md](CHANGELOG.md)（含 0.18.2/P4 R1 修复、0.18.1/P4 UI 修复、0.18.0/P4、0.17.0/P2、0.16.1/0.16.0 P1、0.15.1 阻断修复、0.15.0/T3、0.14.0/T2 等摘要与已知问题）。
- **0.18.2 验收状态**：测试鱼 2026-12-29 最终总验收通过（check 0 / test 225/225 / pack 107 文件、614,922 B / SHA-256 `9a5470d7…382580`，文档状态同步前口径）。R1 真机通过：空闲首页提交后日志栏自动出现 active 行、约 2 秒轮询、终态自动停止，失败/校验不误触发，卸载后计数停止；0.18.1 UI 阻断修复与真实 UI（空态/错误注入/重试/分页/手刷轮询/清空二次确认且不删任务产物、图片、音频、timeline/active 保留/详情与脱敏 run.log 尾部）通过；隔离后端（T3 清理后历史保留且 artifactState=cleaned、200 行/64KB 脱敏 run.log 尾部、junction 逃逸拒绝、重载 interrupted、磁盘写失败可重试）通过；0.18.2 相比 0.18.1 后端源码未变，仅 client.js R1 与文档/测试。**仍未实机/暂缓**：完整 DSH 模型回合中的封面入格/重复查询体验；平台非空 `summary` 仍无真实样本（`chapters` 已实测）；29min 动效原始素材/任务当前工作区不存在，仅历史 213/4 基准 + 函数回归；`lnnPolicy=force` 仅作为显式 opt-in 且在 495s 替代样例实跑（接管 89 刀），未在 29min 素材上实跑；真实云端上传/弱网按原口径暂缓；自然 600s 到点未实测（缩短计时证据保留）；真实 interrupted/cleaned UI 展示、in-flight 真实 UI 网络仪器化、真实磁盘满/权限失败与长稳未做；真实大 run.log/junction 仅隔离探针。**已知问题**：清空日志按钮目前只清空独立台账/历史摘要（跨 T3 保留），不删除任务产物、图片、音频、timeline 或 `run.log` 文件；如需清理实际 `run.log` 文件需另行确认。T2-D1（0.14.0 云端转写失败时 `timeline.transcript.engine` 与警告可能误标本地 `sensevoice`；按用户 2026-12-27 21:43 口径暂缓修复）；真实云连通性/账号返回结构/弱网/超时/重试未实测；真实下载失败/重试/损坏权重、真实并发 409、链接任务联调按用户 2026-12-27 20:42 口径暂缓；T3 的真实等待 1 小时/跨 3 天、真实并发清理与 Windows 删除失败未实机制造（由注入时钟/依赖的测试覆盖）。
- **发布包**：`npm pack` 只包含 `package.json` 的 `files` 清单（代码、`docs/`、LICENSE/第三方声明/CHANGELOG/README 等）；不含 `node_modules`、`models/`、`results/`、`test/`、`scripts/`、测试资料/产物、profile/凭据或 `.env`。
