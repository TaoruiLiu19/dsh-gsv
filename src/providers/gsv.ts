import type { Config, GsvPromptReference, ProviderChunk, ProviderHealth, TTSProvider, VoiceInfo, VoicePreset } from '../types.js';
import { SharedWork } from '../shared-work.js';
import type { VoiceManager } from '../voice-manager.js';
import { entriesForProvider, parseLexicon } from '../lexicon.js';

interface GsvStreamOptions {
  timeoutMs?: number;
  config?: Config;
  captions?: boolean;
  forceMandarin?: boolean;
  narration?: boolean;
}

// Only transform the model input. Keep script, cues and other providers intact.
// Explicit book and global readings have already been applied by TTSService.
export function gsvReading(text: string, lexicon?: string): string {
  if (!/很长|银行行长/u.test(text)) return text;
  const rules = entriesForProvider(parseLexicon(lexicon), 'gsv');
  return text.replace(/银行行长|很长(?=$|[\s\p{P}]|时间|一段|一会|一条|一截|一串|一封|一根|一排|一列|很长|的|久)/gu,
    word => rules.some(({ from, to }) => word.includes(from) || from.includes(word) || to.includes(word))
      ? word : word === '很长' ? '很常' : '银航航掌');
}

function minimumAudioSeconds(text: string, speed = 1) {
  // Conservative lower bound for Mandarin. Skip short interjections, tagged
  // input and mixed-language passages. Cap lookahead for live playback.
  if (/[^\p{Script=Han}\p{P}\s]/u.test(text)) return 0;
  const count = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return count < 12 ? 0 : Math.min(3.5, count / (8 * Math.min(2, Math.max(0.5, speed))));
}

function speakerAudio(voice: VoicePreset) {
  const entries = Object.entries(voice.speakerMix ?? {}).filter(([path, weight]) =>
    path.trim().length > 0 && Number.isFinite(weight) && weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  return total > 0 && Number.isFinite(total)
    ? Object.fromEntries(entries.map(([path, weight]) => [path, weight / total]))
    : voice.speakerAudioPath;
}

interface GsvWarmupOptions {
  config?: Config;
  timeoutMs?: number;
  signal?: AbortSignal;
  startEngine?: boolean;
}

function connectionRefused(error: unknown) {
  const cause = error instanceof TypeError ? error.cause : undefined;
  const failures = cause instanceof AggregateError ? cause.errors : [cause];
  return failures.length > 0 && failures.every(failure => failure instanceof Error
    && 'code' in failure && failure.code === 'ECONNREFUSED');
}

/**
 * 本地 GSV-TTS-Lite 提供方（克隆/离线专业模式）。
 * 流式产出 PCM 块（mime audio/pcm-f32 + sampleRate），由上层 AudioStore 装配 WAV。
 */
export class GsvProvider implements TTSProvider {
  readonly kind = 'gsv' as const;
  private readonly warming = new Map<string, SharedWork<boolean>>();

  constructor(
    private opts: {
      getConfig: () => Config;
      voiceManager?: VoiceManager;
      /** 引擎状态探测（index.ts 接入 engineManager.status） */
      health?: () => Promise<ProviderHealth>;
      headers?: (apiUrl: string) => Record<string, string>;
      startNarrationEngine?: (config: Config, signal: AbortSignal, prompt: GsvPromptReference) => Promise<boolean>;
    },
  ) {}

  listVoices(): Promise<VoiceInfo[]> {
    const vm = this.opts.voiceManager;
    if (!vm) return Promise.resolve([]);
    return Promise.resolve(vm.list().map((v) => ({ id: v.name, name: v.name, gender: '', locale: 'local' })));
  }

  async health(): Promise<ProviderHealth> {
    if (this.opts.health) return this.opts.health();
    return { available: true };
  }

  /** Prepare the same speaker and prompt features used for synthesis. */
  async warmup(preset: VoicePreset, options: GsvWarmupOptions = {}): Promise<boolean> {
    if (!preset.speakerAudioPath || !preset.promptAudioPath) return false;
    const cfg = options.config ?? this.opts.getConfig();
    const active = options.signal ?? new AbortController().signal;
    const send = async () => {
      const signal = AbortSignal.any([active, AbortSignal.timeout(options.timeoutMs ?? 120000)]);
      signal.throwIfAborted();
      const url = cfg.apiUrl.replace(/\/$/, '') + '/warmup';
      const headers = { 'Content-Type': 'application/json', ...this.opts.headers?.(cfg.apiUrl) };
      const body = JSON.stringify({
        speaker_audio: speakerAudio(preset),
        prompt_audio: preset.promptAudioPath,
        prompt_text: preset.promptText,
      });
      // The engine declines a second warmup while busy. Coalesce the auto-start
      // and user-initiated requests only for the same process and reference.
      const key = JSON.stringify([url, headers, body]);
      let work = this.warming.get(key);
      if (!work || work.signal.aborted) {
        work = new SharedWork(async active => {
          const resp = await fetch(url, { method: 'POST', headers, redirect: 'error', body, signal: active });
          if (!resp.ok) {
            await resp.body?.cancel();
            return false;
          }
          return (await resp.json()).ok === true;
        });
        this.warming.set(key, work);
        const release = () => { if (this.warming.get(key) === work) this.warming.delete(key); };
        void work.result.then(release, release);
      }
      return work.wait(signal);
    };
    try { return await send(); }
    catch (error) {
      active.throwIfAborted();
      if (!options.startEngine || !connectionRefused(error)) return false;
      if (!await this.opts.startNarrationEngine?.(cfg, active, preset)) return false;
      try { return await send(); }
      catch {
        active.throwIfAborted();
        return false;
      }
    }
  }

  async *stream(text: string, voice: string, signal?: AbortSignal): AsyncIterable<ProviderChunk> {
    if (!this.opts.voiceManager) throw new Error('GSV 提供方未配置音色管理器');
    const preset = this.opts.voiceManager.find(voice);
    if (!preset) throw new Error(`未找到音色 "${voice}"`);
    yield* this.streamWithPreset(text, preset, signal);
  }

  /** 直接以预设流式合成（朗读/自动朗读/试听的临时预设都走这里）。 */
  async *streamWithPreset(
    text: string,
    voice: VoicePreset,
    signal?: AbortSignal,
    opts: GsvStreamOptions = {},
  ): AsyncIterable<ProviderChunk> {
    if (!voice.speakerAudioPath) throw new Error(`音色 "${voice.name}" 缺少 speakerAudioPath（参考音频路径）`);
    if (!voice.promptAudioPath) throw new Error(`音色 "${voice.name}" 缺少 promptAudioPath（提示音频路径）`);
    // promptText 留空时交给服务端：引擎支持 ASR 则自动转写，否则返回明确错误

    const cfg = opts.config ?? this.opts.getConfig();
    // An installed, managed engine may be asleep for reading and auditions
    // too. Boot has a separate deadline and is shared by concurrent callers.
    // Never repeat a request that has already produced any visible output.
    const caller = signal ?? new AbortController().signal;
    let delivered = false;
    try {
      for await (const chunk of this.checkedAudio(text, voice, caller, cfg, opts)) {
        delivered = true;
        yield chunk;
      }
    } catch (error) {
      caller.throwIfAborted();
      if (delivered || !connectionRefused(error) || !this.opts.startNarrationEngine) throw error;
      if (!await this.opts.startNarrationEngine(cfg, caller, voice)) throw error;
      caller.throwIfAborted();
      yield* this.checkedAudio(text, voice, caller, cfg, opts);
    }
  }

  private async *checkedAudio(text: string, voice: VoicePreset, signal: AbortSignal,
    cfg: Config, opts: GsvStreamOptions): AsyncIterable<ProviderChunk> {
    const input = gsvReading(text, cfg.lexicon);
    const minimum = minimumAudioSeconds(input, cfg.gsvSpeed);
    const timeoutMs = opts.timeoutMs ?? cfg.timeout;
    const operation = timeoutMs > 0 ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal;
    operation.throwIfAborted();
    if (!minimum) {
      yield* this.requestAudio(input, voice, operation, cfg, opts, text);
      return;
    }

    // A truncated attempt must not reach the player, WAV writer, captions or cache.
    // Count real float32 samples rather than trusting the engine's duration field.
    for (let attempt = 0; attempt < 2; attempt++) {
      operation.throwIfAborted();
      const pending: ProviderChunk[] = [];
      let seconds = 0;
      let released = false;
      const options = attempt ? { ...opts, forceMandarin: true } : opts;
      for await (const chunk of this.requestAudio(input, voice, operation, cfg, options, text)) {
        operation.throwIfAborted();
        if (released) { yield chunk; continue; }
        if (chunk.mime === 'audio/pcm-f32') {
          if (!chunk.sampleRate || chunk.sampleRate < 8000 || chunk.sampleRate > 192000 || chunk.data.length % 4) {
            throw new Error('GSV 返回的音频格式无效');
          }
          seconds += chunk.data.length / (4 * chunk.sampleRate);
        }
        pending.push(chunk);
        if (seconds >= minimum) {
          released = true;
          yield* pending;
          pending.length = 0;
        }
      }
      if (released) return;
      if (attempt || opts.forceMandarin) {
        throw new Error('GSV 音频异常短，可能漏读（' + seconds.toFixed(2) + ' 秒）。请拆分文本或检查提示音与提示文本是否一致。');
      }
    }
  }

  private async *requestAudio(text: string, voice: VoicePreset, operation: AbortSignal,
    cfg: Config, opts: GsvStreamOptions, original: string): AsyncIterable<ProviderChunk> {
    // Each automatic homophone has the same UTF-16 length. Align in order,
    // including engines that emit one character at a time.
    let cursor = 0;
    const caption = (value: string) => {
      if (text === original || !value) return value;
      const index = text.indexOf(value, cursor);
      if (index < 0) return value;
      cursor = index + value.length;
      return original.slice(index, cursor);
    };
    const noiseScale = voice.noiseScale;
    const body = {
      text,
      speaker_audio: speakerAudio(voice),
      prompt_audio: voice.promptAudioPath,
      prompt_text: voice.promptText,
      speed: cfg.gsvSpeed ?? 1,
      // Novel clips are played after assembly, so fewer, larger chunks reduce repeated vocoder work.
      stream_chunk: opts?.narration ? 75 : 25,
      ...(opts?.narration ? { boost_first_chunk: false } : {}),
      ...(opts?.forceMandarin ? { force_mandarin: true } : {}),
      // 留空时不发送，交给引擎默认值，避免改变既有用户行为
      ...(typeof noiseScale === 'number' && Number.isFinite(noiseScale) && noiseScale >= 0 && noiseScale <= 2 ? { noise_scale: noiseScale } : {}),
      return_subtitles: opts?.captions ?? false,
    };

    const resp = await fetch(`${cfg.apiUrl.replace(/\/$/, '')}/tts/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.opts.headers?.(cfg.apiUrl) },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: operation,
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new Error(`TTS API 失败: ${resp.status} ${resp.statusText}${detail ? ` — ${detail.slice(0, 300)}` : ''}`);
    }
    if (!resp.body) throw new Error('TTS API 未返回响应体');

    let currentEvent = '';
    let buffer = '';
    let totalDuration = 0;
    let completed = false;
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop()!;

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith('data: ')) {
            const payload = line.slice(6);
            let data: Record<string, unknown>;
            try {
              data = JSON.parse(payload) as Record<string, unknown>;
            } catch {
              continue; // 忽略残缺行
            }
            if (currentEvent === 'audio') {
              const audio = data.audio;
              if (typeof audio === 'string' && audio) {
                const sampleRate = typeof data.sample_rate === 'number' ? data.sample_rate : 32000;
                yield {
                  mime: 'audio/pcm-f32',
                  data: Buffer.from(audio, 'base64'),
                  sampleRate,
                  cues: Array.isArray(data.subtitles) ? data.subtitles.flatMap(cue =>
                    typeof cue?.text === 'string' && typeof cue?.start_s === 'number' && typeof cue?.end_s === 'number' &&
                    cue.end_s > cue.start_s ? [{ text: caption(cue.text), start: cue.start_s, end: cue.end_s }] : []) : undefined,
                };
              }
            } else if (currentEvent === 'done') {
              totalDuration = Number(data.total_duration) || 0;
              completed = true;
            } else if (currentEvent === 'error') {
              throw new Error('API 错误: ' + String(data.error ?? '未知错误'));
            }
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }

    operation.throwIfAborted();
    if (!completed) throw new Error('GSV 音频流提前结束');
    // 携带总时长收尾
    yield { mime: 'audio/meta', data: new Uint8Array(0), totalDuration };
  }
}
