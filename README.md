# dsh-gsv-tts · DeepSeek Harness 语音朗读插件

**在 DSH 里，点一下就能听回复。** 选中一段文字可以只听重点，也可以让助手每写完一句就读一句。浮动播放器支持暂停、跳句、调速和下载。

首次安装默认使用 Edge 云端语音，联网即可试听，无需 API Key 或显卡。想在本机合成，可以切换到 GSV，使用自己的录音或社区音色。

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 总下载量" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="构建状态" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

[快速安装](#安装) · [边生成边听](#日常朗读) · [在线试听](https://taoruiliu19.github.io/gsv-market/) · [使用指南](GUIDE.md) · [English](README_EN.md)

## 安装

按你使用的 DSH 版本选择一条命令。下面的命令安装 npm 的 `latest` 版本。

**Desktop** 首次使用时，先打开一次 DSH，等主窗口加载完成。可从应用菜单安装 `dsh` 命令，然后完全退出应用再运行安装命令。

```bash
dsh plugin --profile desktop add dsh-gsv-tts
```

**Web**

```bash
dsh plugin --profile web add dsh-gsv-tts
```

重启 DSH，在插件页启用 `dsh-gsv-tts`。打开一条助手回复，点击旁边的朗读按钮。升级时保留你原来的语音引擎和音色设置。

<details>
<summary>安装本分支的预览版、检查版本或卸载</summary>

本分支支持 DSH 0.2.2 和 0.3 RC。插件要求 Node.js `^24.9.0` 或 `>=26.13.1`，使用 DSH 0.3 RC 时还需满足宿主的 Node.js 要求（24.22.3 起）。

用 `pnpm view dsh-gsv-tts dist-tags` 查看 npm 发布版本。要使用下文的新布局，请使用随附的 TGZ，或在源码目录运行 `pnpm install --frozen-lockfile` 和 `pnpm pack`。在安装包所在目录执行以下命令，安装后保留该文件。Web 用户将 `desktop` 换成 `web`。

```bash
dsh plugin --profile desktop add "./dsh-gsv-tts-5.9.0-beta.9.tgz"
```

更新时重新运行安装命令。卸载可用 `dsh plugin --profile desktop remove dsh-gsv-tts`。

</details>

## 日常朗读

打开 **设置 → 声音设置**，默认进入 **日常朗读**。在这里选音色并试听。联网不稳定时，可先点「离线示例 · 晓晓」[播放内置录音](docs/images/welcome-zh-cn.mp3?raw=true)，单独检查扬声器。

| 想怎么听 | 操作 |
| --- | --- |
| 朗读一条回复 | 点击消息旁的朗读按钮 |
| 只听一段 | 选中文字，再点朗读 |
| 边生成边听 | 开启「自动朗读助手回复」和「生成时逐句朗读可见正文」，然后保存。正文出现完整句子后就能开始合成 |
| 保留当前播放 | 关闭「新回复打断当前朗读」并保存 |
| 回听某一句 | 在播放器开启逐句跟读，从下一次朗读开始可跳句、看高亮 |

自动朗读默认关闭。边生成边听时，Edge 和 GSV 可以在播放期间准备下一句。点击停止会跳过这次回复的剩余内容。开启后，模型重试或取消时，插件会撤销对应的待播语音。

## 声音中心

- **我的音色**　使用本地 GSV 时，添加有权使用的参考录音和对应逐字稿，试听后保存。
- **音色市场**　[在线听样片](https://taoruiliu19.github.io/gsv-market/)，或在本地 GSV 模式下点击「加载市场」，查看作者与许可并安装。也欢迎[投稿](docs/VOICE_MARKET.md)。
- **发音词典**　为人名、地名和缩写指定读法。每行写一条，例如 `DSH=DeepSeek`。可分别为不同引擎配置。

## 引擎管理

在 **设置 → 声音设置 → 引擎管理** 切换服务。每个引擎分别记住上次选择的音色。

| 引擎 | 使用条件 |
| --- | --- |
| Edge 云端 | 联网即可用，朗读文本会发送到在线服务 |
| 本地 GSV-TTS-Lite | 点击「开始检测」，按向导准备引擎和模型，再到声音中心添加音色。准备完成后可离线合成 |
| DeepSeek | 可复用 DSH 的凭据，按服务用量计费。开启自动朗读前可设置每日字符上限 |
| 自定义 TTS | 配置兼容 OpenAI 语音接口的服务地址、模型和音色 |

## 附加功能 · 配音工作台

想把对话或整本小说做成有声书？打开 **声音设置 → 附加功能 → 配音工作台**。粘贴对白或导入 TXT、Markdown、EPUB，为角色分配音色，逐句试听和校对，也能从作品库接着听。

[试听《渡口》三人配音，约 9 秒](docs/images/novel-three-voices.mp3?raw=true) · [查看工作台指南](GUIDE.md#studio)

导出 M4B 有声书需要 FFmpeg 和 ffprobe。日常朗读和导出 SRT 字幕无需安装它们。

## 帮助与开发

[使用指南与故障排查](GUIDE.md) · [更新记录](CHANGELOG.md) · [发布与测试](docs/PUBLISHING.md) · [反馈问题](https://github.com/TaoruiLiu19/dsh-gsv/issues)

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
