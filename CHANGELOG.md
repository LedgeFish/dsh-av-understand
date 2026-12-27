# Changelog

`dsh-av-understand`（avu）的主要变更记录。版本以 `package.json` 为准。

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
