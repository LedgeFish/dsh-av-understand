# Credits

`dsh-av-understand` (avu) 由 F1sh 维护。它建立在这些作者与项目的工作之上；感谢他们。

本文件是致谢与来源速览。第三方许可条款、版权行和完整清单见 `THIRD_PARTY_NOTICES.md` 与各上游 LICENSE/NOTICE。

## 代码来源

- **dsh-voice-to-text 0.2.2 — iTraceur（MIT）**：<https://github.com/iTraceur/dsh-voice-to-text>  
  本地音频转写的 vendored 核心（`src/stt/`，14 个文件）以及 `src/cloudAsr.js` 所改写的云端 provider/上传/凭据实现（原 `host/providers/cloud.js`、`host/uploaders.js`、`host/secrets.js`、`shared/constants.js`）。感谢 iTraceur 的完整实现与 MIT 许可。
- **dsh-video-storyboard 0.9.0 — SAOS-3624（Apache-2.0）**：<https://github.com/SAOS-3624/dsh-video-storyboard>  
  内嵌在 `src/storyboard/`（44 个 JS 文件）与 `src/ocr_bridge.py`，用于切点扫描、取帧、拼图与视觉模型加载等本地能力。其 LICENSE/NOTICE/CREDITS 已原样保留；更长的上游致谢见 `src/storyboard/CREDITS.md`。
- **sherpa-onnx-node 1.13.8 / sherpa-onnx（Apache-2.0）**：<https://github.com/k2-fsa/sherpa-onnx>  
  Node 绑定与各平台原生包作为 npm 依赖安装，提供 SenseVoice/Paraformer/Silero 的 ONNX 推理。

## 模型与工具

- **SenseVoiceSmall**：由 FunAudioLLM 团队（Alibaba）开发，上游按 FunASR Model Open Source License Agreement v1.1 提供；本项目不随包分发权重，仅在模型管理中按需从固定仓库下载。
- **Paraformer / CT-Transformer 标点**：来自 Alibaba FunASR / ModelScope 与 sherpa-onnx 发布；权重不随包分发，许可以上游模型卡为准。
- **Silero VAD v4**：来自 Silero 项目（snakers4/silero-vad；上游 MIT，权重以模型卡为准）；不随包分发。
- **LNN / TRNN 场景与文字重识别权重**：来自 `SAOS-3624/dsh-video-storyboard` 固定 commit；权重不随包分发，上游许可需从其仓库核对。
- **FFmpeg / ffprobe**：由用户自行安装，通过 PATH 或配置路径调用；不随包分发，许可取决于用户所装构建（LGPL/GPL 等）。

## 界面与生态

- 感谢 DeepSeek Harness（DSH）提供 Host 工具、configEditor、credentials、webServer 与 attachments 等服务，以及侧栏 slot 界面。
- 感谢 DSH 社区中提供反馈、测试素材与问题复现的贡献者；本包不包含测试视频或用户素材。

## 说明

- 未使用第三方图标或截图资源；`icon.svg` 为 avu 自有资源。
- 更细的第三方记录（含所有内部文件清单/SHA-256）见 `src/storyboard/CREDITS.md`、`docs/S3.5-vendored-storyboard-manifest.json`、`docs/S4.1-vendored-stt-manifest.json` 与 `THIRD_PARTY_NOTICES.md`。
