<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-zh-dark.png">
    <img src="docs/images/readme-zh-light.png" alt="dsh-gsv-tts — 让 DeepSeek 的回答，有自己的声音。语音朗读 · 声音克隆 · 有声书制作" width="900">
  </picture>
</h1>

**在 DeepSeek Harness（DSH）里，点一下就能听回复。** 选中一段文字可以只听重点，也可以让助手边回答边朗读。浮动播放器支持暂停、跳句、调速和下载。

首次安装默认使用 Edge 云端语音，联网即可试听，无需 API Key 或显卡。想在本机合成，可以切换到 GSV，使用自己的录音或社区音色。

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm 总下载量" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="构建状态" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

[快速安装](#安装) · [边生成边听](#日常朗读) · [在线试听](https://taoruiliu19.github.io/gsv-market/) · [使用指南](GUIDE.md) · [English](README_EN.md)

<p align="center">
  <img src="docs/images/readme-xijing.png" alt="DeepSeek Harness 对话中的真实界面：回复正文与常驻右下角待命的汐鲸桌宠" width="900">
</p>
<p align="center"><sub>真实界面 · 没有播放时，汐鲸也常驻在 DSH 窗口内待命</sub></p>

## 安装

**5.9.0 正式版**的安装包是 `dsh-gsv-tts-5.9.0.tgz`。已有安装包时，在文件所在目录运行下方对应的安装命令。只有源码时，先在项目根目录打包。

```bash
pnpm install --frozen-lockfile
pnpm pack
```

**Desktop** 首次使用请先打开一次 DSH，等主窗口加载完成。需要时从应用菜单安装 `dsh` 命令，随后完全退出应用再安装插件。

```bash
dsh plugin --profile desktop add "./dsh-gsv-tts-5.9.0.tgz"
```

**Web** 请先停止对应的 DSH Web 服务。

```bash
dsh plugin --profile web add "./dsh-gsv-tts-5.9.0.tgz"
```

重启 DSH，在插件页确认 `dsh-gsv-tts` 已启用。打开一条助手回复，点旁边的扬声器按钮就能听到声音。请保留本地安装包，以便宿主重新解析依赖。

<details>
<summary>兼容范围、npm 版本与卸载</summary>

- 本分支支持 DSH 0.2.2 和 0.3 RC。插件要求 Node.js `^24.9.0 || >=26.13.1`，DSH 0.3 RC 的宿主要求为 `^24.22.3 || >=26.13.1`。Desktop 使用随应用提供的运行时。
- 想使用 npm 已发布版时，先运行 `pnpm view dsh-gsv-tts dist-tags engines` 核对版本与兼容范围，再运行 `dsh plugin --profile desktop add dsh-gsv-tts`。默认安装的是 `latest`，可能与本页的 5.9.0 不同。
- 升级时使用新包重新执行安装命令。卸载用 `dsh plugin --profile desktop remove dsh-gsv-tts`。Web 用户将 `desktop` 换成 `web`。

</details>

## 日常朗读

打开 **设置 → 声音设置**，默认进入 **日常朗读**。在这里选音色并试听。联网不稳定时，可先点「离线示例 · 晓晓」[播放内置录音](docs/images/welcome-zh-cn.mp3?raw=true)，单独检查扬声器。

<p align="center">
  <img src="docs/images/settings-voice.png" alt="真实的声音设置界面：日常朗读、当前音色、朗读偏好与已开启的汐鲸桌宠" width="820">
</p>
<p align="center"><sub>声音设置 · 日常朗读：选音色、试听，并开启常驻的汐鲸桌宠</sub></p>

启用 **汐鲸桌宠** 后，汐鲸会常驻在 DSH 窗口内：没有播放时显示「汐鲸待命」，朗读或试听时随声音切换动作。点汐鲸或计时器展开播放器，拖动角色调整位置；点 × 可停止当前朗读并暂时隐藏，下次朗读或试听会恢复。在「朗读偏好」中取消勾选可切回普通浮窗；系统开启「减少动态效果」时自动使用普通浮窗。

| 想怎么听 | 操作 |
| --- | --- |
| 朗读一条回复 | 点击消息旁的朗读按钮 |
| 只听重点 | 选中一个汉字或一段文字，点击「朗读选中」 |
| 边生成边听 | 开启「自动朗读助手回复」和「生成时逐句朗读可见正文」，然后保存。插件会在合适的停顿处开始合成 |
| 保留当前播放 | 关闭「新回复打断当前朗读」并保存 |
| 回听某一句 | 在播放器开启逐句跟读，从下一次朗读开始可跳句、看高亮 |

自动朗读默认关闭。开启后，Edge 和 GSV 可以在长句的自然停顿处开始朗读，播放时最多提前准备一段。回复生成完毕后，Edge 可以合并相邻的短句，减少网络请求。按停止会跳过这次回复的剩余内容。模型重试或取消时，插件会撤销对应的待播语音。

<p align="center">
  <img src="docs/images/floating-player.png" alt="展开后的朗读播放器：逐句高亮、播放进度、语速、音量、字幕与下载" width="420">
</p>
<p align="center"><sub>展开后的播放器 · 逐句高亮、进度、语速、音量和字幕</sub></p>

## 声音中心

- **我的音色**　使用本地 GSV 时，添加有权使用的参考录音和对应逐字稿，试听后保存。
- **音色市场**　使用任何引擎都能浏览内置清单。核对许可，点「听原音」听参考录音。安装不会切换当前朗读引擎。点「同步社区」获取新增音色，也欢迎[投稿](docs/VOICE_MARKET.md)。
- **合成试听**　准备好 GSV 后，安装音色，展开「GSV 试听文本」，用一句常读的话比较不同声音。满意后再设为朗读音色。
- **发音词典**　为人名、地名和缩写指定读法。每行写一条，例如 `DSH=DeepSeek`。可分别为不同引擎配置。

首次获取市场录音需要联网。使用英文参考音色时，建议先用英文试音。人名、方言和单字短答仍可能出现偏音，重要内容请先试听。

<p align="center">
  <img src="docs/images/voice-center.png" alt="真实的声音中心界面：当前音色、GSV 试听文本、音色市场与本地预设" width="820">
</p>
<p align="center"><sub>声音中心 · 当前音色、GSV 试听文本、音色市场与本地预设</sub></p>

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

<p align="center">
  <img src="docs/images/narration-studio.png" alt="DSH 配音工作台的真实界面：试听样片、正文编辑和配音设置" width="820">
</p>
<p align="center"><sub>配音工作台 · 试听样片、正文编辑与配音设置</sub></p>

导出 M4B 有声书需要 FFmpeg 和 ffprobe。日常朗读和导出 SRT 字幕无需安装它们。

## 帮助与开发

[使用指南与故障排查](GUIDE.md) · [更新记录](CHANGELOG.md) · [发布与测试](docs/PUBLISHING.md) · [反馈问题](https://github.com/TaoruiLiu19/dsh-gsv/issues)

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
