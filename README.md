<p align="center">
  <img src="docs/images/readme-cover.webp" width="100%" alt="暮色中的渡口，摊开的书页变成一条船">
</p>

# dsh-gsv-tts：DeepSeek Harness 的语音插件与有声书插件

**DeepSeek Harness（DSH）的语音插件，也是有声书插件。**

它能把 DSH 的回复读出来；同一套语音，也能把整本书做成多角色有声书。

装好插件，消息旁边会多一个朗读按钮；选中一段文字，也能只读那一段。想做书，就从「设置 → 声音设置」打开配音工作台：贴原文或导入 TXT / Markdown / EPUB，给角色挑音色，校对完直接生成，字幕和整本音频一起导出。

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 总下载量" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="构建状态" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#安装"><strong>安装</strong></a> ·
  <a href="https://taoruiliu19.github.io/gsv-market/">在线试听</a> ·
  <a href="GUIDE.md">使用指南</a> ·
  <a href="README_EN.md">English</a>
</p>

**[▶ 听一段《渡口》](docs/images/novel-three-voices.mp3?raw=true)**：旁白、男生和女生，约 9 秒。

## 安装

DSH 0.2.2 和 0.3 RC 用同一版，直接装：

```bash
dsh plugin --profile web add dsh-gsv-tts
```

桌面版把 `web` 换成 `desktop`。安装前先完全退出 DSH；桌面版需要先在应用菜单里装好 `dsh` 命令。装完重启 DSH，在插件页启用 `dsh-gsv-tts`，消息旁就会出现朗读按钮。

当前 npm 上是 `5.9.0-beta.4`。它的 `engines.dsh` 同时覆盖 DSH 0.2.2 和 0.3 RC，所以不用为了 0.3 改包名或装两个版本。想锁定版本时可以写 `dsh-gsv-tts@5.9.0-beta.4`。

GitHub 上的[预览 Release](https://github.com/chenyunian83/dsh-gsv/releases/tag/v5.9.0-beta.3) 继续保留，作为 npm 不可用时的备用下载。

更新时重跑同一句安装命令；卸载用 `dsh plugin --profile desktop remove dsh-gsv-tts`。

Node 24.9 起步；DSH 0.3 RC 本身要求 24.22.3 或更高。

## 能做什么

- **朗读**：整条回复或选中一句都能读；自动朗读、逐句跟读、倍速、跳句和下载。
- **有声书**：粘贴原文或导入 TXT / Markdown / EPUB，自动分角色，逐句校对，断点续听；完成后可导出 SRT 字幕或 M4B 有声书。
- **角色音色**：每个角色单独选音色，支持单字换音和全书发音词典。
- **音色市场**：在线试听、安装社区音色。
- **四种语音**：Edge、本地 GSV-TTS-Lite（声音克隆）、DeepSeek 官方语音，以及任意 OpenAI 兼容服务；朗读和有声书用的是同一套音色。

![配音工作台](docs/images/narration-studio.png)

## 常见问题

**这是语音插件吗？** 是。它把 DSH 的回复或选中段落读出来，支持 Edge、本地 GSV-TTS-Lite、DeepSeek 官方语音和 OpenAI 兼容服务。

**能做有声书吗？** 能。工作台支持 TXT、Markdown、EPUB，自动分角色、逐句校对、断点续听，最后可以导出 SRT 字幕或 M4B 有声书。

**一定要本地显卡吗？** 用 Edge、DeepSeek 或自定义 OpenAI 兼容服务不需要；本地 GSV 声音克隆建议有 NVIDIA 显卡，并准备好模型文件。

## 文档

- [插件介绍页](https://taoruiliu19.github.io/gsv-market/plugin.html)：语音插件与有声书插件能做什么
- [使用指南](GUIDE.md)：安装、语音设置、小说工作台、高级参数、故障排查
- [音色投稿](docs/VOICE_MARKET.md) · [发布与测试](docs/PUBLISHING.md) · [更新记录](CHANGELOG.md)
- [在线音色市场](https://taoruiliu19.github.io/gsv-market/)

## 开发

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
