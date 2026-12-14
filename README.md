<p align="center">
  <img src="docs/images/readme-cover.webp" width="100%" alt="DSH 配音工作台">
</p>

# dsh-gsv-tts

**在 DeepSeek Harness 里朗读回复，也把小说读成多角色有声书。**

支持 Edge、本地 GPT-SoVITS 克隆、DeepSeek 官方语音和 OpenAI 兼容 TTS。

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="构建状态" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#安装"><strong>安装</strong></a> ·
  <a href="https://taoruiliu19.github.io/gsv-market/">在线试听</a> ·
  <a href="GUIDE.md">使用指南</a> ·
  <a href="README_EN.md">English</a>
</p>

**[▶ 试听《渡口》三声样片](docs/images/novel-three-voices.mp3?raw=true)**

## 安装

下载 [dsh-gsv-tts-5.9.0-beta.3.tgz](https://github.com/chenyunian83/dsh-gsv/releases/download/v5.9.0-beta.3/dsh-gsv-tts-5.9.0-beta.3.tgz)（[Release 页面](https://github.com/chenyunian83/dsh-gsv/releases/tag/v5.9.0-beta.3)，含 SHA-256）。在文件所在目录执行：

```bash
dsh plugin --profile web add ./dsh-gsv-tts-5.9.0-beta.3.tgz
```

桌面版把 `web` 换成 `desktop`；重启 DSH 后在插件页启用 `dsh-gsv-tts`。

Node 24.9+；DSH 0.3 RC 需 24.22.3+。npm 上的 5.7.0 仅支持 DSH 0.2。

## 功能

- **朗读**：选中文字或整条回复朗读，支持自动朗读、逐句跟读、倍速/跳句和下载。
- **小说工作台**：粘贴原文或导入 TXT/Markdown/EPUB，自动分角、逐句校对、续听，导出 SRT/M4B。
- **多角色音色**：每个角色独立音色，支持单字音色和全书发音词典。
- **音色市场**：在线试听并安装社区音色。
- **四种语音**：Edge、本地 GSV、DeepSeek、自定义 OpenAI 兼容服务。

![配音工作台](docs/images/narration-studio.png)

## 文档

- [使用指南](GUIDE.md)：安装、语音设置、小说工作台、高级参数、故障排查
- [音色投稿](docs/VOICE_MARKET.md) · [发布与测试](docs/PUBLISHING.md) · [更新记录](CHANGELOG.md)
- [在线音色市场](https://taoruiliu19.github.io/gsv-market/)

## 开发

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
