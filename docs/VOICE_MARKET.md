# dsh-gsv 音色市场 · 投稿指南

> [中文](#中文) · [English](#english) · [浏览音色市场](https://taoruiliu19.github.io/gsv-market/)

---

<a id="中文"></a>

## 中文

### 三步投稿

1. 登录 GitHub，打开[投稿表单](https://github.com/TaoruiLiu19/gsv-market/issues/new?template=voice-upload.yml)。
2. 把 **1–30 秒的 WAV 或 MP3** 拖进「参考音频」输入框（或点输入框下方的附件提示 *Attach files* 选择文件），**等输入框里出现文件链接再继续**；在「音频原文」里粘贴音频中实际说的话。音色名称和公开署名可以留空。
3. 勾选授权确认并提交。机器人会在 1 分钟左右自动校验，结果和上架进度都显示在这条 Issue 里。

不需要生成或下载任何文件，也不需要本地安装插件——整个过程在浏览器里完成。

### 音频要求

| 项目 | 要求 |
|---|---|
| 时长 | 1–30 秒，建议 5–15 秒 |
| 格式 | WAV 或 MP3（手机语音备忘录的 m4a 请先导出/转换） |
| 大小 | ≤ 15 MB |
| 内容 | 单人说话、吐字清晰、无背景音乐；原文与音频一致 |
| 授权 | 本人录音，或已获得作者允许公开分发 |

### 可以上传什么

✅ 欢迎：

- 你自己的声音（朗读、台词、配音片段等）
- 你获得**明确授权**可以分发的声音
- 无版权争议的素材（CC0、公共领域等）

🚫 请勿上传：

- 未获得授权的他人声音（包括明星、主播、亲友）
- 用于冒充、诈骗、虚假信息的声音
- 含侵权音乐、违法或不当内容的音频

提交即表示你确认拥有该声音的公开分发授权，并同意审核通过后在音色市场公开展示与分发。

### 审核与上架

1. 自动校验：格式、时长、声道、采样率、体积和 SHA-256 查重 → 通过后打 `validated`，评论里显示名称、作者、许可、时长和音色 ID。
2. 维护者试听并核对授权 → 添加 `approved`。
3. 工作流自动转码、写入清单并部署 Pages → 在 Issue 里回复市场链接，打 `published` 并关闭。
4. 网页和插件市场同时可见，通常几分钟内完成。

审核通常需要 1–3 天，取决于维护者时间。

### 常见问题

**提示「正文缺少附件」怎么办？**
文件没有真正上传成功。点 Issue 右上角 **Edit**，把音频重新拖进「参考音频」输入框，看到文件链接后保存，会自动重新校验，不用重开 Issue。

**音频太长 / 格式不支持？**
剪到 30 秒内（建议 5–15 秒）再上传；只收 WAV / MP3，m4a 请先转换。

**提示名称已存在？**
在「音色名称」里换一个名字；如果确实同名但内容不同，可以在 Issue 里说明。

**手机上传不了附件？**
建议用桌面浏览器打开表单，部分手机浏览器对表单附件支持不稳定。

**可以下架自己的音色吗？**
可以。在 [gsv-market 仓库](https://github.com/TaoruiLiu19/gsv-market/issues) 提 Issue 申请下架，维护者会移除条目和音频。

**可以上传多个吗？**
可以，每个音色单独提交一次，方便分别审核和署名。

### 安装与使用

- **插件内**：设置 → 声音设置 → 声音中心 → 音色市场 → 选择音色安装。
- **让 agent 安装**：复制音色卡片上的安装命令，例如
  `帮我安装音色 voice-xxxxxxxx（来自 dsh-gsv-tts 音色市场）`。
- **网页上**：试听、下载音频，或复制安装命令。

### 相关链接

- [音色市场](https://taoruiliu19.github.io/gsv-market/)
- [投稿表单](https://github.com/TaoruiLiu19/gsv-market/issues/new?template=voice-upload.yml)
- [市场仓库的详细指南](https://github.com/TaoruiLiu19/gsv-market/blob/main/VOICE_MARKET.md)（规则以市场仓库为准）
- [插件仓库](https://github.com/TaoruiLiu19/dsh-gsv)

---

<a id="english"></a>

## English

### Submit in three steps

1. Sign in to GitHub and open the [submission form](https://github.com/TaoruiLiu19/gsv-market/issues/new?template=voice-upload.yml).
2. Drag a **WAV or MP3 of 1–30 seconds** into the **Reference audio** box (or use the *Attach files* hint below it) and **wait until a file link appears**; paste the words actually spoken into **Transcript**. Voice name and attribution are optional.
3. Tick the authorization checkbox and submit. A bot validates the submission within about a minute and keeps the result and publishing progress in that issue.

There is no file to generate or download, and no local install needed — everything happens in the browser.

### Audio requirements

| Item | Requirement |
|---|---|
| Length | 1–30 seconds, 5–15 seconds recommended |
| Format | WAV or MP3 (export/convert m4a voice memos first) |
| Size | ≤ 15 MB |
| Content | Single speaker, clear speech, no background music; transcript matches the audio |
| Rights | Your own recording, or permission from the author to redistribute |

### What you can upload

✅ Welcome:

- Your own voice (reading, lines, dubbing clips, etc.)
- Voices you have **explicit permission** to distribute
- Material with no copyright concerns (CC0, public domain, etc.)

🚫 Please do not upload:

- Voices of other people without permission (celebrities, streamers, friends, family)
- Voices used for impersonation, fraud, or disinformation
- Audio containing infringing music, illegal, or inappropriate content

By submitting, you confirm that you have the right to distribute the voice publicly and agree to show and distribute it in the Voice Market after review.

### Review and publishing

1. Automatic validation of format, duration, channels, sample rate, size, and a SHA-256 duplicate check. On success the issue gets the `validated` label with a comment listing name, author, license, duration, and voice ID.
2. A maintainer listens to the clip and checks the authorization, then adds the `approved` label.
3. The workflow transcodes the audio, updates the manifest, deploys Pages, replies with the market link, labels the issue `published`, and closes it.
4. The voice appears on the website and in the plugin within minutes.

Review usually takes 1–3 days depending on maintainer availability.

### FAQ

**The bot says the attachment is missing.**
The file was not uploaded. Edit the issue, drag the audio into the reference-audio box again, and save once a file link appears; validation reruns automatically.

**The audio is too long or the format is unsupported.**
Trim it to 30 seconds or less (5–15 seconds recommended) and use WAV or MP3 only; convert m4a first.

**The name is already taken.**
Enter a different voice name in the form, or explain the conflict in the issue.

**Attachments do not work on my phone.**
Use a desktop browser; some mobile browsers handle form attachments poorly.

**Can I remove my voice later?**
Yes. Open an issue in the [gsv-market repository](https://github.com/TaoruiLiu19/gsv-market/issues); a maintainer will remove the entry and audio.

**Can I submit several voices?**
Yes, submit each voice separately so they can be reviewed and credited individually.

### Install and use

- **In the plugin**: Settings → Voice Settings → Voices → Voice Market → install.
- **Ask the agent**: copy the install command from the voice card, for example
  `帮我安装音色 voice-xxxxxxxx（来自 dsh-gsv-tts 音色市场）`.
- **On the website**: preview, download the audio, or copy the install command.

### Links

- [Voice Market](https://taoruiliu19.github.io/gsv-market/)
- [Submission form](https://github.com/TaoruiLiu19/gsv-market/issues/new?template=voice-upload.yml)
- [Detailed guide in the market repository](https://github.com/TaoruiLiu19/gsv-market/blob/main/VOICE_MARKET.md) (the market guide is authoritative)
- [Plugin repository](https://github.com/TaoruiLiu19/dsh-gsv)
