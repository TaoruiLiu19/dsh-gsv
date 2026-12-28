<h1 align="center">
  <img src="docs/images/readme-five.png" alt="dsh-gsv-tts · Read DeepSeek Harness replies aloud. White Dragon, Dafeiyu, Xijing, Lady Claude and Star Cat gather around an open book." width="900">
</h1>

**Press the speaker button next to a DSH reply to hear it.** Select a passage to listen to just that part, or start listening while the assistant is still writing. The floating player lets you pause, skip sentences, adjust the speed and download audio.

New installs use Edge online speech. All you need is an internet connection. For offline synthesis, set up local GSV with your own recordings or community voices.

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-gsv-tts"></a>
  <a href="https://www.npmjs.com/package/dsh-gsv-tts"><img alt="Total npm downloads" src="https://img.shields.io/npm/dt/dsh-gsv-tts"></a>
  <a href="https://github.com/TaoruiLiu19/dsh-gsv/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/TaoruiLiu19/dsh-gsv/ci.yml?branch=master&amp;label=CI&amp;logo=github"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

[Install](#install) · [Read aloud](#read-aloud) · [Characters](#characters) · [Preview voices](https://taoruiliu19.github.io/gsv-market/) · [Guide](GUIDE_EN.md) · [中文](README.md)

<p align="center">
  <img src="docs/images/readme-xijing.png" alt="Real DeepSeek Harness conversation with the resident Xijing companion waiting at the lower right" width="900">
</p>
<p align="center"><sub>Real interface · Xijing stays inside DSH, ready between readings</sub></p>

## Install

To try all five characters, build this branch from source. If you already have `dsh-gsv-tts-5.10.0.tgz` from this branch, skip the build and run the appropriate install command from the directory containing the archive.

```bash
pnpm install --frozen-lockfile
pnpm pack
```

**Desktop** users should launch DSH once and let the main window load. Install the `dsh` command from the app menu if needed, then quit the app completely.

```bash
dsh plugin --profile desktop add "./dsh-gsv-tts-5.10.0.tgz"
```

**Web** users should stop the relevant DSH Web instance before installing.

```bash
dsh plugin --profile web add "./dsh-gsv-tts-5.10.0.tgz"
```

Restart DSH, check that `dsh-gsv-tts` is enabled on the plugins page and click the speaker button next to an assistant reply. Keep the archive in place in case DSH resolves local dependencies again.

<details>
<summary>Compatibility, npm packages and removal</summary>

- This branch supports DSH 0.2.2 and 0.3 RC. The plugin requires Node.js `^24.9.0 || >=26.13.1`. The DSH 0.3 RC host requires `^24.22.3 || >=26.13.1`. Desktop uses its bundled runtime.
- To use a published version, check `pnpm view dsh-gsv-tts dist-tags engines` before running `dsh plugin --profile desktop add dsh-gsv-tts`. The npm `latest` tag may point to a different version.
- To upgrade, install the new package. To remove it, run `dsh plugin --profile desktop remove dsh-gsv-tts`. For Web, replace `desktop` with `web`.

</details>

## Read aloud

Open **Settings → Voice Settings**. Choose a voice under **Read aloud** and preview it. The [bundled Xiaoxiao sample](docs/images/welcome-zh-cn.mp3?raw=true) checks local playback even when Edge is offline.

<p align="center">
  <img src="docs/images/settings-voice.png" alt="DSH Voice Settings showing Read aloud, the selected voice and reading preferences" width="820">
</p>

The default character is Xijing. You can [choose from five characters](#characters) and keep your preferred voice.

| To listen | What to do |
| --- | --- |
| Hear a reply | Click the speaker button next to the message |
| Hear part of a reply | Select one Chinese character or a passage and choose **Read selection** |
| Listen as DSH writes | Enable **Auto-read assistant replies** and **Read visible sentences while the reply streams**, then save. Speech can start at a natural pause |
| Keep listening to the current reply | Turn off **New replies interrupt current read** and save |
| Replay a sentence | Enable sentence tracking in the player. Highlighting and sentence jumps apply to the next reading |

Automatic reading is off by default. Edge and GSV can start at a natural pause in a long opening sentence and prepare one audio clip ahead. Once a reply is complete, Edge can combine adjacent short sentences to reduce network requests. Stop silences the rest of that reply. When DSH retries or cancels a response, the plugin removes its pending speech from the queue.

<p align="center">
  <img src="docs/images/floating-player.png" alt="Expanded speech player with sentence highlighting, progress, speed, volume, subtitles and downloads" width="420">
</p>
<p align="center"><sub>Expanded player · highlighting, progress, speed, volume and subtitles</sub></p>

## Characters

Open **Settings → Voice Settings → Companions**. Hover over a card to preview the character, then click to save your choice. You can try the poses even when the companion is off.

<p align="center">
  <img src="docs/images/pet-settings.png" alt="Five character cards, Xijing's pose preview and the offline sample in DSH" width="530">
  <img src="docs/images/pet-bubble.png" alt="Gemini Star Cat with a two-line speech bubble during playback" width="262">
</p>

Click **Listen offline** to see the character speak and the bubble turn the page. Each page fits up to two lines and 24 characters, measured in the selected font. Pausing holds the current page. Stopping clears it immediately. Page timing is approximate when the voice provides no timestamps.

| Character | What to look for |
| --- | --- |
| Xijing (default) | A blue whale hoodie, headphones and a microphone, with the original pixel-art outlines |
| Dafeiyu | A navy maid dress and distinct animations for reading, pausing and waving |
| GPT White Dragon | Types during playback, tilts her head on pause and follows the pointer when idle |
| Lady Claude | Nods, blinks and moves her mouth as she reads, naps on pause and waves at the end. Try her curtsy in the preview |
| Gemini Star Cat | Steps in place during playback, thinks on hover and runs when dragged sideways |

Your choice and position stay on this device. Switching characters keeps the current voice and makes no requests to the AI services associated with the characters.

Click the character or timer to expand the player. Drag to reposition it. Near the top edge, the bubble moves below the character. Adjust the character size, bubble colors and text size in the same tab, or turn bubbles off. Click × to stop and hide the character until the next reading or preview. Disable the companion to use the standard player.

**Lady Claude and Gemini Star Cat artwork is for non-commercial use only.** The cover reinterprets the [five characters credited here](README.md#桌宠形象) and is licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). The MIT license applies to the plugin code.

## Voices

- **My voices** lets you add a recording you have permission to use and its exact transcript for local GSV. Preview before saving.
- **Voice Market** is available with every provider. Review the license and select **Sample** to hear the original recording. Installing a voice keeps the current provider. Choose **Sync catalog** to look for new voices or [submit a voice](docs/VOICE_MARKET.md#english).
- **Test with GSV** lets you compare installed voices. Expand **GSV test line**, type a phrase you often read and try it with each preset before selecting a voice for daily reading.
- **Pronunciation lexicon** accepts one rule per line, such as `DSH=DeepSeek`. Set provider-specific readings for names and abbreviations.

Downloading a recording for the first time requires internet access. Try English reference voices in English first. Short interjections, dialects and proper names still benefit from a listening check.

<p align="center">
  <img src="docs/images/voice-center.png" alt="Voices showing Xiaoxiao, preview controls and Voice Market search" width="820">
</p>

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

<p align="center">
  <img src="docs/images/narration-studio.png" alt="Real DSH narration studio interface with the sample player, script editor and voice settings" width="820">
</p>
<p align="center"><sub>Narration studio · sample player, script editor and voice settings</sub></p>

M4B export requires FFmpeg and ffprobe. Reading messages and exporting SRT subtitles work without them.

## Help and development

[Guide and troubleshooting](GUIDE_EN.md) · [Changelog](CHANGELOG_EN.md) · [Publishing and tests](docs/PUBLISHING.md) · [Report an issue](https://github.com/TaoruiLiu19/dsh-gsv/issues)

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm verify && pnpm test
```

MIT License · © 2026 TaoruiLiu19
