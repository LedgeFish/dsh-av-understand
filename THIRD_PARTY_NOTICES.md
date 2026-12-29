# Third-Party Notices

dsh-av-understand (avu) — 0.17.0

本项目的**自有代码**以 MIT License 发布，版权行为 `Copyright (c) 2026 F1sh`（见根目录 `LICENSE`）。本文件列出的第三方组件不属于该 MIT 授权范围，继续适用各自的原许可；本项目不会把第三方代码改标为 MIT。

本文件是发布包内的合规清单；源码中的完整许可证/声明文件（如 `src/storyboard/LICENSE`、`src/storyboard/NOTICE`、`src/storyboard/CREDITS.md`、`docs/S4.1-vendored-stt-LICENSE.txt`）一并保留。

## 1. 内嵌（vendored）与改写代码

### 1.1 dsh-video-storyboard 0.9.0 — Apache License 2.0

- **位置**：`src/storyboard/`（44 个 JS 文件）与 `src/ocr_bridge.py`；另有 `src/storyboard/LICENSE`、`src/storyboard/NOTICE`、`src/storyboard/CREDITS.md`。
- **来源**：`dsh-video-storyboard` 0.9.0（本地安装的 profile 包），2026-12-27 内嵌；清单见 `docs/S3.5-vendored-storyboard-manifest.json`。上游仓库：<https://github.com/SAOS-3624/dsh-video-storyboard>。
- **版权/许可**：`Copyright 2026 SAOS-3624`，Apache License, Version 2.0。完整许可与声明保留在 `src/storyboard/LICENSE`、`src/storyboard/NOTICE`；上游致谢保留在 `src/storyboard/CREDITS.md`。
- **本地修改**：`src/storyboard/pipeline.js` 与 `src/storyboard/shadow.js` 为适配 avu 的下载视觉模型缓存/回退逻辑做了修改（文件内保留 S4.4 说明）；0.16.1 起 `pipeline.js` 额外把可选的 `AbortSignal` 转发给切点扫描与视觉阶段，用于 avu >20min 视频的 600s 停止时限；0.17.0 起 `pipeline.js`/`shadow.js` 增加显式 `lnnPolicy`（默认 ratio 与上游 0.4 门禁行为一致）及切点聚类/召回/帧源缓存诊断（默认行为不变）；`docs/S3.5-vendored-storyboard-manifest.json` 的 `files[]` 记录当前发布文件 bytes/SHA-256，`modifiedFiles[]` 另记上游基线与当前哈希。
- **说明**：avu 使用其中的 `scanShots`、`fitCanvas`、`frames`/`sheet` 拼图与 `runStoryboard`（调用时 `transcript:'off'`、`ocr:false`）等本地能力。上游的说话人分离/远端 ASR/字幕抓取/yt-dlp 等模块随 vendored 源码存在，但 avu 当前流程未调用这些网络或外部工具路径（详见隐私审计报告）。LNN/TRNN 权重不再随该内嵌代码分发（见第 3 节）。

### 1.2 dsh-voice-to-text 0.2.2 — MIT License

- **来源**：`dsh-voice-to-text` 0.2.2，作者 iTraceur，<https://github.com/iTraceur/dsh-voice-to-text>。
- **版权/许可**：`Copyright (c) 2026 iTraceur`，MIT License。许可原文保留在 `docs/S4.1-vendored-stt-LICENSE.txt`。
- **`src/stt/`**：14 个文件来自上游 0.2.2（仅本地 ASR/VAD/模型存储/worker 引擎）；其中 11 个文件与上游逐字节一致，`src/stt/host/engine.js`、`process.js`、`ffmpeg.js` 在 0.15.1 为超时/取消/子进程回收做了本地修改（`docs/S4.1-vendored-stt-manifest.json` 的 `files[]` 记录当前发布 bytes/SHA-256，`modifiedFiles[]` 记录上游基线）；avu 仅调用 `/vad` 与 `/asr`（SenseVoice/Paraformer），不启用上游的说话人分离/远端 ASR。
- **`src/cloudAsr.js`**：由 avu 改写自同一插件的 `src/host/providers/cloud.js`、`src/host/uploaders.js`、`src/host/secrets.js`、`src/shared/constants.js`（MIT，Copyright (c) 2026 iTraceur）。改动包括：去掉说话人分离、用户自有对象存储（S3/R2/OSS/COS/MinIO）与上传队列；为 avu 无对象存储的环境改为 OpenAI multipart、DashScope 阿里云临时 OSS、腾讯云 `SourceType=1` base64、讯飞 fileStream、火山极速版 base64 等直传方式；增加 avu 自己的五家设置/路由/凭据适配。原实现与许可声明未被移除。

## 2. 运行依赖（通过 npm 安装，不打包进 avu 的 tarball）

| 组件 | 版本/包 | 许可 | 来源 |
|---|---|---|---|
| sherpa-onnx Node 绑定 | `sherpa-onnx-node` 1.13.8 | Apache-2.0 | <https://github.com/k2-fsa/sherpa-onnx>（npm 元数据声明 Apache-2.0；包内无独立 LICENSE 文件） |
| sherpa-onnx 原生包 | `sherpa-onnx-win-x64`、`sherpa-onnx-win-ia32`、`sherpa-onnx-darwin-arm64`、`sherpa-onnx-darwin-x64`、`sherpa-onnx-linux-arm64`、`sherpa-onnx-linux-x64`（按平台安装） | Apache-2.0 | 同上；由 `sherpa-onnx-node` 的可选平台依赖引入 |
| DeepSeek schemastery | `@deepseek-ai/schemastery`（devDependency；运行时优先由 DSH Host 提供） | 以上游包为准 | DeepSeek Harness 生态；未复制进 avu 源码 |

上述 npm 依赖由安装环境解析、由 npm 管理；`npm pack` 生成的 avu tarball 不包含 `node_modules/`。其完整许可文本请见各包或其上游仓库（sherpa-onnx 上游为 Apache-2.0）。

### 外部可执行程序（不随包分发）

- **FFmpeg / ffprobe**：由用户自行安装，avu 通过 `PATH` 或配置路径以独立进程调用（不打包、不静态/动态链接进 avu）。用户所装构建可能是 LGPL-2.1-or-later 或 GPL；具体许可取决于该构建。
- **Node.js**：由 DSH Host 运行时提供，不随 avu 分发。

## 3. 模型权重（不随包分发）

avu **不随 npm 包或部署目录分发任何模型权重**。模型管理在需要时从上游下载，先校验大小/SHA-256 再启用。以下为当前 avu UI 支持/可下载的模型；许可最终以各上游模型卡、仓库 LICENSE/NOTICE 为准：

| 模型 | avu 中的文件/下载仓库 | 来源与上游许可说明 |
|---|---|---|
| Silero VAD v4 | `silero-vad/silero_vad.onnx`；Hugging Face `vad` / ModelScope `pengzhendong/silero-vad` | 上游 Silero VAD（snakers4/silero-vad，MIT；权重以模型卡为准）；不随包分发 |
| SenseVoice small · int8 | `sensevoice-small-int8/model.int8.onnx`；HF `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`（k2-fsa 导出） | SenseVoiceSmall，FunAudioLLM / Alibaba；上游声明为 FunASR Model Open Source License Agreement v1.1（见 `src/storyboard/CREDITS.md` §3）；不随包分发 |
| Paraformer 中文 zh-2023-09-14 · int8 | `paraformer-zh-2023-09-14/model.int8.onnx`；HF `sherpa-onnx-paraformer-zh-2023-09-14`（ModelScope 镜像） | Alibaba FunASR / ModelScope 上游模型；具体许可见对应模型卡；不随包分发 |
| CT-Transformer 标点 zh+en · int8 | `punct-ct-transformer-zh-en-int8`；GitHub `k2-fsa/sherpa-onnx` punctuation release / HF 对应仓库 | 标点模型来自 sherpa-onnx 上游发布；具体许可见发布页/模型卡；不随包分发 |
| LNN 场景/切点模型 | `models/visual/lnn-model.json`；`SAOS-3624/dsh-video-storyboard` 固定 commit `3d9e74df8d9d567b4dcfd2833238d6f8402ea05d` | 上游 `dsh-video-storyboard`；该仓库随附 NOTICE 未单独声明权重的许可条款，使用者应从上游核对；不随包分发 |
| TRNN 文字重识别模型 | `models/visual/trnn-model.json`；同一固定 commit | 同上；不随包分发 |

- 另：vendored 的 `src/stt/shared/models.js` 目录还包含 Whisper、diarization、embedding 等上游条目；avu 的 UI/引擎当前**不提供、不下载** Whisper 或说话人分离/embedding；这些条目不改变本包的模型分发范围。
- 模型下载为纯 GET 请求（支持 Range），不包含用户内容；下载地址来自 `src/stt/shared/models.js`（默认 ModelScope → HuggingFace → hf-mirror，可由 `audioModelOrigins` 覆盖）与 `src/visualModels.js`（固定 GitHub commit）。

## 4. 其他致谢

- 感谢原 `dsh-voice-to-text` 作者 iTraceur 与 `dsh-video-storyboard` 作者 SAOS-3624 及贡献者；更详细的上游致谢与设计参考见 `src/storyboard/CREDITS.md`。
- 本包不分发任何视频内容；测试所用本地视频/测试资料在工作区，不进入发布包。用户通过链接功能访问的平台内容由用户自行确认使用权利。

## 5. 许可文本位置

- 本包自有代码 MIT：`LICENSE`
- Apache-2.0（storyboard）：`src/storyboard/LICENSE`；声明：`src/storyboard/NOTICE`
- MIT（voice-to-text / stt）：`docs/S4.1-vendored-stt-LICENSE.txt`
- 上游 sherpa-onnx：<https://github.com/k2-fsa/sherpa-onnx>（Apache-2.0）

若本文件与具体上游 LICENSE 文本有冲突，以相应上游许可证原文为准。
