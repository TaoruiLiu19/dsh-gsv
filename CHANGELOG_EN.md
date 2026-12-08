# Changelog

All notable changes to dsh-gsv-tts are documented in this file. Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
