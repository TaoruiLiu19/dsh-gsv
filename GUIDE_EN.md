# dsh-gsv-tts Guide

Installation, voice settings, the narration studio, advanced options, and troubleshooting. See the [quick start](README_EN.md) or jump to the [optional studio](#studio).

## Install and upgrade

These instructions cover **5.10.0**. To build from source, run `pnpm install --frozen-lockfile` and `pnpm pack` in the project root. If you already have the archive, go directly to its directory.

```bash
dsh plugin --profile web add "./dsh-gsv-tts-5.10.0.tgz"
```

For Desktop, launch DSH once, wait for the main window, quit completely and replace `web` with `desktop`. Keep the archive in place. Restart DSH and confirm that the plugin is enabled. Upgrades retain your provider settings. Older profiles with presets and no provider selection use GSV.

## Three ways to listen

| What you want | How to do it in DSH |
| --- | --- |
| **Hear the important bit** | Click the speaker to hear a reply. Select a single Chinese character or a passage and choose **Read selection**. |
| **Listen as DSH writes** | In **Settings → Voice Settings → Read aloud**, enable **Auto-read assistant replies** and **Read visible sentences while the reply streams**. Edge and GSV can start at a natural pause in a long first sentence. GSV waits briefly for context after a single Chinese character and reads it on its own when the reply ends. Retries and cancellations remove the associated queued audio. |
| **Follow along or save it for later** | Adjust speed and volume in the floating player. Enable sentence following before the next read to jump between sentences, see highlights, or export SRT subtitles. Generate the full, seekable audio when you want to replay or download it. |

Auto-read is off by default. When enabled, you can choose whether a new reply interrupts current playback. Edge and GSV can highlight the current word or character when alignment data is available.

Open **Voice Settings → Companions**. Hover to preview a character and click a card to [select one](README_EN.md#characters), even when the companion is disabled. Xijing is the default. **Listen offline** plays the bundled Xiaoxiao sample without changing your voice.

Click the character or timer for the full player. Use the round button to pause or resume. Use × to stop and hide the character until the next reading or preview. Drag to move, or focus the character with Tab and use the arrow keys. Home resets the position. Your preferences stay on this device.

- **Display & interaction** lets you adjust the size from 60% to 160% and choose whether to stay visible when idle. Turn off the companion to restore the standard player. System motion settings use the standard player when reduced motion is on. Select **Still** to keep the character visible without animation.
- **Speech bubbles** show up to two lines at a time. Pause to keep your place or stop to clear the text. Page changes follow word timestamps when available, otherwise they use the clip duration. For streams with unknown duration the timing is approximate. Clips without a transcript have no bubble.

<p align="center"><img src="docs/images/floating-player.png" width="380" alt="Floating player showing word highlight, speed and caption controls"></p>

## Choose a voice provider

Switch in **Settings → Voice Settings → Engines → Speech provider**. Each provider remembers its own default voice.

| Provider | Good for | What it needs |
| --- | --- | --- |
| **Edge** · Quick | Hearing your first reply with voices such as Xiaoxiao, Yunxi, or Aria | An internet connection |
| **GSV-TTS-Lite** · Local Pro | Offline synthesis and voice cloning from reference audio you have permission to use | A local engine, model files, and a voice preset |
| **DeepSeek** · Official | Using the official Stella (`stella`) and Tide (`tide`) voices | A DeepSeek API key, which can come from DSH's credentials store. Billed per character. |
| **Custom TTS** | Connecting Kokoro-FastAPI or another OpenAI-compatible speech service | Base URL, model, and voice |

### Set up local speech inside DSH

1. Select **Engines → Local GSV** and click **Run checks**. Review CPU, memory, free space and detectable NVIDIA graphics memory. The running engine reports the inference device.
2. Follow the checks for Git, Python, engine files and models. Paste the installation request into DSH chat and approve the installation there. Copy any missing weights to the listed directory and run checks again.
3. Start the engine and audition your preset under **Voices**. For a separately managed endpoint, switch to the external option and check its connection.

## Playback and reliability

- **First listen.** The Edge voice menu includes starter voices while the wider catalog loads. The offline sample is a bundled recording. Real Edge synthesis needs a network connection.
- **Live replies.** When live reading is enabled and a listener is waiting, Edge can open a short-lived connection while DSH writes. No text is sent until speech is requested. During playback, Edge and GSV can prepare one clip ahead. When a reply is complete and Follow is off, Edge can combine up to three adjacent sentences totaling at most 30 characters. If the service rate-limits playback, the player finishes the current clip, shows the error and stops requesting the remaining text. DeepSeek and custom services wait for playback to finish. Stopping a live reply skips its remaining sentences.

- **Listen while you download.** Concurrent playback and downloads of identical speech can share a synthesis job. Each listener can cancel independently. The upstream task stops when the last listener cancels.
- **Keep your budget across workspaces.** The optional DeepSeek auto-read character limit uses one daily ledger per DSH user directory, shared by its workspaces and profiles. Leave the limit blank for unlimited auto-read or set it to `0` to stop new automatic synthesis. Check the provider's bill for actual charges.
- **Install both voice files together.** The Voice Market enforces transfer limits and verifies SHA-256 during download. It publishes the speaker and prompt files after both pass, and preserves the old voice if saving the new configuration fails.
- **Stop when the plugin closes.** Disabling or hot-reloading the plugin stops playback, cancels pending requests, and removes the player UI. If you enable DSH's optional voice input, recording and transcription pause automatic reading. [DSH voice input guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/experimental/voice-input-bundle/README.md)

## Make it sound right

### Voice Market

Open **Settings → Voice Settings → Voices** with any provider. Search the built-in catalog by name, author, language or license. **Sync catalog** checks for community additions. If that fails, you can continue browsing the loaded entries.

1. **Sample** plays the original recording. Check the author and license before confirming. This action leaves your settings and the GSV engine alone.
2. **Install** verifies both voice files against their SHA-256 digests and keeps your current reading provider. An installed built-in sample can be verified and played from the local copy.
3. **Test with GSV** synthesizes speech using the installed preset. Expand **GSV test line** to compare expressions, Mandarin readings, short answers or English. You can also enter up to 120 characters. A blank field uses an English greeting for HeBang and Mandarin for the other built-in voices. The test line goes only to your configured GSV endpoint and is omitted from saved settings.
4. **Use for reading** selects the preset. If another provider is selected, choose **Switch to GSV and use**. You can keep the files when removing a voice. Reinstallation overwrites local edits to that preset.

The first download requires a network connection. Known public recordings in the built-in catalog may use jsDelivr and GitHub’s contents API after a connection failure. A size or digest error stops the transfer. Custom sources remain on their declared servers.

The managed GSV engine uses phrase-level Mandarin readings for words such as 还款, 数一数, 一行代码 and 重试. Names, very short utterances and cross-language cloning can still sound different from the recording. Test a familiar line and adjust the pronunciation lexicon if needed.

### Advanced voice parameters (local GSV)

In **Voice Settings → Voices → My voices**, click **Advanced** under a voice card. Market-installed voices are editable too; reinstalling the same voice overwrites your changes.

- **Multi-speaker mix `speakerMix`**: one `reference audio path=weight` per line, e.g. `D:/voices/a.wav=0.7`. When non-empty it overrides the reference audio above, blending the timbre of several references; weights are normalized and must be positive.
- **Decoder noise scale `noiseScale`**: 0–2, empty uses the engine default. Lower is steadier; higher adds prosodic variation, and too high can distort.

Mixing changes timbre only; the prompt audio stays single. Very different voices can sound muffled or synthetic, so start with weights around 0.1–0.3.

| Field | Meaning |
| --- | --- |
| `speakerMix` | `{reference audio path: weight}`; overrides `speakerAudioPath` and blends several references (native engine support). |
| `noiseScale` | SoVITS decoder noise scale; it changes sampling randomness, not volume or pitch. |

You can also edit the profile config directly:

```yaml
- id: dsh-gsv-tts
  config:
    voices:
      - name: Soft blend
        speakerAudioPath: D:/voices/a.wav
        promptAudioPath: D:/voices/p.wav
        promptText: transcript of the prompt audio
        speakerMix:
          D:/voices/a.wav: 0.7
          D:/voices/b.wav: 0.3
        noiseScale: 0.45
```

### Pronunciation lexicon
Add one `word=reading` rule per line in **Voice Settings → Voices → Pronunciation lexicon**. Add provider sections to give acronyms, names, or ambiguous words different readings when needed.

```ini
# Global rule
DSH=DeepSeek

[gsv]
GSV=G S V
```

Provider-specific rules override the global rule for the same word, and longer matches take precedence. Use `tts_lexicon_preview` to see the rewritten text before synthesizing anything.

<details>
<summary>Local GSV setup, models, and presets</summary>

1. Install Git and Python 3.10+. Switch to GSV and ask the agent to run `tts_setup_engine`. After you confirm, the installer places a pinned GSV-TTS-Lite 0.4.7 checkout and an isolated Python environment under `installDir`.
2. Place models in `<installDir>/models`. Existing installs can keep their files in `<installDir>/API/models`. Engine logs are in `<installDir>/logs/engine.log`.
3. Install a preset from the Voice Market or enter a name, target reference audio, prompt audio, and matching prompt text. Use permitted audio files that the engine can access.
4. **Always-on** starts the engine with the plugin and prewarms the default voice. **Eco** starts the installed local engine when reading, testing, narrating or warming up a voice requires it. External services run independently. Cached audio can play with the engine off.

Voice Settings shows the inference device, trial result, and missing model files. The installer checks synthesis with a sample. On regular startup the engine loads the default weights and reports the result of its first synthesis. Always-on mode prepares the default voice features in advance. After playback is cancelled, the engine releases the model when the current inference chunk finishes.

If the engine reports a PyTorch build without CUDA on Windows with an NVIDIA GPU, stop the engine and use Python from `<installDir>\.venv\Scripts\python.exe` to install the CUDA builds of PyTorch 2.10.0 and TorchAudio 2.10.0 for your driver. Start the engine again and check the reported inference device. [Official PyTorch installation commands](https://pytorch.org/get-started/previous-versions/#v2100)

Point `gsvModelManifest` to a trusted JSON manifest such as `{"version":"model release","files":{"s1v3.ckpt":"expected SHA-256"}}`. Include the hashes for both default GPT and SoVITS weights. With a manifest configured, the managed launcher verifies the model files before starting.

For a self-managed engine, install the dependencies in your virtual environment, start the service, and set `apiUrl` in Voice Settings.

```bash
python -m pip install -c scripts/gsv-constraints.txt -r scripts/gsv-requirements.txt
python scripts/dsh_stream_api.py -p 9880 --models_dir "/absolute/path/to/models"
```

</details>

<details>
<summary>DeepSeek credentials, custom endpoints, and settings</summary>

- **DeepSeek credentials.** A key entered in the plugin takes precedence, followed by the DSH credential or environment variable referenced by `DEEPSEEK_API_KEY`. If the default reference finds no key, newer DSH hosts that support account authorization can reuse the DeepSeek sign-in. Older DSH hosts use an API key. Set `DEEPSEEK_BASE_URL` to choose a speech server. DSH checks whether the account can authorize that destination.
- **Custom TTS.** For Kokoro-FastAPI, use Base URL `http://127.0.0.1:8880/v1` and model `kokoro`. The narration workspace and `tts_list_voices` can read the service's `/audio/voices` catalogue. For Mandarin characters, try `zm_yunxi` (male) and `zf_xiaoxiao` (female). For speech-only services, enter the voice IDs manually. The response can be 24 kHz PCM, mono 16-bit WAV, or MP3. For authentication, enter a DSH credential reference. Voice and pause instructions depend on the connected service.
- **Cache and usage.** Audio URLs are served on authenticated, same-origin DSH routes. The instance cache retains files for up to 24 hours, within 200 files and 256 MiB. Voice Settings shows first-audio latency, cache hits, and failures. DeepSeek's usage ledger lives at `gsv-tts/speech-usage.sqlite` in the DSH user directory.
- **Saving settings.** Voice Settings can save changes while DSH is running. Profile overrides live in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. The default DSH user directory is `~/.dsh`. See `src/index.ts` in the source tree for the configuration schema.

| Setting | What it controls |
| --- | --- |
| `autoPlay` · `liveReply` · `interruptOnNew` | Auto-read, sentence playback while a reply streams, and interruption when a new reply arrives. Defaults are `false`, `false`, and `true`. |
| `engineMode` · `apiUrl` · `installDir` | Defaults to Eco mode, `http://localhost:9880`, and the `./GSV-TTS-Lite` installation directory. |
| `gsvSpeed` · `timeout` | GSV synthesis speed defaults to `1`. The standard request timeout defaults to `30000` milliseconds. |
| `customNarrationConcurrency` | Concurrent custom TTS requests per chapter. The default is `2`. Choose `1`–`4` in Voice Settings based on how many requests the service can process at once. |
| `voiceRegistryUrl` | Defaults to the Voice Market manifest. Leave it blank to load only the bundled manifest. |


</details>

<a id="studio"></a>

## Extras · Narration studio

Open **Voice Settings → Extras → Narration studio**.

Use **创作台** to edit a scene, **整书导入** to import a book, and **作品库** to search your saved work. Switching views keeps the current text. Save a draft before leaving the page.

Play the bundled **渡口** Edge sample without starting a synthesis engine. Drag the waveform to seek. Select **填入示例 → 预览分角** to review the script and voices before rendering. Preview creates no book or audio. Custom providers may be queried for available voices.

- Edit speakers and audition lines, restore the original text with **恢复原文**, or download a TXT script. Use **存草稿** to save a passage or book for later.
- Mix `Name｜line`, `Name | line`, `[Name] line` and `【Name】line` in a script. Each nonblank row needs a speaker. A pasted chapter supports up to 30,000 characters and 20 roles.
- After rendering, **角色字幕 SRT** exports speaker-labeled captions timed to the original chapter audio, including pauses between speakers. Each cue corresponds to one synthesis segment.

### Direct a local GSV performance

| Goal | Try this in the studio |
| --- | --- |
| Review a single syllable | Use **检查短句** for lines with one to four Chinese characters. Under **语气**, select **单字音色** to substitute a complete voice preset on single-character lines. Try a second recording of the same speaker first. |
| Fix a word | Open **发音词典** and review suggested readings. Click to add a rule, audition the line, then save. Captions and source text retain their original spelling. |
| Shape delivery | Select natural, gentle, lively or measured pace for each role. Borrow a prompt recording and matching transcript from another preset for expressive variations. |
| Trim long gaps | Chapter rendering shortens unusually long internal silences while preserving marked pauses and the chosen gap between speakers. |

Compare two local GSV renders of “重庆的银行行长说，这是一条很长很长的路。” [Original audio](docs/images/reading-before.wav?raw=true) · [With dictionary](docs/images/reading-after.wav?raw=true). Listen for the pronunciation of 长. Results depend on the recording and model.

Cloud synthesis and previews send text to the selected service. Use a configured local GSV engine for private material. Reference recordings are separate downloads. Check usage rights for each voice before use or redistribution.

Open **Voice Settings → Extras → Narration studio**, paste a passage with quoted dialogue, and select **生成并收听** (Generate and listen). Playback starts as soon as the first clip is ready. To listen later, select **生成** (Generate) or cancel the wait while the book continues to render. You can also paste a script with one `Speaker｜line` per row.

If your browser blocks autoplay, press play in the audio controls. The workbench retries progress checks after a connection failure. If the connection stays down, select **重新连接** (Reconnect) to check the same task without submitting it again.

For a configured local GSV voice, preview the cast, then open the short-line filter to audition lines of one to four Chinese characters. Single syllables and interjections can sound different across references. Try another voice or adjust the pronunciation dictionary. The managed engine can take up to five minutes to start. A voice warmup request can take up to 60 seconds and can be cancelled.

Select **填入示例** (Fill in sample) in the empty editor, choose Edge and select **仅生成**. The sample begins with `男生开口：“船快到了。”女生反问，“你确定吗？”`. The workbench assigns distinct voices to the boy, the girl and the narrator. For dialogue without a name, open **校对台词** (Review dialogue) and choose **新增角色** (Add character) beside the line. You can reuse that character on later lines. Select **生成** to update the chapter. The workbench warns you before switching chapters or downloading an earlier recording while edits are pending.

In chat, ask DSH to read a passage in novel mode with separate voices for the narrator and characters. Select **开始收听** (Start listening) in the result to open the workspace and play as soon as the first clip is ready.

For passages with paired quotation marks, the assistant labels each quoted speaker in order. The plugin can use a speech tag between two quoted phrases to check both speakers and resolve known aliases. The narrator reads the text outside quotes and clearly identified text on signs. The workspace lists dialogue with an uncertain speaker so you can assign each line individually. For unquoted dialogue, the assistant can mark speaker changes with short excerpts. The plugin takes the words directly from the current chat and builds an editable script.

To generate several chapters at once, paste the text into DSH with each chapter heading on its own line and ask for an audiobook. The plugin validates each batch before queuing its chapters in order. Submit up to 40 chapters at a time, with up to 30,000 characters per chapter. For an attachment submitted in batches, DSH saves the chapter position and reuses the cast and voices when you continue the same book. The workspace shows the queue and lets you stop the whole book or resume unfinished chapters.

In the workbench, choose an `.epub`, `.txt`, `.md`, or `.markdown` file under **整书导入** (Import a book) and select **生成并收听** (Generate and listen) or **仅生成** (Generate only). The workbench imports the chapter markers, assigns dialogue from speech cues, and queues up to 1,200 chapters in reading order. After restarting the app, reopen the book and select **继续未完成章节** (Continue unfinished chapters) to resume with completed chapters intact. For books over 1,200 chapters, select the same file to import the rest.

You can also attach the file in DSH and ask the assistant to review dialogue attribution. Text files can be up to 8 MiB and use UTF-8, UTF-16 with a BOM, or GB18030. Unencrypted EPUB files can be up to 24 MiB and use the book's reading order and EPUB 2 or EPUB 3 navigation. Long chapters are divided into shorter sections in the original order.

EPUB parsing limits structural items such as nodes and attributes to 50,000 per document and 500,000 per book plus 1,000 per additional distinct spine document, up to 1,500,000 total, with up to 256 attributes per tag. Simplify the markup or split the book if it exceeds these limits.

The studio assigns roles and saves chapters in batches. A clean shutdown saves a library index. The first open after an upgrade or interrupted session rebuilds a missing index in batches. Archived audio supports seeking when the temporary clip cache rolls over.

In the library, select “检查可清理的旧版本” to preview the count and disk space. Confirmation permanently deletes completed revisions over 30 days old that have a newer completed recording for the same chapter. Current chapters, drafts, bookmarked versions and versions accessed within the last hour are retained. Links to deleted versions expire.

Managed GSV workers launched by this version exit when the host pipe closes. A shutdown timeout triggers a forced stop of the managed child only. Stop older or independently launched services from their original launcher. Setup and startup both require nonempty model files. A configured manifest adds SHA-256 verification.

When dialogue uses quotation marks, ask DSH to find the characters from the speech tags and generate the book. The assistant can check candidate names against short excerpts and submit the book in the same request without a cast list from you. The plugin can label and queue up to 300 chapters in one submission and flags unresolved quotes for review. For longer books, the assistant can continue with the same attachment at the next chapter. Ask the assistant to review chapters individually when dialogue is unquoted or frequently has no speech tags.

For paired quotation marks, the assistant can read dialogue with nearby context and request the full chapter when it needs more detail. Speech tags immediately before or after a quote can correct an assignment using character names from any chapter in the batch. They include Chinese and English tags such as `Alice said, “Wait.”` and `“I’ll stay,” replied Ben.` In `“Come in,” Alice said, “and close the door.”`, Alice reads both quotes and the narrator reads the tag. You can edit the speaker directly in the workspace. Synthesis uses the complete chapter text from the attachment.

Ask DSH to prepare a draft for review if you want to check speakers and voices before synthesis. The workspace saves your current draft when you switch chapters. When you are ready, start synthesis from the workspace or tell DSH to generate the saved drafts.

Find chapters by number or title in the workspace, or filter by generation status. The workspace can play the next chapter automatically and wait for its first clip while it is being generated. DSH saves your chapter and timestamp on this device when you pause or leave. After a speaker or voice correction, the bookmark follows the passage. A regenerated clip plays from its beginning. If a text edit prevents matching the passage, playback starts at the beginning of the chapter.

For an Edge book submitted in one batch, the plugin can include same-voice lines from nearby chapters in a synthesis request. The opening keeps priority. Later chapters reuse the clips, and the current chapter is synthesized on its own if the combined audio cannot be split reliably.

In the narration workspace, change a character's voice or correct the speaker on an individual line. When only the speaker changes, regeneration keeps existing clip boundaries where possible so adjacent clips can be reused. A clip containing multiple lines is split at any new speaker change. Save the next chapter with the same cast, reopen saved work from **作品库** (Library), and download a completed chapter or combine several chapters into one audio file.

Open **校对台词** (Review lines) to view unconfirmed lines, dialogue, or the complete script. Search by text or character name, then choose a speaker on the matching line. Generate again to update the chapter, or save the draft for further review.

Select **校对当前段** (Review current clip) next to the player to pause and jump to the lines in that clip. If the clip combines multiple lines, the workspace marks them together. Jumping to a line uses the audio already generated. After correcting a speaker or voice and generating the update, select **继续收听** (Continue listening) to return to the same passage.

For multi-chapter books, use **待确认对白** (Unconfirmed dialogue) in the chapter filter to find chapters with unresolved speakers. The review panel links to the next chapter needing review and saves the current draft before opening it.

Select **试听台词** (Preview a line) next to a character to hear a short excerpt. In **校对台词** (Review lines), select **试听此行** (Preview this line) to hear the selected line. For long lines, the preview plays the opening excerpt. Previews use any unsaved speaker and voice changes. The workspace reuses an identical clip when available and uses the selected speech provider when it needs to synthesize audio.

Open **本书发音词典** (Book pronunciation dictionary) and enter one `word=pronunciation` rule per line. Previews use the rules you are editing. Saving the draft makes the dictionary available to later chapters. On a completed chapter, select **应用读音到全书** (Apply pronunciation to the book) to regenerate only affected clips and chapters. The script, cast, and global dictionary stay intact. Book rules take precedence over global rules for the same term.

Before a book-wide pronunciation update, GSV checks the presets used by affected chapters. A renamed or missing preset stops the update and preserves existing chapters and audio. Restore the preset or reassign the voice before retrying.

Set **备用音色** (Fallback voice) to give characters without a cast assignment the same voice. The workspace lists those characters so you can assign individual voices later. Leave the fallback blank to let the plugin choose different voices where available and retain existing assignments across chapters. Script labels such as `male voice` or `Irene (female)` take priority when matching voices. To label a GSV preset, add `(male)` or `(female)` to its name. Custom TTS also prefers voices that match the text's language when the service provides a catalogue.

To recast a character throughout a book, edit their voice in a completed chapter and select **将音色修改应用到全书** (Apply voice changes to the whole book). The workspace updates generated chapters that use the same speech provider and reuses the audio for the other characters.

Select **M4B 有声书** (M4B audiobook) in the book export controls to keep the book title, chapter names, and navigation points in the file. EPUB imports use the embedded book title when available, and text imports default to the filename. You can also specify a book title in DSH. FFmpeg on the machine's PATH encodes existing WAV chapters from different providers, resamples them when needed, and leaves room for peaks to reduce clipping after compression. Export takes place locally without making synthesis requests.

The workspace saves the embedded JPEG or PNG cover declared by an EPUB 2 or EPUB 3 book and includes it in the M4B export. Covers can be up to 4 MiB and 16 megapixels. Audio export still works when a cover is missing, protected, or damaged.

The workspace retains the three most recently encoded M4B files. After restarting DSH, downloading the same chapters at the same speed uses the saved file. Restarting an interrupted export uses the chapters already generated.

The playback controls offer speeds between 0.5× and 2× and keep the selected speed across chapters. M4B export uses that speed while preserving pitch and chapter markers. The original audio option keeps the synthesis speed.

Original audio downloads stream directly from the saved chapters and support byte ranges. Books exceeding the 4 GiB limit of standard WAV automatically use RF64 with the same `.wav` extension. For players without RF64 support, choose M4B or download the chapters individually.

In a different DSH chat, send the previous chapter's task ID or workspace link with the next passage. New chapters use the book's latest voices and character aliases. Saved character names also help verify explicit speech tags in the new text.

Each novel uses one provider. Choose Edge voices, local GSV presets, official DeepSeek voices (`stella` and `tide`), or voice IDs supported by your custom endpoint. New novels export WAV. Existing Edge MP3 novels can still play and accept new chapters.

New novels balance speech levels and shorten long silences at the edges of clips. Custom voices use 24 kHz audio for playback and export, including MP3 decoded locally.

If the provider returns digital silence for a spoken line, the workspace reports the affected speaker and clip. You can preview the audio already generated and reuse successful clips when retrying.

When pasting a script, pick voices from the current provider before generating. WAV projects can add 250, 350, or 500 ms of silence at speaker changes during both playback and export. Changing only the pause can reuse existing speech clips.

When you ask the assistant to generate with local GSV immediately, it can start the engine while reading the attachment or looking up voices, overlapping startup with speaker analysis. You can also use the voice warmup button in the workspace to prepare reference audio while editing the script. You can cancel warmup or begin synthesis while it runs. The managed GSV engine keeps recent reference features in `cache/reference-features` under the installation directory so it can reuse them after a restart. Updates to the reference audio, prompt text, or models cause the features to be recomputed.

The workspace saves audio as each clip finishes. After a failure, a stop, or an app exit, reopen the book to play or download the saved audio. Retry the chapter or resume unfinished chapters to reuse the saved clips.

Book downloads stream from completed chapters without duplicating the audio in the temporary cache. If a book exceeds the WAV size limit, download it by chapter.

## Troubleshooting

| Symptom | What to check first |
| --- | --- |
| The read-aloud button is missing | Check that the plugin is enabled in the active profile and the DSH version meets the requirement. |
| Edge is silent | Check the cloud status in Voice Settings → Engines and confirm you are online. Edge can throttle requests. |
| The GSV engine is offline or reports missing models | Ask the agent to run `tts_doctor` for engine status, model paths, and the most recent failure. |
| DeepSeek reports an invalid credential | Check the saved API key and ask the agent to run `tts_doctor` with `deep=true` to verify it. |

<details>
<summary>Agent tools</summary>

| Tool | What it does |
| --- | --- |
| `tts_speak` · `tts_list_voices` | Synthesize text and return an audio URL, or list voices for the current provider. |
| `tts_doctor` · `tts_health_check` | Diagnose credentials, engine setup, models, and recent failures, or quickly check the current provider. |
| `tts_setup_engine` | Install local GSV-TTS-Lite after confirmation. |
| `tts_voice_registry` · `tts_voice_install` · `tts_voice_remove` | Browse, install, or remove market voices. |
| `tts_lexicon_preview` | Preview how the lexicon rewrites text. |

</details>

## Contribute

Have a voice to share? The Voice Market accepts submissions. For installation or playback issues, include the DSH version, provider, and steps to reproduce. If you enjoy using the plugin, a GitHub star is welcome. [Voice submission guide](docs/VOICE_MARKET.md) · [Open an issue](https://github.com/TaoruiLiu19/dsh-gsv/issues)

<details>
<summary>Local build and release verification</summary>

```bash
pnpm install
pnpm clean
pnpm build
pnpm verify
pnpm test
pnpm test:release
```

The host plugin is built with TypeScript 7.0.2 and Node 24 types. Browser source lives in `client/`, and build output goes to `lib/`. The release test installs the packed tarball in an isolated profile of real DSH and exercises the client bundle, voice switching, streaming, and downloads with a simulated speech service. [Publishing guide](docs/PUBLISHING.md)

The UI and agent tools share the same synthesis service.

```mermaid
flowchart TD
    UI["DSH UI · manual / automatic read-aloud"] --> TTS["Plugin synthesis service"]
    Tools["DSH agent · tts_speak"] --> TTS
    TTS --> Providers["Edge · local GSV · DeepSeek · custom TTS"]
    TTS --> Audio["Authenticated DSH audio URL"]
```

</details>

[Changelog](CHANGELOG_EN.md) · [Awesome DSH Plugin](https://awesome-dsh-plugin.com/p/TaoruiLiu19/dsh-gsv/) · [DSH Insights](https://dsh-insights.com/p/TaoruiLiu19/dsh-gsv/) · [MIT license](LICENSE) · © 2026 TaoruiLiu19
