<p align="center">
  <img src="docs/images/readme-cover.webp" width="100%" alt="An open book turns into a ferry crossing at dusk">
</p>

# dsh-gsv-tts: a DeepSeek Harness voice plugin and audiobook plugin

**A voice plugin for DeepSeek Harness (DSH), and an audiobook plugin.**

It reads DSH replies aloud; the same voices also turn whole books into multi-voice audiobooks.

Once installed, a speaker button appears next to messages; select any passage to hear just that. To make a book, open the narration studio from Settings → Voice Settings, paste text or import TXT / Markdown / EPUB, cast each character, review, then export subtitles or the finished audio.

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="Total npm downloads" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="https://taoruiliu19.github.io/gsv-market/">Preview voices</a> ·
  <a href="GUIDE_EN.md">Guide</a> ·
  <a href="README.md">中文</a>
</p>

**[▶ Hear a scene from The Ferry](docs/images/novel-three-voices.mp3?raw=true)**: a narrator and two characters, about nine seconds.

## Install

DSH 0.2.2 and 0.3 RC share one package; install it directly:

```bash
dsh plugin --profile web add dsh-gsv-tts
```

Use the `desktop` profile for the desktop app. Quit DSH completely first; the desktop app needs its `dsh` command installed from the app menu. Restart DSH and enable `dsh-gsv-tts` on the plugin page; the speaker button then appears next to messages.

The current npm version is `5.9.0-beta.5`. Its `engines.dsh` covers both DSH 0.2.2 and 0.3 RC, so you do not need a separate package for 0.3. Pin it if you want: `dsh-gsv-tts@5.9.0-beta.5`.

Re-run the install command to update; remove it with `dsh plugin --profile desktop remove dsh-gsv-tts`.

Node.js requires `^24.9.0` or `>=26.13.1`; DSH 0.3 RC itself needs 24.22.3 or newer.

## What it does

- **Read aloud**: speak a whole reply or just the selected passage, with auto-read, sentence tracking, speed, sentence jumps and downloads.
- **Audiobooks**: paste text or import TXT / Markdown / EPUB, auto-cast characters, review line by line, resume where you stopped, and export SRT subtitles or an M4B.
- **Character voices**: a separate voice for every role, plus single-character voices and a book-wide pronunciation lexicon.
- **Voice Market**: preview and install community voices.
- **Four providers**: Edge, local GSV-TTS-Lite (voice cloning), DeepSeek's official speech, and any OpenAI-compatible service — the same voices work for replies and audiobooks.

![Narration studio](docs/images/narration-studio.png)

## Questions

**Is this a voice plugin?** Yes. It reads DSH replies or a selected passage aloud with Edge, local GSV-TTS-Lite, DeepSeek's official speech or an OpenAI-compatible service.

**Can it make audiobooks?** Yes. The studio imports TXT, Markdown and EPUB, casts characters, supports line-by-line review and resume, and exports SRT subtitles or an M4B.

**What does M4B export require?** FFmpeg (including ffprobe) installed and available on the command line. SRT subtitle export does not need it.

**Do I need a GPU?** Not for Edge, DeepSeek or OpenAI-compatible services. Local GSV voice cloning works best with an NVIDIA GPU and the model files.

## Docs

- [Plugin page](https://taoruiliu19.github.io/gsv-market/plugin.html): what the voice and audiobook plugin does
- [Guide](GUIDE_EN.md): install, voice settings, narration studio, advanced options, troubleshooting
- [Submit a voice](docs/VOICE_MARKET.md) · [Publishing and tests](docs/PUBLISHING.md) · [Changelog](CHANGELOG_EN.md)
- [Voice Market](https://taoruiliu19.github.io/gsv-market/)

## Development

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
