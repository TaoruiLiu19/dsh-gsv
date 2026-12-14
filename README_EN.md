<p align="center">
  <img src="docs/images/readme-cover.webp" width="100%" alt="DSH narration studio">
</p>

# dsh-gsv-tts

**Read replies aloud — and turn novels into multi-voice audiobooks — inside DeepSeek Harness.**

Works with Edge, local GPT-SoVITS cloning, DeepSeek official speech, and any OpenAI-compatible TTS.

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="https://taoruiliu19.github.io/gsv-market/">Preview voices</a> ·
  <a href="GUIDE_EN.md">Guide</a> ·
  <a href="README.md">中文</a>
</p>

**[▶ Listen to the three-voice sample](docs/images/novel-three-voices.mp3?raw=true)**

## Install

Download [dsh-gsv-tts-5.9.0-beta.3.tgz](https://github.com/chenyunian83/dsh-gsv/releases/download/v5.9.0-beta.3/dsh-gsv-tts-5.9.0-beta.3.tgz) (the [release page](https://github.com/chenyunian83/dsh-gsv/releases/tag/v5.9.0-beta.3) also lists SHA-256). In the folder that contains it, run:

```bash
dsh plugin --profile web add ./dsh-gsv-tts-5.9.0-beta.3.tgz
```

Use the `desktop` profile instead of `web` for the desktop app, then restart DSH and enable `dsh-gsv-tts` on the plugin page.

Node 24.9+; DSH 0.3 RC needs 24.22.3+. The npm 5.7.0 release only supports DSH 0.2.

## Features

- **Read aloud**: speak selected text or a whole reply, with auto-read, sentence tracking, speed, sentence jumps, and downloads.
- **Narration studio**: paste text or import TXT/Markdown/EPUB, auto-cast characters, review line by line, resume progress, and export SRT/M4B.
- **Per-character voices**: a separate voice for every role, plus single-character voices and a book-wide pronunciation lexicon.
- **Voice Market**: preview and install community voices.
- **Four providers**: Edge, local GSV, DeepSeek, and custom OpenAI-compatible TTS.

![Narration studio](docs/images/narration-studio.png)

## Docs

- [Guide](GUIDE_EN.md): install, voice settings, narration studio, advanced options, troubleshooting
- [Submit a voice](docs/VOICE_MARKET.md) · [Publishing and tests](docs/PUBLISHING.md) · [Changelog](CHANGELOG_EN.md)
- [Voice Market](https://taoruiliu19.github.io/gsv-market/)

## Development

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
