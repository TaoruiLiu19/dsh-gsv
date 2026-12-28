import { closeSync, createReadStream, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TextCleaner, MAX_TEXT_LENGTH, MAX_SEGMENTED_TEXT_LENGTH, SEGMENT_MAX_CHARS, FIRST_SEGMENT_MAX_CHARS } from './text-cleaner.js';
import { speechSentences, splitIntoSegments } from './segmenter.js';
import { float32ToInt16, wavHeader } from './wav-stream.js';
import { decodeEdgeNarration, edgeNarrationCuts } from './edge-narration-audio.js';
import { requireNarrationPreset } from './narration-delivery.js';
import { hasNarrationSignal, masterNarrationPcm, MAX_NARRATION_PCM_BYTES, shortenGsvPauses } from './narration-pcm.js';
import { GsvProvider, gsvReading } from './providers/gsv.js';
import { EdgeProvider } from './providers/edge.js';
import { buildWav16, DeepseekProvider, parseWav } from './providers/deepseek.js';
import { CustomSpeechProvider } from './providers/custom.js';
import type { SpeechStats } from './speech-stats.js';
import { SharedWork, waitWithSignal } from './shared-work.js';
import { defaultVoiceFor, isValidVoiceId } from './catalog.js';
import { applyLexicon, parseLexicon } from './lexicon.js';
import type { CredentialFacts } from './doctor.js';
import { MAX_AUDIO_BYTES, type AudioStore } from './audio-store.js';
import type {
  Config, ProviderChunk, ProviderHealth, ProviderKind, SynthesizeResult,
  SpeechCue, SynthesizeSegmentsResult, TTSProvider, VoiceInfo, VoicePreset,
} from './types.js';
import type { VoiceManager } from './voice-manager.js';

export interface SpeechJob {
  config: Config;
  text: string;
  voice: VoicePreset | string;
  automatic?: boolean;
  followText?: boolean;
  strictVoice?: boolean;
  forceMandarin?: boolean;
  masterNarration?: boolean;
  openingNarration?: boolean;
}

type NarrationReuse = (name: string) => Promise<{ data: Buffer; duration: number } | undefined>;
type NarrationClip = SynthesizeResult & { duration: number };
interface NarrationClipOptions {
  reuse?: NarrationReuse;
  masterAudio?: boolean;
  opening?: boolean;
}

export interface NarrationLookahead {
  text: string;
  wanted(): boolean;
}

class EdgeNarrationRateLimitError extends Error {}
class EdgeNarrationNoAudioError extends Error {}
const EDGE_NARRATION_REQUEST_GAP = 650;
const EDGE_NARRATION_RECOVERY_MS = 15_000;
const EDGE_NARRATION_TRANSIENT_RECOVERY_MS = 6_000;
const EDGE_NARRATION_TRANSPORT_ERROR = /timed?\s*out|WebSocket closed before|socket hang up|\b(?:ECONNRESET|ETIMEDOUT)\b/iu;
const SPOKEN_TEXT = /[\p{L}\p{N}]/u;
const SILENT_NARRATION = '语音端返回了静音，请重试本章';

interface CompleteAudio {
  audioUrl: string;
  duration: number;
  bytes: number;
  parts: number;
}

type PcmSource = (signal: AbortSignal) => AsyncIterable<{ sampleRate: number; data: Buffer }>;

interface WavProgress {
  file: string;
  sampleRate: number;
  bytes: number;
  change: ReturnType<typeof changeSignal>;
  state: 'running' | 'complete' | 'failed';
  error?: unknown;
}

function changeSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function notify(progress: WavProgress): void {
  const previous = progress.change;
  progress.change = changeSignal();
  previous.resolve();
}

export class TTSService {
  private readonly edgeNarrationActive = new Map<string, Promise<void>>();
  private readonly edgeNarrationOpenings = new Set<Promise<void>>();
  private edgeNarrationNextStart = 0;
  private edgeNarrationRetryAt = 0;
  private edgeNarrationRecoveryUntil = 0;
  private readonly gsv: GsvProvider;
  private readonly edge: EdgeProvider;
  private readonly deepseek: DeepseekProvider;
  private readonly custom: CustomSpeechProvider;
  private readonly saved = new Map<string, CompleteAudio & { cues?: SpeechCue[] }>();
  private readonly partsInFlight = new Map<string, SharedWork<SynthesizeResult>>();
  private readonly mp3InFlight = new Map<string, SharedWork<CompleteAudio>>();
  private readonly wavInFlight = new Map<string, { work: SharedWork<CompleteAudio>; progress: WavProgress }>();

  constructor(
    private readonly getConfig: () => Config,
    private readonly audioStore: AudioStore,
    private readonly opts: {
      voiceManager?: VoiceManager;
      gsv?: GsvProvider;
      edge?: EdgeProvider;
      deepseek?: DeepseekProvider;
      custom?: CustomSpeechProvider;
      stats?: SpeechStats;
      onFailure?: (error: unknown) => void;
    } = {},
  ) {
    this.gsv = opts.gsv ?? new GsvProvider({ getConfig, voiceManager: opts.voiceManager });
    this.edge = opts.edge ?? new EdgeProvider();
    this.deepseek = opts.deepseek ?? new DeepseekProvider({ getConfig });
    this.custom = opts.custom ?? new CustomSpeechProvider(getConfig);
  }

  private provider(kind = this.getConfig().provider): TTSProvider {
    if (kind === 'edge') return this.edge;
    if (kind === 'deepseek') return this.deepseek;
    if (kind === 'custom') return this.custom;
    return this.gsv;
  }

  prepareLiveEdge(signal: AbortSignal) {
    this.edge.prepareLive?.(signal);
  }

  listVoices(kind?: ProviderKind): Promise<VoiceInfo[]> {
    return this.provider(kind).listVoices();
  }

  discoverCustomVoices(config: Config, signal: AbortSignal) {
    return this.custom.discoverVoices(config, signal);
  }

  health(kind?: ProviderKind): Promise<ProviderHealth> {
    return this.provider(kind).health();
  }

  async checkCredential(kind?: ProviderKind): Promise<{ ok: boolean; message?: string }> {
    return this.provider(kind).kind === 'deepseek' ? this.deepseek.checkCredential() : { ok: true };
  }

  async describeCredential(kind?: ProviderKind): Promise<CredentialFacts> {
    return this.provider(kind).kind === 'deepseek'
      ? this.deepseek.describeCredential()
      : { configured: false, source: 'none' };
  }

  warmupVoice(preset: VoicePreset): Promise<boolean> {
    return this.gsv.warmup(preset);
  }

  async warmupCompanion(voice: string, config: Config, signal: AbortSignal): Promise<boolean> {
    const job = this.prepareJob('汐鲸准备好啦。', voice || undefined, 'gsv', 32, config);
    if (typeof job.voice === 'string') return false;
    if (!await this.gsv.warmup(job.voice, { config: job.config, signal, timeoutMs: 60_000, startEngine: true })) return false;
    // Reference features alone leave the first decode inside the live reply's
    // eight-second deadline. Exercise it once without touching playback or the WAV cache.
    const active = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    let received = false;
    for await (const chunk of this.pcm(job, active)) {
      if (chunk.data.length > 0) received = true;
    }
    return received;
  }

  async warmupNarrationVoices(voices: readonly VoicePreset[], config: Config, signal: AbortSignal) {
    const results: { voice: string; ok: boolean; elapsedMs: number }[] = [];
    for (const voice of voices) {
      signal.throwIfAborted();
      const start = Date.now();
      // An uncached reference loads the feature encoders even when the HTTP server is ready.
      const ok = await this.gsv.warmup(voice, { config, signal, timeoutMs: 60_000, startEngine: true });
      results.push({ voice: voice.name, ok, elapsedMs: Date.now() - start });
    }
    return results;
  }

  private prepareText(text: string, config: Config, limit: number): string {
    const cleaned = applyLexicon(TextCleaner.clean(text), parseLexicon(config.lexicon ?? ''), config.provider);
    if (!cleaned.trim()) throw new Error('文本清洗后为空，无法合成');
    if (cleaned.length > limit) throw new Error(`文本过长（${cleaned.length} 字符，上限 ${limit}），请分段朗读`);
    return cleaned;
  }

  prepareJob(
    text: string,
    voice?: VoicePreset | string,
    kind?: ProviderKind,
    limit = MAX_SEGMENTED_TEXT_LENGTH,
    snapshot = this.getConfig(),
  ): SpeechJob {
    const config = { ...snapshot };
    config.provider = kind ?? config.provider ?? 'gsv';
    if (kind && kind !== snapshot.provider) config.defaultVoice = config.voiceByProvider?.[kind] ?? '';
    const cleaned = this.prepareText(text, config, limit);
    if (config.provider === 'gsv') {
      const preset = typeof voice === 'object' ? voice
        : typeof voice === 'string' && voice.trim() ? requireNarrationPreset(config, voice, '语音合成')
        : config.voices?.find(entry => entry.name === config.defaultVoice) ?? config.voices?.[0];
      if (!preset) throw new Error('未指定音色预设');
      return { config, text: cleaned, voice: { ...preset } };
    }
    if (typeof voice === 'object') {
      const mode = config.provider === 'deepseek' ? 'DeepSeek 官方语音模式'
        : config.provider === 'custom' ? '自定义语音' : 'Edge（云端简单）模式';
      throw new Error(`${mode}不支持本地音色预设`);
    }
    const requested = voice || config.defaultVoice;
    const id = isValidVoiceId(config.provider, requested)
      ? requested.trim()
      : defaultVoiceFor(config.provider) || 'zh-CN-XiaoxiaoNeural';
    return { config, text: cleaned, voice: id };
  }

  private report(error: unknown, signal?: AbortSignal): void {
    if (signal?.aborted) return;
    try { this.opts.onFailure?.(error); } catch { /* 诊断不应覆盖合成错误 */ }
  }

  async synthesize(text: string, voice?: VoicePreset | string, signal?: AbortSignal, kind?: ProviderKind): Promise<SynthesizeResult> {
    try {
      const job = this.prepareJob(text, voice, kind, MAX_TEXT_LENGTH);
      return await this.synthesizePart(job, job.text, signal);
    } catch (error) {
      this.report(error, signal);
      throw error;
    }
  }

  async synthesizeCompanion(text: string, voice: string, config: Config, validateReading: (text: string) => void,
    signal: AbortSignal) {
    const job = this.prepareJob(text, voice || undefined, 'gsv', MAX_TEXT_LENGTH, config);
    validateReading(gsvReading(job.text, job.config.lexicon));
    // The overlay owns a single short-lived clip. Avoid blocking its heartbeat
    // with a synchronous file publish, then reading the same WAV back.
    const pieces: Buffer[] = [];
    let size = 0, rate = 0;
    for await (const chunk of this.pcm(job, signal)) {
      rate = chunk.sampleRate;
      size += chunk.data.length;
      if (!Number.isInteger(rate) || rate < 8000 || rate > 192000 || size + 44 > 8 * 1024 * 1024 || size > rate * 2 * 30) {
        throw new Error('直播短句音频格式或长度无效');
      }
      pieces.push(chunk.data);
    }
    signal.throwIfAborted();
    if (!size) throw new Error('未收到任何音频数据');
    return { bytes: buildWav16(Buffer.concat(pieces, size), rate), duration: size / (2 * rate) };
  }

  async synthesizeNarrationPart(text: string, voice: string, config: Config, signal: AbortSignal,
    { reuse, masterAudio, opening }: NarrationClipOptions = {}) {
    // Validate the assigned role even if it is empty, before looking up cached audio.
    const selected = config.provider === 'gsv' ? requireNarrationPreset(config, voice) : voice;
    const job = { ...this.prepareJob(text, selected, undefined, MAX_TEXT_LENGTH, config), strictVoice: true,
      masterNarration: masterAudio, openingNarration: opening };
    if (reuse) await this.restoreNarrationPart(this.cacheName(job, job.text, 'narration-part'), job.text, signal, reuse);
    const part = await this.synthesizePart(job, job.text, signal).catch(error => {
      if (config.provider !== 'gsv' || signal.aborted || !/no valid segments/u.test(String(error))
        || !/\p{Script=Han}/u.test(job.text) || /[^\p{Script=Han}\p{P}\p{Z}\p{N}]/u.test(job.text)) throw error;
      return this.synthesizePart({ ...job, forceMandarin: true }, job.text, signal);
    });
    return { ...part, duration: this.saved.get(part.filename)?.duration ?? part.audioLen };
  }

  private async restoreNarrationPart(name: string, text: string, signal: AbortSignal, reuse: NarrationReuse) {
    if (this.saved.has(name) && this.audioStore.has(name)) return;
    const archived = await reuse(name);
    signal.throwIfAborted();
    if (!archived) return;
    if (name.endsWith('.wav') && SPOKEN_TEXT.test(text)) {
      const wav = parseWav(archived.data);
      if (!wav || !hasNarrationSignal(wav.data)) return;
    }
    this.saveNarrationAudio(name, archived.data, archived.duration);
  }

  private saveNarrationAudio(name: string, data: Buffer, duration: number) {
    const saved = this.audioStore.saveRaw(name, data);
    this.remember(name, { audioUrl: saved.url, bytes: data.length, duration, parts: 1 });
  }

  async synthesizeEdgeNarration(parts: readonly string[], voice: string, config: Config, signal: AbortSignal,
    { reuse, masterAudio, opening = false, onClip, lookahead = [] }: NarrationClipOptions & {
      onClip?: (index: number, clip: NarrationClip) => void;
      lookahead?: readonly NarrationLookahead[];
    } = {}) {
    const prepare = (text: string, extra?: NarrationLookahead) => {
      const job = { ...this.prepareJob(text, voice, 'edge', MAX_TEXT_LENGTH, config), masterNarration: masterAudio };
      return { job, name: this.cacheName(job, job.text, 'narration-edge-wav', 'wav'), extra };
    };
    const jobs = parts.map(text => prepare(text));
    const known = new Map<string, CompleteAudio>();
    const needed = new Map(jobs.map(item => [item.name, item]));
    const asClip = (filename: string, { audioUrl, duration }: CompleteAudio): NarrationClip =>
      ({ filename, audioUrl, audioLen: duration, duration });
    const publish = (name: string, audio: CompleteAudio) => {
      known.set(name, audio);
      if (onClip) for (const [index, item] of jobs.entries()) {
        if (item.name === name) onClip(index, asClip(name, audio));
      }
    };
    await Promise.all([...needed].map(async ([name, { job }]) => {
      if (reuse) await this.restoreNarrationPart(name, job.text, signal, reuse);
      const cached = this.find(name, 'edge');
      if (cached) { publish(name, cached); needed.delete(name); }
    }));
    const fresh = [...needed.values()];
    const render = async (group: typeof fresh, attemptBudget = 4): Promise<boolean> => {
      const deadline = AbortSignal.timeout(Math.ceil(config.timeout));
      const active = AbortSignal.any([signal, deadline]);
      let sent = group;
      const text = () => {
        sent = group.filter(item => !item.extra || item.extra.wanted());
        return sent.map(item => item.job.text).join('\n\n');
      };
      const { mp3, cues } = await this.edgeAudio(text, voice, active, true,
        opening && group[0].name === jobs[0]?.name, attemptBudget).catch(error => {
        signal.throwIfAborted();
        if (!deadline.aborted) throw error;
        const throttled = Date.now() < this.edgeNarrationRecoveryUntil;
        throw new Error(throttled ? 'Edge 限流（429），等待语音超时' : 'Edge 语音生成超时', { cause: error });
      });
      const lines = sent.map(item => item.job.text);
      const cuts = lines.length > 1 ? edgeNarrationCuts(lines, cues) : [];
      if (!cuts) return false;
      const clips = await decodeEdgeNarration(mp3, cuts, active);
      if (!clips) return false;
      let complete = true;
      for (const [index, { job, name, extra }] of sent.entries()) {
        active.throwIfAborted();
        if (extra && !extra.wanted()) continue;
        const pcm = masterAudio ? masterNarrationPcm(clips[index], 24000) : clips[index];
        if (SPOKEN_TEXT.test(job.text) && !hasNarrationSignal(pcm)) {
          if (sent.length === 1) throw new Error(SILENT_NARRATION);
          complete = false;
          continue;
        }
        this.saveNarrationAudio(name, buildWav16(pcm, 24000), pcm.length / 48000);
        publish(name, this.saved.get(name)!);
      }
      return complete;
    };
    const renderGroup = async (group: typeof fresh, maySplit = false): Promise<void> => {
      try {
        if (await render(group, maySplit ? 2 : 4)) return;
      } catch (error) {
        if (maySplit && error instanceof EdgeNarrationRateLimitError) {
          // Keep the shared cooldown, then spread the rejected batch across two smaller requests.
          const middle = Math.ceil(group.length / 2);
          await renderGroup(group.slice(0, middle));
          await renderGroup(group.slice(middle));
          return;
        }
        if (group.length === 1 || !(error instanceof EdgeNarrationNoAudioError)) throw error;
      }
      for (const item of group) {
        if (!known.has(item.name) && !await render([item])) throw new Error('无法确定 Edge 音频分段边界');
      }
    };
    if (fresh.length) {
      const extras = new Map<string, (typeof fresh)[number]>();
      for (const candidate of lookahead) {
        if (!candidate.wanted()) continue;
        let item: (typeof fresh)[number];
        try { item = prepare(candidate.text, candidate); }
        catch { continue; }
        if (!needed.has(item.name) && !known.has(item.name) && !extras.has(item.name) && !this.find(item.name, 'edge')) {
          extras.set(item.name, item);
        }
      }
      if (extras.size) {
        // A failed speculative batch must not turn queued lines into individual Edge requests.
        try { await render([...fresh, ...extras.values()], 1); }
        catch { signal.throwIfAborted(); }
      }
      const missing = fresh.filter(item => !known.has(item.name));
      if (missing.length) await renderGroup(missing, missing.length > 1);
    }
    return jobs.map(({ name }) => asClip(name, known.get(name)!));
  }

  planSegments(text: string): string[] {
    const config = this.getConfig();
    return this.split(this.prepareText(text, config, MAX_SEGMENTED_TEXT_LENGTH));
  }

  private split(text: string, followText = false): string[] {
    if (followText) return Array.from(speechSentences(text)).flatMap(segment => splitIntoSegments(segment, SEGMENT_MAX_CHARS, 0));
    return splitIntoSegments(text, SEGMENT_MAX_CHARS, FIRST_SEGMENT_MAX_CHARS);
  }

  async synthesizeSegments(text: string, voice?: VoicePreset | string, signal?: AbortSignal): Promise<SynthesizeSegmentsResult> {
    return this.synthesizeJobSegments(this.prepareJob(text, voice), signal);
  }

  async synthesizeJobSegments(job: SpeechJob, signal?: AbortSignal): Promise<SynthesizeSegmentsResult> {
    const segments: SynthesizeSegmentsResult['segments'] = [];
    let totalLen = 0;
    try {
      for await (const segment of this.streamSegments(job, signal)) {
        segments.push({ url: segment.url, duration: segment.duration, text: segment.text, cues: segment.cues });
        totalLen += segment.duration;
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!segments.length) throw error;
      return { segments, totalLen, error: (error as Error).message };
    }
    return { segments, totalLen };
  }

  async *synthesizeSegmentsStream(text: string, voice?: VoicePreset | string, signal?: AbortSignal) {
    yield* this.streamSegments(this.prepareJob(text, voice), signal);
  }

  async *streamSegments(job: SpeechJob, signal?: AbortSignal) {
    const parts = this.split(job.text, job.followText);
    for (const [index, text] of parts.entries()) {
      try {
        const part = await this.synthesizePart(job, text, signal);
        const duration = this.saved.get(part.filename)?.duration ?? part.audioLen;
        yield { index, total: parts.length, url: part.audioUrl, duration, text, cues: part.cues };
      } catch (error) {
        this.report(error, signal);
        throw new Error(`第 ${index + 1}/${parts.length} 段合成失败：${(error as Error).message}`, { cause: error });
      }
    }
  }

  private async synthesizePart(job: SpeechJob, text: string, signal?: AbortSignal): Promise<SynthesizeResult> {
    signal?.throwIfAborted();
    const { config, voice } = job;
    const name = this.cacheName(job, text, job.strictVoice ? 'narration-part' : config.provider === 'gsv' ? 'part' : 'speech');
    const cached = this.find(name, job.config.provider);
    if (cached) return { audioUrl: cached.audioUrl, filename: name,
      audioLen: config.provider === 'edge' ? 0 : cached.duration, cues: cached.cues };
    if (config.provider !== 'edge' && (config.provider !== 'gsv' || job.strictVoice)) {
      const segment = { ...job, text };
      const saved = await this.wavFlight(name, active => job.masterNarration
        ? this.narrationPcm(segment, active) : this.pcm(segment, active)).work.wait(signal);
      return { audioUrl: saved.audioUrl, filename: name, audioLen: saved.duration };
    }
    return this.shared(this.partsInFlight, name, active => this.renderPart(job, text, name, active)).wait(signal);
  }

  private shared<T>(
    pool: Map<string, SharedWork<T>>, name: string, run: (active: AbortSignal) => Promise<T>,
  ): SharedWork<T> {
    const existing = pool.get(name);
    if (existing && !existing.signal.aborted) return existing;
    const work = new SharedWork(run);
    pool.set(name, work);
    const forget = () => { if (pool.get(name) === work) pool.delete(name); };
    void work.result.then(forget, forget);
    return work;
  }

  private async renderPart(job: SpeechJob, text: string, name: string, signal: AbortSignal): Promise<SynthesizeResult> {
    const { config, voice } = job;
    if (config.provider === 'edge') {
      const operation = AbortSignal.timeout(Math.ceil(config.timeout));
      const combined = signal ? AbortSignal.any([signal, operation]) : operation;
      const { mp3, cues } = await this.edgeAudio(text, String(voice), combined, job.strictVoice, job.openingNarration, 4, job.automatic);
      signal.throwIfAborted();
      const saved = this.audioStore.saveRaw(name, mp3);
      this.remember(name, { audioUrl: saved.url, bytes: mp3.length, duration: mp3.length * 8 / 48000, parts: 1, cues });
      return { audioUrl: saved.url, filename: saved.name, audioLen: 0, cues };
    }
    const chunks = [];
    const cues: SpeechCue[] = [];
    let duration = 0;
    for await (const chunk of this.gsv.streamWithPreset(text, voice as VoicePreset, signal, { config, captions: true })) {
      if (chunk.mime.startsWith('audio/pcm') && chunk.sampleRate && chunk.data.length) {
        chunks.push({ base64: Buffer.from(chunk.data).toString('base64'), sampleRate: chunk.sampleRate });
      }
      if (chunk.totalDuration) duration = chunk.totalDuration;
      if (chunk.cues) cues.push(...chunk.cues);
    }
    signal.throwIfAborted();
    if (!chunks.length) throw new Error('未收到任何音频数据');
    const saved = this.audioStore.save(name, chunks);
    this.remember(name, { audioUrl: saved.url, bytes: 0, duration, parts: 1, cues });
    return { audioUrl: saved.url, filename: saved.name, audioLen: duration, cues };
  }

  private cacheName(job: SpeechJob, text: string, mode: string, format?: 'mp3' | 'wav'): string {
    const c = job.config;
    const fingerprint = (path: string) => {
      if (!path) return '';
      try { const stat = statSync(path); return [path, stat.size, stat.mtimeMs]; } catch { return path; }
    };
    const provider = c.provider === 'gsv'
      // Changes to the managed Mandarin dictionary invalidate cached readings.
      ? [job.masterNarration ? 'pause-5' : 'onset-4', gsvReading(text, c.lexicon),
        c.apiUrl, c.gsvSpeed, fingerprint(c.gsvModelManifest), typeof job.voice === 'object'
        ? [fingerprint(job.voice.speakerAudioPath), fingerprint(job.voice.promptAudioPath),
          Object.keys(job.voice.speakerMix ?? {}).map(fingerprint)] : []]
      : c.provider === 'custom'
        ? [c.customBaseUrl, c.customModel, c.customKeyRef, c.customInstructions, c.customFormat]
        : c.provider === 'deepseek' ? [process.env.DEEPSEEK_BASE_URL, c.deepseekApiKeyEnv, c.deepseekApiKey] : [];
    const digest = createHash('sha256')
      .update(JSON.stringify([job.masterNarration ? 2 : 1, mode, text, c.provider, job.voice, provider])).digest('hex');
    return `speech_${digest}.${format ?? (c.provider === 'edge' ? 'mp3' : 'wav')}`;
  }

  private find(name: string, provider: ProviderKind) {
    const entry = this.saved.get(name);
    if (entry && this.audioStore.has(name)) {
      this.opts.stats?.record(provider, 'cacheHit');
      return entry;
    }
    this.saved.delete(name);
    return undefined;
  }

  private remember(name: string, result: CompleteAudio & { cues?: SpeechCue[] }): void {
    this.saved.set(name, result);
    if (this.saved.size > 400) this.saved.delete(this.saved.keys().next().value!);
  }

  cachedComplete(job: SpeechJob) {
    return this.find(this.cacheName(job, job.text, this.completeMode(job)), job.config.provider);
  }

  hasWavInFlight(job: SpeechJob): boolean {
    const flight = this.wavInFlight.get(this.cacheName(job, job.text, this.completeMode(job)));
    return Boolean(flight && !flight.work.signal.aborted);
  }

  private completeMode(job: SpeechJob): string {
    return job.followText ? 'aligned' : job.config.provider === 'edge' ? 'complete' : 'speech';
  }

  /** PCM for the browser and WAV writer is always signed 16-bit little-endian. */
  async *pcm(job: SpeechJob, signal?: AbortSignal): AsyncGenerator<{ sampleRate: number; data: Buffer }> {
    const { config, voice, text } = job;
    const local = config.provider === 'gsv';
    const chunks: AsyncIterable<ProviderChunk> = local
      ? this.gsv.streamWithPreset(text, voice as VoicePreset, signal, { config, timeoutMs: 0,
          forceMandarin: job.forceMandarin, narration: job.strictVoice })
      : config.provider === 'custom' ? this.custom.stream(text, voice as string, signal, config)
        : this.deepseek.stream(text, voice as string, signal, config, part =>
          this.opts.stats?.reserveDeepseek(part, Boolean(job.automatic), config.deepseekAutoCharsPerDay ?? null));
    let sampleRate: number | undefined;
    // Mastered narration checks the assembled output after resampling and fades.
    let hasSignal = !job.strictVoice || job.masterNarration || !SPOKEN_TEXT.test(text);
    for await (const chunk of chunks) {
      signal?.throwIfAborted();
      if (!chunk.mime.startsWith('audio/pcm') || !chunk.sampleRate || !chunk.data.length) continue;
      if (sampleRate && chunk.sampleRate !== sampleRate) throw new Error('朗读过程中音频采样率发生变化');
      sampleRate = chunk.sampleRate;
      const data = local ? float32ToInt16(Buffer.from(chunk.data)) : Buffer.from(chunk.data);
      if (!hasSignal) hasSignal = data.some(byte => byte !== 0);
      yield { sampleRate, data };
    }
    if (sampleRate && !hasSignal) throw new Error(SILENT_NARRATION);
  }

  private async *narrationPcm(job: SpeechJob, signal: AbortSignal) {
    const pieces: Buffer[] = [];
    let bytes = 0;
    let sourceRate = 0;
    for await (const chunk of this.pcm(job, signal)) {
      sourceRate = chunk.sampleRate;
      bytes += chunk.data.length;
      if (bytes > MAX_NARRATION_PCM_BYTES) throw new Error('该段音频过长，请拆成更短的台词');
      pieces.push(chunk.data);
    }
    signal.throwIfAborted();
    if (!pieces.length) return;
    const sampleRate = job.config.provider === 'custom' ? 24000 : sourceRate;
    const mastered = masterNarrationPcm(Buffer.concat(pieces, bytes), sourceRate, sampleRate);
    const data = job.config.provider === 'gsv' ? shortenGsvPauses(mastered, sampleRate, job.text) : mastered;
    if (SPOKEN_TEXT.test(job.text) && !hasNarrationSignal(data)) throw new Error(SILENT_NARRATION);
    yield { sampleRate, data };
  }

  async synthesizeFullWav(text: string, voice: VoicePreset, signal?: AbortSignal): Promise<CompleteAudio> {
    return this.complete(this.prepareJob(text, voice, 'gsv'), signal);
  }

  async synthesizeLongWav(text: string, voice?: string, signal?: AbortSignal): Promise<CompleteAudio> {
    return this.complete(this.prepareJob(text, voice, 'deepseek'), signal);
  }

  async complete(job: SpeechJob, signal?: AbortSignal): Promise<CompleteAudio> {
    signal?.throwIfAborted();
    const cached = this.cachedComplete(job);
    if (cached) return cached;
    const name = this.cacheName(job, job.text, this.completeMode(job));
    try {
      const work = job.config.provider === 'edge'
        ? this.shared(this.mp3InFlight, name, active => this.renderMp3(job, name, active))
        : this.wavFlight(name, active => job.followText ? this.alignedPcm(job, active) : this.pcm(job, active)).work;
      return await work.wait(signal);
    } catch (error) { this.report(error, signal); throw error; }
  }

  private async renderMp3(job: SpeechJob, name: string, signal: AbortSignal): Promise<CompleteAudio> {
    const parts = this.split(job.text, job.followText);
    const pending = this.audioStore.temporaryPath(name);
    const fd = openSync(pending, 'wx');
    let bytes = 0;
    try {
      try {
        for (const part of parts) {
          signal?.throwIfAborted();
          const clip = await this.synthesizePart(job, part, signal);
          const mp3 = readFileSync(join(this.audioStore.directory, clip.filename));
          if (bytes + mp3.length > MAX_AUDIO_BYTES) throw new Error('音频文件超过缓存容量');
          writeFileSync(fd, mp3);
          bytes += mp3.length;
        }
      } finally { closeSync(fd); }
      signal?.throwIfAborted();
      const saved = this.audioStore.publish(name, pending);
      const result = { audioUrl: saved.url, duration: bytes * 8 / 48000, bytes, parts: parts.length };
      this.remember(name, result);
      return result;
    } finally {
      try { unlinkSync(pending); } catch { /* 文件已清理 */ }
    }
  }

  private wavFlight(name: string, source: PcmSource) {
    const existing = this.wavInFlight.get(name);
    if (existing && !existing.work.signal.aborted) return existing;
    const progress: WavProgress = {
      file: this.audioStore.temporaryPath(name), bytes: 0, sampleRate: 0,
      change: changeSignal(), state: 'running',
    };
    const work = new SharedWork(active => this.renderWav(name, progress, source(active), active));
    const flight = { work, progress };
    this.wavInFlight.set(name, flight);
    const settle = (state: 'complete' | 'failed', error?: unknown) => {
      progress.state = state;
      progress.error = error;
      if (this.wavInFlight.get(name) === flight) this.wavInFlight.delete(name);
      notify(progress);
    };
    void work.result.then(() => settle('complete'), error => settle('failed', error));
    return flight;
  }

  async *liveWav(job: SpeechJob, signal: AbortSignal) {
    signal.throwIfAborted();
    const name = this.cacheName(job, job.text, this.completeMode(job));
    if (this.find(name, job.config.provider)) {
      for await (const chunk of createReadStream(join(this.audioStore.directory, name), { signal })) {
        yield Uint8Array.from(chunk);
      }
      return;
    }
    const { work, progress } = this.wavFlight(name, active =>
      job.followText ? this.alignedPcm(job, active) : this.pcm(job, active));
    const release = work.retain(signal);
    let offset = 0;
    let headerSent = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        if (progress.state === 'failed') throw progress.error;
        if (progress.bytes && !headerSent) {
          headerSent = true;
          yield Uint8Array.from(wavHeader(progress.sampleRate));
          continue;
        }
        if (offset < progress.bytes) {
          const output = new Uint8Array(Math.min(64 * 1024, progress.bytes - offset));
          const fd = openSync(progress.file, 'r');
          let count: number;
          try { count = readSync(fd, output, 0, output.length, 44 + offset); }
          finally { closeSync(fd); }
          if (!count) throw new Error('共享音频写入意外中止');
          offset += count;
          yield output.subarray(0, count);
          continue;
        }
        if (progress.state === 'complete') return;
        await waitWithSignal(progress.change.promise, signal);
      }
    } finally { release(); }
  }

  private async *alignedPcm(job: SpeechJob, signal?: AbortSignal) {
    let sampleRate = 0;
    for (const text of this.split(job.text, true)) {
      const segment = await this.synthesizePart(job, text, signal);
      const wav = parseWav(readFileSync(join(this.audioStore.directory, segment.filename)));
      if (!wav || wav.channels !== 1 || (wav.bits !== 16 && wav.bits !== 32)
        || (sampleRate && sampleRate !== wav.sampleRate)) {
        throw new Error('逐句音频格式不一致，无法生成对应字幕的整段文件');
      }
      sampleRate = wav.sampleRate;
      yield { sampleRate, data: wav.bits === 32 ? float32ToInt16(wav.data) : wav.data };
    }
  }

  private async renderWav(
    name: string,
    progress: WavProgress,
    chunks: AsyncIterable<{ sampleRate: number; data: Buffer }>,
    signal: AbortSignal,
  ): Promise<CompleteAudio> {
    const pending = progress.file;
    const fd = openSync(pending, 'wx');
    let sampleRate = 0;
    let pcmBytes = 0;
    try {
      try {
        writeFileSync(fd, Buffer.alloc(44));
        for await (const chunk of chunks) {
          signal.throwIfAborted();
          if (pcmBytes + chunk.data.length + 44 > MAX_AUDIO_BYTES) throw new Error('音频文件超过缓存容量');
          sampleRate ||= chunk.sampleRate;
          writeFileSync(fd, chunk.data);
          pcmBytes += chunk.data.length;
          progress.sampleRate = sampleRate;
          progress.bytes = pcmBytes;
          notify(progress);
        }
        if (!pcmBytes) throw new Error('未收到任何音频数据');
        const header = wavHeader(sampleRate);
        header.writeUInt32LE(36 + pcmBytes, 4);
        header.writeUInt32LE(pcmBytes, 40);
        writeSync(fd, header, 0, header.length, 0);
      } finally { closeSync(fd); }
      signal?.throwIfAborted();
      const saved = this.audioStore.publish(name, pending);
      progress.file = join(this.audioStore.directory, name);
      const result = { audioUrl: saved.url, duration: pcmBytes / (sampleRate * 2), bytes: pcmBytes + 44, parts: 1 };
      this.remember(name, result);
      return result;
    } finally {
      try { unlinkSync(pending); } catch { /* 文件已清理 */ }
    }
  }

  private async acquireNarrationEdge(signal: AbortSignal, voice: string, opening: boolean): Promise<() => void> {
    const priority = opening ? changeSignal() : undefined;
    if (priority) this.edgeNarrationOpenings.add(priority.promise);
    const releaseOpening = () => {
      if (priority && this.edgeNarrationOpenings.delete(priority.promise)) priority.resolve();
    };
    let acquired = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        if (!opening && this.edgeNarrationOpenings.size) {
          await waitWithSignal(Promise.race(this.edgeNarrationOpenings), signal);
          continue;
        }
        const now = Date.now();
        // A later voice can hit the upstream connection limit while the first clip is still arriving.
        const parallel = opening || now < this.edgeNarrationRecoveryUntil ? 1 : 2;
        const sameVoice = this.edgeNarrationActive.get(voice);
        if (sameVoice || this.edgeNarrationActive.size >= parallel) {
          await waitWithSignal(sameVoice ?? Promise.race(this.edgeNarrationActive.values()), signal);
          continue;
        }
        const wait = Math.max(this.edgeNarrationNextStart, this.edgeNarrationRetryAt) - now;
        if (wait > 0) {
          await delay(wait, undefined, { signal });
          continue;
        }
        const slot = changeSignal();
        this.edgeNarrationActive.set(voice, slot.promise);
        this.edgeNarrationNextStart = now + EDGE_NARRATION_REQUEST_GAP;
        acquired = true;
        return () => {
          const completed = Date.now();
          if (completed < this.edgeNarrationRecoveryUntil) {
            this.edgeNarrationNextStart = Math.max(this.edgeNarrationNextStart, completed + EDGE_NARRATION_REQUEST_GAP);
          }
          this.edgeNarrationActive.delete(voice);
          slot.resolve();
          releaseOpening();
        };
      }
    } finally {
      if (!acquired) releaseOpening();
    }
  }

  private async edgeAudio(text: string | (() => string), voice: string, signal: AbortSignal,
    strictVoice = false, opening = false, attemptBudget = 4, automatic = false): Promise<{ mp3: Buffer; cues: SpeechCue[] }> {
    // Never cache a fallback speaker under the user's chosen voice ID.
    const attempts = Array<string>(strictVoice ? attemptBudget : 3).fill(voice);
    let lastError: unknown;
    let rejections = 0;
    let recoverable = strictVoice;
    for (const [index, id] of attempts.entries()) {
      signal.throwIfAborted();
      const release = strictVoice ? await this.acquireNarrationEdge(signal, id, opening) : undefined;
      const parts: Buffer[] = [];
      const cues: SpeechCue[] = [];
      let rateLimited = false;
      let noAudio = false;
      try {
        const input = typeof text === 'function' ? text() : text;
        // Leave time for a retry even if a single connection stops responding.
        const timeoutMs = input.length <= 120 ? 7500 : input.length <= 300 || strictVoice ? 12000 : undefined;
        for await (const chunk of this.edge.stream(input, id, signal, timeoutMs, automatic)) {
          if (chunk.mime === 'audio/mpeg' && chunk.data.length) parts.push(Buffer.from(chunk.data));
          if (chunk.cues) cues.push(...chunk.cues);
        }
        signal.throwIfAborted();
        if (parts.length) return { mp3: Buffer.concat(parts), cues };
        lastError = undefined;
        noAudio = true;
      } catch (error) {
        signal.throwIfAborted();
        lastError = error;
        rateLimited = /\b429\b|rate\s*limit|throttl/iu.test(String(error));
        if (rateLimited && !strictVoice) throw new Error('Edge 暂时限流（429），请稍后再试。', { cause: error });
        if (rateLimited) {
          const now = Date.now();
          this.edgeNarrationRetryAt = Math.max(this.edgeNarrationRetryAt, now + 3500 * 2 ** index);
          this.edgeNarrationRecoveryUntil = now + EDGE_NARRATION_RECOVERY_MS;
          if (++rejections >= attemptBudget) throw new EdgeNarrationRateLimitError('Edge 暂时限流（429）', { cause: error });
        } else {
          noAudio = EDGE_NARRATION_TRANSPORT_ERROR.test(String(error));
          recoverable &&= noAudio;
        }
      } finally {
        if (strictVoice && noAudio) {
          const now = Date.now();
          this.edgeNarrationRetryAt = Math.max(this.edgeNarrationRetryAt, now + 900 * (index + 1));
          this.edgeNarrationRecoveryUntil = Math.max(this.edgeNarrationRecoveryUntil, now + EDGE_NARRATION_TRANSIENT_RECOVERY_MS);
        }
        release?.();
      }
      if (!rateLimited && !(strictVoice && noAudio) && index < 2 && index + 1 < attempts.length) {
        await delay(400 * (index + 1), undefined, { signal });
      }
    }
    const message = `Edge 未返回音频数据${lastError instanceof Error ? `：${lastError.message}` : ''}`;
    if (recoverable) throw new EdgeNarrationNoAudioError(message, { cause: lastError });
    throw new Error(message, { cause: lastError });
  }
}
