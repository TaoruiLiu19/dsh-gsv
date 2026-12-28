# Changelog

All notable changes to dsh-gsv-tts are documented in this file. Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [5.10.0] - Unreleased

- Choose Xijing, Dafeiyu, GPT White Dragon, Lady Claude or Gemini Star Cat in the new Companions tab. Preview actions, listen offline, change the size and reset the position. Preferences stay on this device.
- Show speech bubbles with up to two lines per page, measured in the selected font. Pausing keeps the current page visible. Stopping clears it immediately.
- Retimed Dafeiyu's gestures and White Dragon's wave and typing. Lady Claude now blinks, nods as she reads, waves and curtsies. Star Cat uses a full idle frame and corrected proportions across poses. Offscreen companions pause drawing.
- Load artwork on demand, dispose of the previous character on switch and pause animation when hidden. Both READMEs now use the five-character cover and include artwork credits and terms.

## [5.9.0] - 2026-12-16

- Xijing is now resident inside DSH whenever enabled, showing a ready pose between readings. Click the character or timer to expand the player. Drag to move it and save the position locally. Use × to hide it temporarily until the next reading or preview; Reading preferences let you switch back to the standard player.
- Match the animation to loading, audible playback, pause and completion. Use the standard player when reduced motion is enabled or artwork fails to load.
- Include post-RC fixes for multiline Markdown, streamed clauses, voice revisions, recording integrity and unsaved studio edits.

## [5.9.0-rc.1] - 2026-12-15

- Use a shared blue palette for voice settings, the Voice Market, floating controls and studio. The bundled Whalesong animation appears on the studio shortcut and sample player and respects reduced motion.
- Browse the Voice Market with any provider. Play the source recording, install a voice and switch the reading provider in separate steps. Test a custom line, a short reply or an English greeting with GSV.
- Bind preview and installation to the listed files and license. Retry known public recordings on alternate hosts after connection failures. Recheck cached files and prevent preset name collisions.
- Improve contextual Mandarin readings in the managed GSV engine. Keep single-character responses with the following sentence when possible.
- Let Edge and GSV begin at a natural pause in long opening sentences. Batch short Edge sentences from completed replies and retain rate-limit errors after playback. Fix interruption, quick replays, cancelled connections and concurrent health checks.
- Read a single selected Chinese character. Update the action icons, localize player controls and show progress while preparing a preview.
- Keep the floating player clear of the composer. Highlight the answer text and give the plugin a separate action ID alongside the optional DSH read-aloud extension.
- Preload the next GSV audio stream. Retry silent short words sooner and share overlapping warmups for the same voice. Write UTF-8 logs without speech text by default.

## [5.9.0-beta.9] - 2026-12-15

- Prepare one sentence ahead for live Edge and GSV replies. Stop cancels pending speech for the same turn. A waiting reader can use a short-lived Edge connection before sending any text.
- Start the installed local engine on demand for reading and voice previews. Preserve speaker mixes and noise settings in previews.
- Include a one-click offline speaker check, starter Edge voices and cancellable sequential previews. Avoid switching speakers on transport failures.
- Keep split URLs, code spans, tables and decimal numbers from disrupting streamed sentences.

## [5.9.0-beta.8] - 2026-12-15

- Open Voice Settings on Read aloud. Use Voices to manage presets, the market and pronunciation, and Engines to configure providers.
- Move the narration studio under Extras. Remove the illustrated covers from the interface and documentation, keeping the sample player.

## [5.9.0-beta.7] - 2026-12-15

- Correct the Erii prompt transcript and migrate only matching original market presets. Preserve edited transcripts and audio files.
- Tune sampling and clause boundaries for longer Mandarin passages. Improve two ambiguous readings while retaining the original captions.
- Decode isolated Han characters in Mandarin. Check sample counts of longer Chinese passages and their clauses. Retry unusually short results once, then report an error. Partial omissions or repetitions may still go undetected.
- Download identical verified recordings once and keep independent copies. Retry transient gateway failures and block manifest downgrades.

## [5.9.0-beta.6] - 2026-12-15

- Keep book uploads on the desktop origin. Localize navigation and media URLs without changing manuscript or role data.
- Check for unsaved changes on Escape, panel close and return to DSH. Allow the editor to stay open.
- Reject unknown explicit GSV presets in preview and synthesis. Distinguish the npm default from local preview packages.

## [5.9.0-beta.5] - 2026-12-15

- Fixed the voice-market trust boundary: only voices explicitly marked `trusted` in the bundled manifest install without confirmation; inclusion in the manifest no longer grants trust by itself. The manifest sync keeps review results for unchanged entries and resets added or changed entries to confirmation-required.
- Fixed an unknown voice name in local GSV mode silently falling back to the default voice; it now reports an error.
- Fixed audiobook attachment continuation not verifying the original file; continuing with a different file is now rejected.
- Clarified the source of the community preview Release link in the README.
- Regenerated the architecture diagram for the 5.9.0-beta.4 layout with four voice providers, the audiobook studio, and the local engine.
- Fixed GSV synthesis failures when long sentences or longer prompt audio overflowed the 1024-token static cache; the engine now has a 2048-token cache bucket.
- Fixed the main chat player failing to load absolute plugin audio URLs under the DSH desktop `dsh-app://` origin; playback now uses same-origin relative paths.
- Refreshed the palette of Voice Settings, the narration studio and the mini player: warm paper-white light surfaces, neutral charcoal dark surfaces, less dominant teal and warmer status accents; updated the studio icon color.

## [5.9.0-beta.4] - 2026-12-14

- Open the narration studio in a built-in desktop panel. Escape or the close button dismisses it; the studio's back button returns to DSH. The browser build still opens the page in the same window.
- Start the panel below the desktop title bar so its close button no longer overlaps the window controls.
- Rewrite server-provided audio, download and chapter URLs as same-origin relative URLs, so the `dsh-app://` page is not blocked by CSP or the session cookie.
- Add the voice-plugin and audiobook-plugin wording to the README, npm metadata and the market's plugin page.

## [5.9.0-beta.3] - 2026-12-14

- Batch long-book imports and asynchronous writes. Save a library index on clean shutdown and preview old recordings before removing superseded revisions.
- Preserve active cache readers and support seeking into archived audio at the original clip URL.
- Scale EPUB limits with distinct spine documents, up to 1.5 million structural items per book and 50,000 per document.
- Support Node 24.9 and the matching tools peer for DSH 0.2.2. DSH 0.3 RC retains its own runtime requirements.
- Share model checks across setup and launch. Exit on loss of the host pipe and force-stop unresponsive managed children.

## [5.9.0-beta.2] - 2026-12-14

- Apply per-document and book-wide limits while parsing EPUB markup, including navigation and XML metadata. Excessive structure returns HTTP 413.
- Validate GSV presets for every affected chapter before a pronunciation update. Preserve existing audio on missing or renamed voices and require the assigned preset during synthesis.
- Link to the versioned GitHub tarball and document how to build it from source. Clarify the compatibility of npm 5.7.0.

## [5.9.0-beta.1] - 2026-12-12

- Added DSH 0.3.0-rc.1 support alongside 0.2. Built with TypeScript 7.0.2. Requires Node.js `^24.22.3 || >=26.13.1`.
- Redesigned voice settings, the marketplace and the floating player. Setup checks hardware, model files, ports and service status on demand. DSH handles installation approval.
- Added per-role pace, prompt references, single-character presets and opt-in reading suggestions. GSV shortens long quiet gaps and clears residual decoder state after interruptions.
- Refreshed both guides and the cover. Compare local recordings with and without pronunciation rules. Audition short lines and expressive prompts before rendering. Weights are separate.

## [5.8.1] - 2026-12-12

- Split editing, importing and the library into separate views that retain unsaved text during navigation. Added library search, waveform seeking, larger editor type and theme switching.
- Review short Chinese lines of one to four characters in GSV, with original line numbers and individual audition buttons.
- Allow up to 300 seconds for managed GSV startup and 60 seconds per manual voice warmup request. Show elapsed time while warming up.

## [5.8.0] - 2026-12-12

- Preview a cast, audition the bundled scene, restore the source, download a script or save a scene or book as a draft. The workspace adapts to mobile, desktop and dark mode.
- Support ASCII and full-width pipes and brackets, English speech cues and curly single quotes. Report script errors by original line number.
- Export speaker-labeled chapter SRT captions with pauses on the original timeline.
- Limit transient peaks locally, smooth short utterances and reject near-silent clips.
- Check the packaged file list and load both entry points. Exclude debug maps and two reference clips pending redistribution approval.

## [5.8.0-rc.11]

- Long books reuse cached file sizes and timestamps across lines. File count, byte limits and expiration still apply.
- Listen to the three-voice sample in the README. Moving from clips to the full chapter keeps the current line highlighted and preserves the listening position.
- Pronunciation edits reuse unchanged lines from later chapters. If a repeated line leaves the temporary cache, the renderer recovers it from the chapter in progress.
- Choose **Generate and listen** when pasting text or importing a book. Playback starts with the first clip. Cancel the wait to keep generating in the background.
- The workbench retries progress checks after a brief connection failure. **Reconnect** resumes the same task without resubmitting the book.
- Edge groups more short lines by voice and reuses identical lines in the same batch. Each occurrence keeps its speaker, position and pause.
- Manual and always-on GSV startup prepare the default voice earlier. The workbench can show playback progress while other voices are warming up.

## [5.8.0-rc.10]

- Start a book by pasting text, filling in a sample or importing a file. The workbench shows text and import controls side by side on desktop and gives each line of dialogue its own row on mobile.
- Recognize Chinese speech tags with action beats in pasted passages and uploaded books. A new speaker introducing a quote with a comma no longer takes over the preceding complete sentence.
- Add a character while reviewing a line and reuse the character on later lines. Switch chapters or download an earlier recording with a warning when edits are pending.
- Fix managed GPT-SoVITS installation inside a Git project so it applies and checks the startup optimization patch.

## [5.8.0-rc.9]

- Continue listening from the same passage after correcting a speaker or voice. If the clip at the saved position changed, resume at the beginning of its updated audio.

## [5.8.0-rc.8]

- Local GPT-SoVITS loads both model checkpoints concurrently when CUDA memory permits to reduce cold-start latency.

## [5.8.0-rc.7]

- Book uploads recognize later characters with explicit speech cues and carry each character's assigned voice across chapters.
- Limited voice catalogues prioritize distinct voices for named characters. When voices must be reused, new characters favor voices unused in their current chapter.

## [5.8.0-rc.6]

- A single file upload in the narration workbench queues up to 1,200 chapters. Reopen the book after a restart to continue unfinished chapters and keep completed audio.

## [5.8.0-rc.5]

- Edge narration bounds each request separately. Empty or stalled batches can retry as individual lines after a cooldown, preserving the selected voices and previously rendered audio.
- Automatic Edge casting matches voices to the text language. Explicit cast assignments are preserved.

## [5.8.0-rc.4]

- Upload EPUB, TXT, or Markdown directly in the workbench to cast dialogue and generate an audiobook chapter by chapter. Continue a long book by choosing the same file again while keeping existing chapters and voices.

## [5.8.0-rc.3]

- Paste prose directly into the narration workbench or submit it through the chat tool to generate multi-speaker audio. Quotes without a clear speaker are flagged for review.
- Resolve Chinese dialogue cues that name both the speaker and the listener, or place the speaker after a comma.

## [5.8.0-rc.2]

- Set one to four concurrent custom TTS requests per chapter in Voice Settings. When a later clip finishes first, its request slot can be reused while playback stays in script order.

## [5.8.0-rc.1]

- Narrate prose or a labeled script with a different voice for each character in DSH. Supports GPT-SoVITS, Edge, DeepSeek, and OpenAI-compatible speech services.
- Import TXT, Markdown, or EPUB with voices, aliases, and pronunciation shared across chapters. The workbench supports line previews, corrections, resuming unfinished chapters, and restoring your listening position.
- Download chapters, the original book audio, or an M4B audiobook with chapter markers and the EPUB cover. Book WAVs above 4 GiB use RF64.
- Start local GPT-SoVITS on demand, during speaker analysis, or while prewarming selected voices in the workbench. Reuse reference features and previously rendered clips.

## [5.7.0] - 2026-12-08

### Chinese welcome demo and cancellable streaming inference
- README gains an ~8 s Edge Xiaoxiao Chinese welcome sample
- GSV streaming inference uses a bounded queue: stopping the consumer cancels generation and releases the engine at the end of the current chunk; always-on mode prewarms voice features
- A startup trial synthesis runs once; Voice Settings shows the inference device, CUDA status, trial result, and missing models
- The player shows "Buffering audio…" while a live stream waits for data
- Managed setup builds the Python package from a temporary directory, fixing flat-layout discovery; falls back to the Tsinghua PyPI mirror on connection failures
- Pin ONNX Runtime 1.23.2 for Python 3.10 (1.24.3 ships no cp310 wheels)

## [5.6.0] - 2026-12-07

### Multi-speaker mix and decoder noise scale
- Voice presets accept optional `speakerMix` (`{reference audio path: weight}`) and `noiseScale`; each voice row now has an **Advanced** section (mix as multi-line `path=weight`, noise 0–2)
- Invalid mix weights are filtered and the rest normalized before sending; `noiseScale` is sent only when present and within 0–2
- Python `StreamRequest.noise_scale` is now `Optional[None]` and reaches the engine only when explicitly provided; weights and range are validated server-side
- README documents the advanced voice parameters with a YAML example
- Market-installed voices are no longer read-only: edit the name, reference audio, prompt text and advanced parameters after install; reinstalling the same voice overwrites the edits
## [5.5.0] - 2026-11-26

- Add player speed, volume, sentence navigation, and SRT export. Native DSH capture pauses automatic speech and stops playback.
- Connect OpenAI-compatible speech services through the shared PCM/WAV decoder. Add GSV synthesis speed, provider style instructions, and model SHA-256 manifests.
- Add live sentence reading, audio reuse, DeepSeek auto-read budgets, and first-playback and cancellation metrics.
- Require DSH 0.2.2-rc.1 for authenticated speech, download, and engine-control routes. Keep auto-read queues separate by session.
- Use one launcher for managed GSV. Ask for approval before installing into an isolated Python environment, pin the upstream revision, and bind to loopback.
- Keep the provider and voice fixed for each synthesis job and apply the lexicon once. Stream DeepSeek HTTP PCM as it arrives and cancel the upstream response when playback stops.
- Isolate audio caches by instance, publish complete files atomically, and support byte ranges and expiry.

## [5.4.0] - 2026-11-23

### Catalog-driven providers and engines
- New `src/catalog.ts`: provider descriptors (capabilities, default voice, i18n key, badge) and the GSV engine model list (`s1v3.ckpt` / `s2Gv2ProPlus.pth`)
- Settings renders mode tabs, fields and capabilities from the new `/dsh-gsv-tts/provider/catalog` endpoint instead of hard-coding provider branches; `isCloud`, key fields, local sections and default voice all derive from capabilities
- Route validation, `tts_list_voices` rendering and the provider migration guard read the same catalog; the client keeps a fallback catalog so switching still works if the endpoint is unavailable
- The config `provider` union is now generated from `providerIds()`; an unknown provider is no longer silently treated as gsv, and descriptor fallback looks up by id
- Voice validity (`voiceIdPattern`) and the default voice moved into the catalog: hard-coded Edge/DeepSeek checks became `isValidVoiceId` / `defaultVoiceFor`

### Pronunciation lexicon
- New `lexicon` config (multi-line `word=reading`, `#`/`//` comments) with a settings textarea
- New `src/lexicon.ts`: longest match first, ASCII case-insensitive, single pass without chaining, malformed lines skipped
- Applied after text cleaning and before segmentation, covering `tts_speak`, auto-read, full-audio reads and all three providers
- Per-mode sections (`[edge]` / `[deepseek]` / `[gsv]`) with the more specific scope overriding global; entries after an unknown section are skipped
- New `tts_lexicon_preview` tool and `/dsh-gsv-tts/lexicon/preview` route: text replacement preview only, no synthesis and no cost

### Explainable failures (tts_doctor)
- New `tts_doctor` tool plus `src/doctor.ts`: credential presence and source (plugin settings / Harness credentials / env), engine installed and running, missing models, last failure within 10 minutes, audio cache and lexicon rule count, with actionable hints (never returns a key)
- `/speak` failures and `tts_speak` tool errors record the last failure for diagnosis
- The last failure is persisted to a temp file so it survives a plugin reload, and every synthesis path (`synthesize` / `streamPcm` / full reads) now reports through `TTSService`
- New `deep=true` probe: validates the credential with the free `GET /models` instead of only checking presence
- Local mode now checks prerequisites (Python / gsv-tts-lite / repo) and includes the last 12 engine log lines in the report and hints

## [5.3.0] - 2026-11-14

### Official voices (DeepSeek TTS)
- Third TTS provider `deepseek`: calls `https://api.deepseek.com/v1/tools/tts` with voices `stella` and `tide`; language is auto-detected from the text
- New "Official (DeepSeek)" mode; **zero setup**: resolves the key from the Harness credentials service via `ctx.get('credentials')` using `deepseekApiKeyEnv` (default `DEEPSEEK_API_KEY`) — the same credential as model auth, so no re-pasting
- Optional `deepseekApiKey` overrides it (separate quota); a missing/unavailable credential service falls back to the same-named environment variable, and an empty reference name skips credentials entirely
- The API returns complete WAV audio: the provider extracts 16-bit PCM per request; short text is written as one WAV, while full reads stream to disk with RIFF/data sizes backfilled, so memory does not grow with text length
- Per-segment synthesis reports real duration (derived from sample format) for the progress bar
- "Full audio / download" supports official voices through `synthesizeLong` on `/speak/full`
- **Fix switching lag**: switching to Official Voices in settings took ~1s because the tab awaited a voices request while the health probe was a real 1–4s synthesis, queueing behind it. Now the tab switches locally with zero waiting, official voices come from a built-in list, the Edge list is cached, and health uses a free `GET /models` (measured 110–300ms, no billing)
- Persist `defaultVoice` together with `provider` on switch so a config snapshot refresh cannot reset the dropdown
- Official voices never start or warm up the local engine; a missing key produces an explicit health message instead of a silent failure
- **Not released**: wait for real-device quality / latency / billing checks before choosing a version number

## [5.2.0] - 2026-11-10

### Edge online endpoint
- Edge synthesis now uses `api.msedgeservices.com` via `node-edge-tts`, fixing the old `speech.platform.bing.com` 403 / hanging handshake
- Edge voice list still comes from `edge-tts-universal`; health check is available again

### Full audio / download + read selection
- New "Full" player action: generates a complete WAV for the current reply or selected text, with seek and download; normal read-aloud still streams, so first audio is unchanged
- Read selected text from the chat with a floating "Read selection" button; it uses streaming `/speak` (`text` input)
- `AudioStore` supports HTTP Range / HEAD for seekable complete audio
- Local full audio is streamed straight into a WAV file with no 30 s timeout, so long replies are no longer cut off
- Full-audio generation can be cancelled by stop / closing the page
- Edge full audio now returns a usable `duration` (24 kHz / 48 kbps CBR from bytes) and passes AbortSignal into the in-flight segment

## [5.1.0] - 2026-11-06

### Faster first audio (local GSV)
- **Read-aloud now uses a streaming WAV**: playback starts as soon as the engine emits its first chunk, instead of waiting for the whole reply to be segmented and synthesized; first audio on long replies is much faster (Always-on: faster; Eco: slower on the first use because the model loads)
- **Inference warm-up** after engine start avoids the extra CUDA/lazy-init cost on the first real request
- **New `/warmup` endpoint**: caches speaker/prompt features and runs a short inference; the plugin pre-warms the default voice once the engine is ready
- **New `engineMode` setting**: **Always-on (performance)** auto-starts and pre-warms on plugin load; **Eco (resources first, default)** does not run in the background (same as before). Always-on holds ~0.9 GB VRAM + 0.5 GB RAM
- **Segment sizing**: first segment ≤30 chars, later segments ≤150 chars (JSON/NDJSON fallback path) to avoid the 30 s per-segment timeout
- **Cancellation propagation**: stopping/switching/closing the page aborts the engine request so old work no longer holds the inference lock
- Engine readiness polling reduced from 3 s to 0.5 s; startup wait raised from 90 s to 120 s
- Added `src/wav-stream.ts` (unknown-length WAV header, float32→16-bit PCM) with unit tests
- Fixed mode switching so the voice list is fetched for the requested provider (switching to Edge could previously prefill local voice names)

## [5.0.1] - 2026-10-29

### Voice market submission guide
- Added a bilingual voice market submission guide: [docs/VOICE_MARKET.md](docs/VOICE_MARKET.md) — upload flow, audio requirements, licensing and consent, review and publishing, installation, and FAQ; encourages sharing favorite voices
- README / README_EN now show a Voice Market badge and a submission-guide link at the top; the feature list links to the guide
- npm package now includes `docs/VOICE_MARKET.md`
- Documentation only; no runtime code changes

## [5.0.0] - 2026-10-26

### Adapted to DSH 0.2.1-rc.2 (breaking)
- **Runtime**: `engines.dsh: ^0.2.1-rc.2`; peers moved to `@deepseek-ai/dsh-tools@^0.2.1-rc.2` and `@deepseek-ai/schemastery@^3.18.5`. DSH 0.1.x users should stay on 4.x.
- **Settings service migration**: DSH 0.2 removed `ctx.settings.register()` / `settingsScope` in favor of forms derived from the plugin Config schema:
  - every `Config` field is now `Schema.volatile()`; the settings panel edits them live and the host updates config references **in place without reloading the plugin**;
  - the host reads all values through `snapshotConfig()`, which unwraps volatile references (and still accepts plain objects), so each operation sees the latest values;
  - writes (provider migration, voice-market install/uninstall) now use `ctx.settings.update(entryId, patch)`.
- **Client service migration**: `settingsScope` → `configForms` (`ctx.configForms.get(ns)`); the settings card now handles `loading` / `unavailable` states instead of rendering blank when the host has no settings service.
- **Session reads**: `/speak` now uses `session.snapshotEvents()` (DSH 0.2 no longer guarantees `session.events` / `session.log`).
- **Audio URLs**: `AudioStore` reads `ctx.webServer.getOrigin()` lazily instead of caching `host:port` before the listener binds, and falls back to same-origin relative paths.
- **provider migration**: with no `provider` field, the plugin resolves "voices present → gsv, none → edge" and persists it once after the loader settles (idempotent).
- **Plugin manifest**: `dsh.client.inject` now lists packages that exist in DSH 0.2 (client-modules / locale / ui-slots / ui-settings); the removed `dsh-client-runtime` is gone.
- Added unit coverage for volatile config unwrapping, in-place live updates, and the migration decision; verified with a real DSH 0.2.1 profile boot, settings read/write, and live provider switching.

## [4.1.0] - 2026-08-31

### Edge voice experience polish
- New cloud (Edge) voice preview route `/dsh-gsv-tts/provider/preview`: preview a cloud voice directly from anywhere (only needs the cloud voice id, forces the edge provider) — no longer depends on the current provider/simple mode
- Edge voice display names localized: Chinese voices show their official Chinese names (晓晓/Xiaoxiao, 云希/Yunxi, 云野/Yunye, 晓伊/Xiaoyi…, dialects like 晓北（辽宁）/晓妮（陕西）), mainstream English voices show short names (Aria/Guy/Emma/Sonia), and the rest are truncated from FriendlyName (stripping the "Microsoft … Online" prefix)
- Tests updated accordingly: Chinese/English display-name assertions + FriendlyName truncation coverage

## [4.0.0] - 2026-08-31

### Simple Mode (Edge cloud as a second provider)
- Dual-provider abstraction: `gsv` (local cloning / offline pro mode) + `edge` (Microsoft Edge cloud simple mode), dispatched by `config.provider` via `{kind, listVoices, stream, health}`
- **Migration guard**: existing users (no `provider` in settings) stay on `gsv` — voices unchanged; fresh installs default to `edge`; the choice is persisted
- Edge backed by `edge-tts-universal` (native streaming, automatic token refresh, error recovery, proxy); MP3 chunks pass through with zero transcoding (`audio/mpeg`), reusing AudioStore / segmented progressive playback / pause-download
- Voice list generated from `listVoices` with curated ordering + zh-CN/en filtering (20+ Chinese voices incl. Xiaoxiao/Yunxi/Yunye, plus Aria & friends)
- **Layered health**: library-level error recovery / token refresh absorbs flicker; `health()` = 1-second test synthesis with backoff (≤1 per 60s, 30→60→120s, reset on success)
- Settings panel: mode-switch tabs (Quick / Local Pro) + quality badges (🌐 Cloud / 🖥️ Local·Offline) + provider-aware voice dropdown + cloud health line with downgrade guidance
- New routes `/provider/voices` `/provider/health`; `tts_speak` / `tts_list_voices` dispatch per provider
- `quotaDaily` config field (unlimited by default; guidance copy only; hard counting deferred to 4.x)
- Unit tests wired into CI: migration branches, Edge MP3 passthrough, curated voice filtering, health backoff, TTSService dispatch persistence

## [3.0.0] - 2026-08-30

### Voice Registry one-click install (P2)
- Voice market: bundled offline manifest (`docs/voices.json`) or a custom remote source (`voiceRegistryUrl`, fetched server-side with no-cache)
- Trust rule: trust = shipped with the plugin — only the bundled manifest with `trusted: true` installs without confirmation; **any remote manifest requires two-phase confirmation** (even if it self-reports trusted), and phase 1 downloads nothing
- Three tools `tts_voice_registry` / `tts_voice_install` / `tts_voice_remove` plus same-origin HTTP routes `registry/{list,install,remove}`, sharing one core
- Install: download → sha256 verification → size/extension whitelist → atomic staging under `<installDir>/voices/<id>/` → write back to `Config.voices` (id + source bookkeeping); failures leave no partial files and never touch config
- Read-only managed voices: `source:'registry'` entries are read-only in the panel (uninstall only); removal matches by id, refuses custom voices, and clears a dangling `defaultVoice`
- New "Voice Market" card in the panel: source/trust badge, preview (reuses /preview), two-phase confirmed install, delete-files confirm on uninstall
- Unit tests wired into CI: manifest validation, trust boundaries, atomic writes, uninstall guards, path traversal

## [2.6.0] - 2026-08-29

### Settings panel enhancements (P1-3)
- Per-voice "Preview" button: synthesizes a fixed preview sentence and plays it — **unsaved draft voices can be previewed too**, perfect for ear-based voice picking
- New "Preview all (loop)": synthesizes every voice and loops through them for comparison, with pause/stop; failed voices are reported
- The engine status bar + one-click start/stop at the top of the panel have been available since 2.2.0; unchanged in this release

## [2.5.0] - 2026-08-29

### Read-aloud text cleaning (P0-1)
- Filter Markdown tables (data rows and separator rows); only non-table prose is read
- Length guards with friendly messages: 6000 chars for `tts_speak`, 30000 for read-aloud/auto-read
- Unified empty-text handling: replies containing only code/links/tables now get a clear hint
- Added unit tests (`npm test`, built on node:test, zero new dependencies) for the cleaner and the segmenter

### Progressive segmented playback (P1-1)
- New `TTSService.synthesizeSegments`: splits text into sentences (CJK enders/`、`/English periods, ≤ 800 chars per segment), synthesizes each, 0-gap stitching
- `/dsh-gsv-tts/speak` now returns an ordered URL queue (`segments`); single-URL fields kept for compatibility
- The client player auto-advances on `<audio>` `ended` — long replies start speaking without waiting for full synthesis

### Playback controls (P1-2)
- Pause / Resume / Stop across the whole segment queue (current segment + in-segment position remembered)
- Progress display (elapsed / total + segment index)
- Highlight the message currently being read (pulsing outline)

### Auto-read barge-in (P0-2)
- Auto-read is now "notify → client synthesizes on demand": the server bumps a seq, the client polls for new replies
- New replies interrupt current playback by default; toggleable via the new `interruptOnNew` setting (skip while reading instead of overlapping)

## [2.3.2] - 2026-08-28

- Align the `@deepseek-ai/dsh-tools` peer dependency range (`^0.1.0-rc.6`) with the lockfile
- CI: `pnpm/action-setup` reads the version from the `packageManager` field
- Docs: added CI/npm badges and 2.3.x changelog entries to the READMEs

## [2.3.1] - 2026-08-28

- Completed npm publish metadata (`keywords`, `license`, `repository`, ...) for plugin-marketplace discovery
- Added GitHub Actions CI and a pre-publish manifest check (`npm run verify`)
- Added `docs/PUBLISHING.md`

## [2.3.0] - 2026-08-27

- True-streaming client improvements and engine compatibility patch
- Added engine-install and voice-download guides
- Added UI screenshots
- Bilingual README rewrite with clear npm/GitHub install paths

## [2.2.0] - 2026-08-26

- Voice Settings panel (hot-applied, no restart needed)
- One-click engine switch
- 🔊 read-aloud button (excludes reasoning; clear error when the engine is off)
- In-settings help documentation
- Same-origin audio short links

## [2.1.0] - 2026-08-25

- Same-origin audio served by the DSH web server (no more giant data URLs)
- WAV header/duration calculation fixes
- ASR fallback when `prompt_text` is empty
- `execFileSync` (no shell injection)
- `py -3` support
- Health-check path probing

## [2.0.0] - 2026-08-24

- Initial release: integrates the GSV-TTS-Lite local TTS engine
- Ships four tools: `tts_speak` / `tts_list_voices` / `tts_health_check` / `tts_setup_engine`

[2.6.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.2...v2.5.0
[2.3.2]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.1...v2.3.2
[2.3.1]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/TaoruiLiu19/dsh-gsv/releases/tag/v2.0.0
