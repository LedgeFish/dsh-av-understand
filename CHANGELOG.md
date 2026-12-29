# Changelog

`dsh-av-understand`（avu）的主要变更记录。版本以 `package.json` 为准。

## [0.18.2] — 2026-12-29

### Fixed (P4 R1 首页提交后日志栏自动 active/轮询)

- **R1**：0.18.1 中首页空闲时点击“开始解析”成功提交 `/parse` 后，日志栏仍显示进行中 0、不出现新 active 行且不启动 2 秒轮询，需手动刷新。现 `AudioParseView` 增加 `logRefresh` 计数，仅在 `/parse` 提交成功返回后 `setLogRefresh(n+1)`；`LogsPanel(props)` 接收 `refreshKey` 并加入加载 effect 依赖，触发 `load(true)` 重新拉取 `/logs`、新 active 行出现，已有 `activeCount>0` 时每 2 秒轮询的 effect 自然建立；失败/取消提交不递增、不刷新。清空 watermark、筛选状态与列表保留逻辑不变。
- **有状态交互 smoke**：`test/logs.test.mjs` 新增第 12 项，轻量有状态 hook 运行时实际执行 `AvuPage → AudioParseView → LogsPanel`：初始空态 active 0 且无 2s 定时器；输入文件并点击“开始解析”（stub fetch/promise）后日志自动刷新、出现 active 行且仅建立 1 个 2s interval；终态响应刷新后该 interval 被清理；失败提交不触发日志刷新、不出现 active、不建 2s interval。保留第 11 项无状态组件渲染 smoke 与源码接线断言。注意定时器/fetch 为测试替身，effects 实际执行；真实 UI/CUA 仍待测试鱼最终验收。
- 测试：`npm.cmd run check` 退出 0；`npm.cmd test` **225 / 225 pass**（0.18.1 为 224）。版本 **0.18.2**，package/lock/版本断言同步；实际 pack 数字见工作区开发记录。

## [0.18.1] — 2026-12-29

### Fixed (P4 UI 渲染阻断)

- **LogsPanel 顶层 `item` 作用域错误**：0.18.0 中 `statusText` 定义在 `items.map(function(item){...})` 回调外却引用 `item`，导致 `AudioParseView → LogsPanel` 渲染立即抛 `ReferenceError: item is not defined`，整个“音画理解（avu）”主面板空白（测试鱼真实 UI/CUA 与 DevTools 堆栈复现，0.18.0 UI 验收阻断）。现改为 `function statusText(item)`，行内调用 `statusText(item)`。
- **新增实际组件渲染 smoke**：`test/logs.test.mjs` 第 11 项加载 client 模块并用轻量 hook 运行时实际执行 `AvuPage → AudioParseView → LogsPanel`；样例数据包含一条日志行使 `items.map` 回调也执行，断言不抛错并渲染出“本地音频解析/解析日志/样例标题/产物可查看/清空日志”。此前只有 `node --check` 与源码正则，未执行组件渲染，故未发现该问题。
- 测试：`npm.cmd run check` 退出 0；`npm.cmd test` **224 / 224 pass**（0.18.0 为 223）。版本 **0.18.1**，package/lock/版本断言同步。0.18.0 包及 UI/CUA 验收结论被本修复版取代；真实 UI/CUA 复验仍待测试鱼（需重载 AVU 插件并刷新 DSH 页面）。

## [0.18.0] — 2026-12-29

### Added (P4 首页解析日志栏)

- **独立台账**：新增 `src/taskHistory.js`，任务历史存 `$DSH_HOME/plugins-data/avu/task-history.json`（未设 `DSH_HOME` 时用户目录 `.dsh/plugins-data/avu/task-history.json`），位于 outputRoot 之外，**不随 T3 产物清理删除**。JobManager 是唯一生产者，store 是唯一串行 writer；默认保留约 1000 条终态（active 永不裁剪）。只存白名单精简字段（jobId/createdAt/updatedAt/输入类型/平台/sourceLabel/状态/阶段/失败码/截断 reason/mediaKind/durationSec/sheetCount/hasTranscript/artifactDir/endedAt），不存 inputRaw、原始分享文案、凭据或 transcript 全文。
- **可靠写入/恢复**：同目录临时文件 + 原子 rename；写失败不阻断解析，保留 dirty 供下次更新/启动重试；损坏/截断的 JSON 保留为 `task-history.corrupt-*`、`historyDegraded:true`，从当前 outputRoot 只读幂等回填后重建。启动顺序为 manager.init → 台账 load → 当前 outputRoot 回填 → 协调 queued/running（磁盘可确认终态则补终态，否则 `interrupted` +“插件已重载/崩溃，任务已中断”）→ 注册路由/启动 T3；回填不改旧任务文件。
- **新 API**：`GET /dsh-av-understand/logs?limit&cursor&status=all|active|failed|done|interrupted`（默认 limit 20、上限 100；按 `(updatedAt desc, jobId desc)` 与 base64url 不透明游标稳定分页；非法游标/limit/status 400 `invalid_cursor`/`invalid_limit`/`invalid_status`；合并内存任务+台账、active 实时覆盖；列表不含 artifactDir/输入路径/transcript/原始分享文案，含 artifactAvailable/logAvailable/artifactState/statusLabel）；`GET /dsh-av-understand/logs/:jobId`（精确归属；artifactDir 仅当前/记录 outputRoot 的直接子目录、拒绝符号链接/junction、job.json id 必须一致，越界/不匹配 `artifactState:"unavailable"` 不读目录；目录已清理→`artifactState:"cleaned"`、`recentLog:null`；run.log 只读尾部 ≤64KB/≤200 行并标注 truncated，URL userinfo/query/fragment、Authorization/Cookie/Bearer/api key/token/secret 统一脱敏）；`DELETE /dsh-av-understand/logs`（必须 `{confirm:true}`，否则 400 `confirmation_required`；只清台账/历史记录，保留进行中任务，不删除任务产物、图片、音频或 timeline；watermark 防止旧内存终态回显）。
- **首页 UI**：`AudioParseView` 内嵌 `LogsPanel`（TABS 仍五项、DEFAULT_TAB 仍 audio-parse）；标题统计（进行中/累计）、刷新、状态筛选、行摘要/状态徽标、点击展开详情（artifactDir/失败原因/脱敏 run.log 尾部）、稳定“加载更多”、空态/筛选空态/错误重试/台账损坏降级。有 active 时每 2 秒轮询，in-flight 防重入、未挂起重置、切走/卸载清定时器，刷新保留旧列表不闪烁；清空按钮内联二次确认，明确“不会删除任务产物、图片、音频或 timeline”，清空后刷新为空态（active 保留）。
- 兼容：现有 `/parse`、`/parse/:jobId` 与模型工具契约不变；日志页只读，不新增任务控制面。

### Tests / Packaging

- `npm.cmd run check` 退出 0；`npm.cmd test` **223 / 223 pass**（0.17.0 为 207）。新增 `test/logs.test.mjs` 10 项；同时把 0.17.0 已新增但未登记的 `test/cover.test.mjs` 3 项、`test/scenePolicy.test.mjs` 3 项补进 package test 清单，`check` 补 `src/taskHistory.js`。覆盖并发 50 次终态、原子写失败/重试、损坏 `.corrupt-*` 幂等回填、重载终态或 interrupted、T3 清理后 cleaned、稳定分页/过滤/非法参数、active 覆盖、脱敏与 64KB/200 行尾部、jobId/越界/符号链接安全、清空不删产物、JobManager 台账接线与 UI 源码接线。版本 **0.18.0**，package/lock 与版本断言同步；实际 pack 数字见工作区开发记录。
- **未实机**：真实 UI/CUA 空错态、分页、清空、重载中断、T3 清理后展示待测试鱼独立验收；真实云/弱网、P3 字幕长图仍按既定口径暂缓。

## [0.17.0] — 2026-12-29

### Changed (P2 封面并入 sheet-1)

- **平台封面不再单独返回**：先归一化判定、再采样。成功归一化的封面占 **sheet-1 cell 1 / frameNo 0**（烧编号 0），`coarse.images[]` 只含 sheet，模型收到的图片数比旧版少 1（旧 1 封面 + 3 sheet → 3 sheet）。`source/cover.<ext>` 原样保留；`video/cover.png` 仅作入格中间规范化图。旧 timeline 的独立 cover/first 只读兼容，不迁移/不改写。
- **采样/渲染公式**：`capacity=maxSheets×15−c`、`sheetCount=ceil((N+c)/15)`、`minSheetsNeeded=ceil((minFrames+c)/15)`、冲突 `capacity<minFrames`。有封面第 n 个视频帧落位 `sheet=floor(n/15)+1`、`cell=(n%15)+1`；N=14/15/29/30 的 sheet 数（有/无封面）=1/1、2/1、2/2、3/2。容量冲突（30s–3min、minFrames=15、maxSheets=1 + 封面 → 14<15）在采样前明确报错并提示至少 2 张。无封面/本地视频 c=0，沿用旧采样与渲染语义；封面归一化失败 c=0，不放空槽、不预留格、拼图照常交付。
- **新字段**：`coarse.cover={embedded:true,sheet:1,cell:1,frameNo:0,file,normalizedFile,width,height}`（失败/无封面 `{embedded:false,state:"failed"|"unavailable"|"not_applicable"}`）；`coarse.sampling` 增 `cellCapacity/coverReserved/minSheetsNeeded`；`coarse.sheets[0].cells` 含 `{cell:1,frameNo:0,source:"cover"}` 且 `filled` 含封面；`fixedFrames=[]`；`shots[]/frames[]/coarse.cellCount` 仍只统计 N 个视频采样。`coarse.fixed.cover` 保留原状态。
- **真实集成（2026-12-29）**：495.676s 134408 源 + 现有平台封面 → 3 张 sheet、filled=[15,15,11]、40 个视频帧、images=3（无独立封面）、frame0=sheet1 cell2/frameNo1；短本地 27.733s 封面缺失 → cover failed、c=0、1 张/14 格仍交付。

### Added / Changed (P2 第 7 项场景检测)

- **默认不变**：`LIQUID_MIN_RATIO=0.4` 与 `liquidDecision` 默认 `lnnPolicy="ratio"` 保留，不强制 LNN、不降阈值。新增显式 `lnnPolicy`：`off`（禁用 LNN 接管，只用 HSV 且不跑模型）、`force`（显式跳过 0.4 兜底，模型出点即接管并警告可能漏切）；未知值回退 ratio。新增 live 配置与设置页 select，schema 字段 55（三项设置 43）。
- **诊断**：`shadow-cuts.jsonl` 与 `timeline.sceneDetector.diagnostics` 增 `cutsHsvClustered/cutsLiquidClustered`（按源帧取整、相邻间隔 ≤0.5s 合并）、`lnnRecallNonBurst`（非密集 HSV 簇 = 簇内 <4 刀；±2 帧命中率，仅诊断）、`lnnRecallMatched/Total/BurstClusters`、`clusterGapSec/burstMinCuts`、`scanCacheHit`；保留 `cutsHsv/cutsLiquid/framesFrom`。
- **实测**：134408 新缓存 tap → LNN 89 / HSV 262（聚类 108/80，召回 0.619=60/97，framesFrom=tap，scanCacheHit=false），默认回退 HSV；缓存命中 decode → 93/262（聚类 108/84，召回 0.649=63/97，framesFrom=decode，scanCacheHit=true），仍回退。1315s 同源 → 335/365（聚类 355/334，召回 0.927=329/355，tap，scanCacheHit=false），默认接管。显式 off 实跑 262 刀无模型日志；显式 force 实跑接管 89 刀并写警告。29min 动效 213/4 在当前工作区无原始素材/任务，仅历史基准 + 函数回归（仍拒绝接管），默认门禁未放宽。

### Fixed (P1.1 低风险文案)

- 长视频跳过音频的 `timeline.transcript.error` 去掉重复句号；模型文本对 `video_long_video_timeout` 用停止语义警告（不再建议检查引擎/audio:false）；普通转写失败去重句号。
- 看门狗仅在已测得 >1200s 时声称“视频时长大于20min”；probe 前/已测得短时长使用中性措辞，`longVideoStop.knownLong` 透传，失败前缀区分“警告（长视频）/（停止时限）”。45s/3s 到点证据已按新源码重跑。

### Tests / Packaging

- `npm.cmd run check` 退出 0；`npm.cmd test` **207 / 207 pass**（0.16.1 为 201）。新增 `test/cover.test.mjs`、`test/scenePolicy.test.mjs`，扩充 sampling/coarseRender/present/p1Runtime/visualModels 断言。版本 **0.17.0**，package/lock 同步；实际 pack 数字见工作区开发记录（不随包分发）。
- **未实机**：平台非空 `summary` 仍无真实样本；29min 原始素材未到（仅历史/函数回归）；`lnnPolicy=force` 只在 495s 替代样例实跑，未在 29min 上实跑；完整 DSH 模型回合中的封面入格/重复查询体验待测试鱼；真实云/弱网按既定口径暂缓。

## [0.16.1] — 2026-12-28

### Fixed (L1/L2)

- **L1 附图计数**：粗看文本按本次实际附图数输出。首次才写“返回 N 张图片”；重复查询、并发非 owner、宿主无 attachments 时写“本次未附图（完整图片清单/图号映射见 timeline.json）”并保留投递说明，不再错误宣称返回了图片。
- **L2 文案**：设置页、`outputRoot` 配置说明、`docs/DETAIL.md` 中“transcript.json = text 全文 + 句级时间戳”等旧描述更新为“句级 index/text + 可选平台 chapters/summary；完整时间轴在 timeline.transcript”；旧 `audio.test.mjs` 测试名同步；设置项计数为 42/54。

### Added / Changed (>20min stop)

- **长视频停止**：probe 确认视频 >20min 后，从任务开始执行起 600 秒硬停止（URL 任务的 resolve/download 也计入）；≤20min 视频 probe 后清除临时计时器。`waitMode=auto` 对 >20min 的等待预算为 660 秒（600 秒停止 + 60 秒收尾），取代 0.16.0 中“10min 以上无样本回退 600s、总 auto 等待 ≤600s”的旧口径。
- **停止语义**：截止在拼图渲染期间/之后：保留已生成的拼图，交付 `coarse_ready`；跳过或在 audio 阶段中止转写（`timeline.transcript` 记失败，不写清洁 transcript）。`timeline.longVideo` 记 `over20min/stopLimitSec:600/warning/stoppedAtTimeout/stoppedStage`，模型文本带“警告（长视频）：视频时长大于20min，解析可能不完全。”；截止在成图前：无图可交付，job 以 `video_long_video_timeout` 失败并携带同一警告与建议，不伪造时间轴。
- **取消贯通**：`src/jobs.js` 的新看门狗通过 per-job AbortController 中止；`src/resolve.js`（下载/分段/合并）与 `src/analyze.js`（probe/切点/活动扫描/转写）检查信号；vendored `src/storyboard/pipeline.js` 仅新增可选的 `signal` 转发给扫描与视觉阶段（不传时行为不变），同步更新其 manifest 与 `THIRD_PARTY_NOTICES.md`。
- **动态等待基准更新**：10–20min 抖音 829.488s/4K 样本解析 370.8s，2×=741.6s→预算 780s；>20min 抖音 1314.971s/1080p 样本仅画面 145.5s、带音频 209.7s（均 <600s，2×max=419.4s，等待预算 660s 由停止策略决定）。总基准 21 个已成功视频/链接任务。
- **实测样本**：10–20min 样本 4 张拼图/50 格、198 句；>20min 带音频样本 4 张/60 格、331 句，平台非空 `chapters:["第三集"]` 进入清洁 `audio/transcript.json`，空 `summary` 省略。>20min 样本未真正等到 600s，因此到点行为另用真实流水线 + 45s/3s 缩短计时验证：45s 在渲染期间到期 → 保留 4 张拼图、跳过音频、`coarse_ready`；3s 在成图前到期 → `video_long_video_timeout` 失败且无 timeline。

### Tests / Packaging

- `npm.cmd run check` 退出 0；`npm.cmd test` **201 / 201 pass**（0.16.0 为 197）。新增/更新 L1 实际附图数、重复 `renderCoarse`、长视频看门狗、≤20min 清除计时器、成功文本长视频警告等断言。版本 **0.16.1**，`package.json`/`package-lock.json` 同步；实际 pack 结果见工作区开发记录（不随包分发）。
- **未实机**：平台非空 `summary` 仍无真实样本；完整 DSH 模型回合中的 L1 重复查询体验待测试鱼真机验收；真实云端/弱网按原口径暂缓。

## [0.16.0] — 2026-12-28

### Added / Changed (P1: auto-wait, clean transcript, audio default)

- **动态自动等待**：`av_analyze` 默认 `waitMode=auto`，按视频时长动态等待（约 2× 实测解析时间；基准来自 18 个现有成功任务：≤30s 11 个 1.1–3.2s→60s；30s–3min 5 个 4.2–16.5s→60s；3–10min 2 个 48.6–57.1s→120s；10min 以上无样本→600s 保守回退；时长未知→300s）。总 auto 等待 ≤600s；超预算返回带 jobId 的 pending，任务继续，不取消。`av_status` 支持动态长等待与可选 `waitMs`（0–840000，0=立即）。等待 helper 响应 `exec.signal`，预算每 tick 重算；`av_analyze`/`av_status` 的 `timeoutMs` 提高到 960000（16 分钟），fixed/显式等待上限 840000 留 120 秒收尾余量。
- **旧 waitMs 兼容**：新增 `waitMode`（auto 默认 / fixed）。旧 profile 单独写的 `waitMs=15000` 在 auto 下不再截断动态等待；只在 `waitMode=fixed` 时作为固定上限生效。插件日志与设置页 `GET /config` 的 `warnings` 明确提示旧 `waitMs`，不静默忽略；已告知部署会话可删除 profile 的 `waitMs: 15000` 行（或显式改 waitMode=fixed，不推荐）。
- **清洁 transcript**：`audio/transcript.json` 新任务只写 `{sentences:[{index,text}], chapters?, summary?}`；句级仅 index/text；chapters/summary 仅来自平台非空字段（不伪造、不模型总结；本地/B站/空值省略）。完整 `status/engine/model/language/durationSec/text/sentences[{index,start,end,text}]/timings/requestedBy/失败信息` 保留在 `timeline.transcript`；转写失败不写清洁文件。首页 `/parse` 继续读 timeline；旧产物不迁移/不改写/不双写旧 schema。`av_analyze`/`av_status`/纯音频成功文本不再注入带时间戳台词，只给清洁文件指针。
- **audio 默认**：`av_analyze` 工具层 `resolveAnalyzeAudio`：本地视频/链接未传 audio 默认 `true`，显式 `false` 跳过；**云端 ASR 已启用时，视频/链接未显式 `audio:true` 不转写/不上传**（显式 true 才上传）；纯音频始终转写并使用当前引擎。JobManager 与首页 `/parse` 默认语义不变。工具说明/README/DETAIL 写清。
- **并发附图**：新增 `src/coarseImages.js` 按 job 的 in-flight claim；并发 av_analyze/av_status 终态只一个 owner 保存并回传图片，其他返回空图片与“已在此前结果回传过”；owner 失败不标 delivered、waiter 可重试；不返回半套图。
- **配置/UI**：新增 `waitMode`，schema 字段 53→54；`waitMs` 范围改为 1000–840000，说明仅 fixed 生效；设置页显示 wait 兼容 warnings；新增文件加入 `npm run check`。

### Tests / Packaging

- `npm.cmd run check` 退出 0；`npm.cmd test` **197/197**（188→197：新增 `test/p1Runtime.test.mjs` 6 项并更新旧断言；覆盖动态表/回退、waitMs=15000 不截断、waitSettled/取消/预算变化、并发附图、owner 失败重试、音频默认/云默认不传、清洁文件/平台字段、`/parse` 回归）。
- 真实本地端到端（隔离 tmp，现有 27.733s 本地视频）：粗看+转写成功；`audio/transcript.json` 只有 `sentences`、句键 `index/text`、无 engine/start；`timeline.transcript` 完整保留。
- **P1-0（DSH 0.4.0-rc.1 实际安装版 policy 包隔离验证）**：`timeoutMs=960000` 短任务正常不被替换；150ms 协作探针按预期 abort/`TOOL_TIMEOUT`；`timeoutMs=960000` 长探针（后台真实等待）：约 960.008s 收到 `exec.signal` abort，工具收尾 50ms 后于 960.064s 返回 `TOOL_TIMEOUT`（`Error: tool call timed out after 960000ms`，`isError:true`，`code:'TOOL_TIMEOUT'`）。
- 版本 **0.16.0**，`package.json`/`package-lock.json` 同步；实际 pack 的文件数/大小/SHA-256 见工作区开发记录（不随包分发），避免把会随打包变化的数字写回包内。
- **已暂缓/未实机**：非空抖音 chapters/summary 只有 mock/单测（现有两个样片为空）；10–20min/>20min 动态等待无样本（600s 回退）；真实云/弱网继续按既定口径暂缓；T2-D1、L3、L5 等 P5 技术债未处理。

## [0.15.1] — 2026-12-27

### Fixed (pre-handoff blockers)

- **H-1 本地 ASR/ffmpeg 卡死**：`EngineClient` 现在执行请求超时（默认 30 分钟，可按请求覆盖）与调用方 signal；超时/取消会真正 reject，并终止卡死的 worker，`/vad`、`/asr` 与 `/diarize` 一样回收后按需重建；`probeMedia`/`decodeToWav` 增加阶段超时与 abort（probe 60 秒、decode 30 分钟），超时/取消杀子进程并清理半成品；`runCoarse`/`runAudioOnly` 将 JobManager 提供的 signal 贯通到视频 `audio:true`、纯音频与中转写调用。超时任务按既有语义进入 failed 或 `coarse_ready`+`transcript.status=failed`，队列释放。
- **H-2 browser 启动失败**：`launchOwnBrowser` 注册子进程异步 `error` 监听并收束为 `browser_unavailable`，不再产生未捕获异常；启动超时 kill 已派生的子进程。
- **M-1 Job 僵尸**：`JobManager.submit` 首次 `persist` 失败时删除 Map 记录、回收控制器并删除新建任务目录后重抛，不再留下 queued 僵尸阻止清理/迁移。
- **L-1 清理配置竞态**：in-flight 清理期间保存清理配置会排队一次 trailing rerun（新保留天数/开关生效），普通操作不重复扫描。
- **资源回收**：完成/失败的 Job 保留最近 500 个（可配置上限），超出的最旧 job 从 Map 裁剪；模型 install 状态保留最近 100 个，旧状态回收。

### Tests / Packaging

- `npm.cmd run check` 退出 0；`npm.cmd test` **188/188**（新增 `test/engine.test.mjs` 3 项、`test/runtimeSafety.test.mjs` 9 项；既有 manifest 测试增加当前哈希校验）。
- 版本升至 **0.15.1**，取代 0.15.0 的 T4 封版号；`package.json`/`package-lock.json` 同步；`docs/S4.1-vendored-stt-manifest.json` 记录 engine/process/ffmpeg 的当前哈希与上游基线。
- **已知问题不变**：T2-D1 按用户 2026-12-27 21:43 口径暂缓；真实云/弱网、真实并发、真实下载失败等仍按既定口径未实机。
- 文档补充（2026-12-28）：按用户要求随部署附 `待测试项.md`（未实机/技术债清单，已加入 files）；最终 pack 104 文件 / 562,603 B；代码/依赖/许可未变，188 项测试不变。

## [0.15.0] — 2026-12-27

### Added

- **T3 旧产物自动清理**：默认开启、默认保留 3 天，可在侧栏「高级设置 → 旧产物自动清理」改为 1–365 天（`artifactCleanupEnabled` / `artifactCleanupRetentionDays`，均为 live）。
- 插件初始化后立即扫描一次，此后每小时扫描一次；保存清理开关或保留天数后立即再扫描一次；插件卸载时清理定时器。
- 年龄取 `timeline.json` 的 `updatedAt`（否则 mtime）与 `job.json` 的 `updatedAt`（否则 mtime）中较新者；严格早于保留期才删除。

### Security / Scope

- 只清理当前 `outputRoot` 顶层直接含 `job.json`/`timeline.json` 的 avu 任务目录；`models`、`results`、源码目录、非任务目录、`.gitkeep`、用户文件不动；符号链接/junction 不跟随。
- 空目录、磁盘根、用户主目录及其上级会被拒绝；有任务运行/排队、ASR 忙或模型下载时整轮跳过；单个目录删除失败只记日志并继续；日志记录删除数、释放字节数、失败数与原因。

### Verification / Notes

- `npm.cmd run check` 退出 0；`npm.cmd test` **176/176**（新增 13 项 cleanup 测试）。
- 真机 0.15.0 高级设置显示清理分组（默认开、3 天）；真实本地转写回归 job `avu-20261227-214716-30d0abdb` 成功。
- 真实等待 3 天/1 小时、真实 Windows 删除失败、真实并发下载等未在实机制造，由固定时钟/注入依赖的单测覆盖。

## [0.14.0] — 2026-12-27

### Added

- **T2 模型管理改版**：侧栏「模型管理」改为「本地引擎 / 云端引擎」页签、引擎卡片与配置面板；本地仍为 SenseVoice 多语 / Paraformer 中文，不新增 Whisper；实际模型目录常驻显示，并提供「更改目录」跳转到高级设置。
- **五家云端 ASR**：阿里云百炼（DashScope）、腾讯云 ASR、讯飞语音、火山引擎、OpenAI 兼容接口；支持凭据、Base URL/模型/引擎类型/语言、测试连接、启用并设为当前云端引擎、切回本地。
- 云端配置 12 项（live）；凭据通过 DSH `credentials` seam 存储，scope `dsh-av-understand/<provider>`，不进配置/schema。
- 直接上传适配：OpenAI multipart；DashScope 临时 OSS + 异步任务；腾讯云 `SourceType=1` base64；讯飞 fileStream；火山极速版 base64（无需用户自有对象存储）。

### Security

- 默认本地；只有同时满足 `cloudAsrEnabled=true` 且选择有效云端引擎时才上传该次任务的 16k WAV 分块；仅选引擎/保存凭据不会上传；关闭后保留选择但不生效。
- `GET /cloud` 只返回 configured 布尔/缺失字段标签；PUT 不返回值；日志只记 provider/字段名，云错误脱敏；缺凭据在解码/上传前失败，不发半截请求。
- 视频 `audio:true` 的云端失败只写 `timeline.transcript.status=failed` 并保留粗看；纯音频失败给出可读错误。

### Known issues / Not verified

- **T2-D1（已知低危，按用户 2026-12-27 21:43 口径暂缓修复）**：启用云端转写且请求失败时，`timeline.transcript.engine` 与警告文本可能误标为本地引擎（如 `sensevoice`），实际应为尝试的 provider（如 `dashscope`）。本地成功路径、`run.log` 与粗看保留不受影响。
- 真实云连通性、真实账号鉴权/返回结构、额度/限流、弱网/超时/取消/重试未实测；由 mock/单测覆盖请求格式与安全边界。

## [0.13.1] — 2026-12-27

- 高级设置 `outputRoot`/`audioDataRoot` 字段下常驻显示实际目录（草稿变化实时更新）。
- 修改 `audioDataRoot` 保存时自动把旧位置 `models/*`（音频模型与 `visual/`）迁移到新位置；同名不覆盖，运行中/转写/下载中拒绝，失败回滚。
- 失败回滚与 `GET /config.paths`；测试 145/145。

## [0.13.0] — 2026-12-27

- 模型侧精简返回：`av_analyze`/`av_status`/`av_inspect` 只返回图片、句级音频台词、必要警告与 `timeline.json` 路径提示，不再返回完整 `timeline`/`deepView`。
- 修改 `outputRoot` 时自动迁移旧 avu 任务目录；修复保存基础设施项时 HTTP 等插件重载导致界面卡住的问题（先响应、再重载；前端轮询新值）。
- 测试 143/143。

## [0.12.1] — 2026-12-27

- 转写产物精简：新任务 `audio/transcript.json` 只保留 `text` 与句级 `index/start/end/text`；去掉 `words`/`wordCount` 与 `audio/transcript.txt`；旧产物不动。

## [0.12.0] — 2026-12-27

- S4.4 视觉模型外移：LNN/TRNN 权重不再随部署包/npm 包分发，模型管理按需下载（固定 URL + sha256 + 下载/重试/清理）；缺 LNN 回退 HSV 并提示，显式 trnn 缺权重给出可操作错误。
- S4.3 侧栏五分区与默认「音频解析」主页恢复接线；音频解析只处理本地音轨，不调用模型。

## [0.11.0] — 2026-12-27

- S4.3：侧栏拆为「音频解析（默认）/ 视频 / 音频 / 模型管理 / 高级设置」；`outputRoot` 默认 `<插件目录>/results`；产物布局为 `video/`、`audio/transcript.json`、根 `timeline.json`/`job.json`/`run.log`。

## [0.10.0] — 2026-12-27

- S4.2：侧栏可视化设置页与入口；设置/模型管理数据走 `/dsh-av-understand` 本地路由；弃用并移除插件页配置卡片；模型可下载/清理/设为当前引擎。

## [0.9.0] — 2026-12-27

- S4.1：本地音频基础能力内聚（Silero VAD → chunks → SenseVoice/Paraformer → 句级时间戳）；纯音频文件可直接 `av_analyze`，视频 `audio:true` 追加转写；不做说话人分离/情绪。

## [0.8.0] — 2026-12-27

- S3.5：内嵌 dsh-video-storyboard（0.9.0）视觉能力；移除对外部 storyboard 插件/版本门禁的运行时依赖；精确渲染层与粗看/精看计划。

## 更早版本

- **0.7.1 / 0.7.2**：粗看统一编号 `frameNo`、`coarse.images[]` 顺序表、平台封面非视频帧规则、DSH 兼容性修正。
- **0.4.0–0.7.0**：S1/S2/S3 阶段的能力内聚、抖音/B站链接取源、粗看/精看抽样策略与工具接口；0.4.0 起插件不再调用视觉模型。

## 已知边界（汇总）

- **T2-D1**：云端转写失败时 transcript 标签可能误标本地引擎；暂缓修复（见 0.14.0）。
- **云/网络**：真实云账号、弱网/超时/取消/重试、真实下载失败/损坏权重、真实并发 409、链接任务联调等按用户口径暂缓；mock/单测已覆盖核心路径，未写成已实测。
- **T3 实机项**：真实等待 1 小时/跨 3 天、真实并发清理、真实 Windows 删除失败、真实长保留天数未实机制造，由注入时钟/依赖的测试覆盖。
- **平台/内容边界**：链接支持抖音与 B 站视频类链接；图文、直播、广告、需验证码/滑块风控等会明确失败。插件不生成画面描述或回答，需调用模型支持图片输入。
