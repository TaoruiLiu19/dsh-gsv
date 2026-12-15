# dsh-gsv-tts · Read DeepSeek Harness replies aloud

**Press the speaker button next to a DSH reply to hear it.** Select a passage to listen to just that part, or start listening while the assistant is still writing. The floating player lets you pause, skip sentences, adjust the speed and download audio.

New installs use Edge online speech. All you need is an internet connection. For offline synthesis, set up local GSV with your own recordings or community voices.

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="Total npm downloads" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

[Install](#install) · [Read aloud](#read-aloud) · [Preview voices](https://taoruiliu19.github.io/gsv-market/) · [Guide](GUIDE_EN.md) · [中文](README.md)

## Install

Choose the command for your DSH profile. These commands install the npm `latest` release.

**Desktop** users should launch DSH once and wait for the main window to load. Install the `dsh` command from the app menu if needed, then quit the app completely before installing the plugin.

```bash
dsh plugin --profile desktop add dsh-gsv-tts
```

**Web**

```bash
dsh plugin --profile web add dsh-gsv-tts
```

Restart DSH, enable `dsh-gsv-tts` on the plugins page and click the speaker button next to an assistant reply. Upgrading preserves your existing provider and voice preferences.

<details>
<summary>Install this preview, check compatibility or uninstall</summary>

This branch supports DSH 0.2.2 and 0.3 RC. The plugin requires Node.js `^24.9.0` or `>=26.13.1`. DSH 0.3 RC also requires Node.js 24.22.3 or newer.

Check published versions with `pnpm view dsh-gsv-tts dist-tags`. For the layout described below, use the supplied TGZ or build it with `pnpm install --frozen-lockfile` and `pnpm pack`. Run this command in the archive directory and keep the file in place. For Web, replace `desktop` with `web`.

```bash
dsh plugin --profile desktop add "./dsh-gsv-tts-5.9.0-beta.9.tgz"
```

Run the install command again to update. To uninstall, use `dsh plugin --profile desktop remove dsh-gsv-tts`.

</details>

## Read aloud

Open **Settings → Voice Settings**. Choose a voice under **Read aloud** and preview it. The [bundled Xiaoxiao sample](docs/images/welcome-zh-cn.mp3?raw=true) checks local playback even when Edge is offline.

| To listen | What to do |
| --- | --- |
| Hear a reply | Click the speaker button next to the message |
| Hear part of a reply | Select text and choose Read aloud |
| Listen as DSH writes | Enable **Auto-read assistant replies** and **Read visible sentences while the reply streams**, then save. Synthesis can start after the first complete sentence |
| Keep listening to the current reply | Turn off **New replies interrupt current read** and save |
| Replay a sentence | Enable sentence tracking in the player. Highlighting and sentence jumps apply to the next reading |

Automatic reading is off by default. Live reading can prepare the next sentence during playback with Edge or GSV. Stop silences the rest of that reply. When DSH retries or cancels a response, the plugin removes its pending speech from the queue.

## Voices

- **My voices** lets you add a recording you have permission to use and its exact transcript for local GSV. Preview before saving.
- **Voice Market** offers [online previews](https://taoruiliu19.github.io/gsv-market/). In local GSV mode, choose **Load market** to review credits and licenses and install voices. You can also [submit a voice](docs/VOICE_MARKET.md#english).
- **Pronunciation lexicon** accepts one rule per line, such as `DSH=DeepSeek`. Set provider-specific readings for names and abbreviations.

## Engines

Choose a provider in **Settings → Voice Settings → Engines**. DSH remembers your voice for each provider.

| Provider | Getting started |
| --- | --- |
| Edge | Requires internet access and sends the text to the online service. No API key or GPU required |
| Local GSV-TTS-Lite | Select **Run checks**, follow the setup steps and add a preset under Voices. Once configured, synthesis works offline |
| DeepSeek | Can reuse your DSH credentials. Usage is billed. You can set a daily character limit for automatic reading |
| Custom TTS | Supply an OpenAI-compatible speech endpoint, model and voice |

## Extras · Narration studio

Open **Voice Settings → Extras → Narration studio** to paste dialogue or import TXT, Markdown or EPUB. Assign voices, review individual lines and resume playback from your library.

[Listen to a nine-second scene from The Ferry](docs/images/novel-three-voices.mp3?raw=true) · [Studio guide](GUIDE_EN.md#studio)

M4B export requires FFmpeg and ffprobe. Reading messages and exporting SRT subtitles work without them.

## Help and development

[Guide and troubleshooting](GUIDE_EN.md) · [Changelog](CHANGELOG_EN.md) · [Publishing and tests](docs/PUBLISHING.md) · [Report an issue](https://github.com/TaoruiLiu19/dsh-gsv/issues)

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
