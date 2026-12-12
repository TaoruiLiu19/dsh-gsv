import { MPEGDecoder } from 'mpg123-decoder';
import { MAX_AUDIO_BYTES } from '../audio-store.js';
import { defaultVoiceFor, isValidVoiceId } from '../catalog.js';
import { splitIntoSegments } from '../segmenter.js';
import type { Config, ProviderChunk, ProviderHealth, TTSProvider, VoiceInfo } from '../types.js';
import { float32ToInt16 } from '../wav-stream.js';
import { readSpeechAudio, speechBody, speechMime, type DeepseekProviderOptions } from './deepseek.js';

const MP3_MIME = new Set(['audio/mpeg', 'audio/mp3', 'audio/x-mp3', 'audio/mpeg3']);
const MP3_FEED_BYTES = 16 * 1024;
const KOKORO_LOCALES: Readonly<Record<string, string>> = {
  a: 'en-US', b: 'en-GB', e: 'es', f: 'fr-FR', h: 'hi-IN', i: 'it-IT',
  j: 'ja-JP', k: 'ko-KR', p: 'pt-BR', z: 'zh-CN',
};

function voiceLabel(value: unknown, limit = 128): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, limit) : '';
}

function catalogueVoice(voice: unknown, kokoro: boolean): VoiceInfo | undefined {
  if (typeof voice === 'string') voice = { id: voice };
  if (!voice || typeof voice !== 'object') return;
  const row = voice as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  if (id.length > 128 || /[\u0000-\u001f\u007f]/u.test(id) || !isValidVoiceId('custom', id)) return;
  const name = voiceLabel(row.name) || id;
  const prefix = kokoro ? /^([abefhijkpz])([fm])_/u.exec(id) : undefined;
  const label = voiceLabel(row.gender, 16).toLowerCase();
  const gender = label === 'male' ? 'Male' : label === 'female' ? 'Female' : label === 'neutral' ? 'Neutral'
    : prefix ? prefix[2] === 'f' ? 'Female' : 'Male' : '';
  return { id, name, gender, locale: voiceLabel(row.locale, 32) || (prefix ? KOKORO_LOCALES[prefix[1]] : '') };
}

async function* decodeSpeechMp3(response: Response, signal: AbortSignal): AsyncGenerator<ProviderChunk> {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  let compressedBytes = 0;
  let samples = 0;
  try {
    for await (const chunk of speechBody(response, signal)) {
      compressedBytes += chunk.length;
      if (compressedBytes > MAX_AUDIO_BYTES) throw new Error('自定义 TTS 返回的音频过长');
      for (let offset = 0; offset < chunk.length; offset += MP3_FEED_BYTES) {
        signal.throwIfAborted();
        const output = decoder.decode(chunk.subarray(offset, offset + MP3_FEED_BYTES));
        if (output.errors.length) throw new Error('自定义 TTS 服务返回的 MP3 无法解码');
        if (!output.samplesDecoded) continue;
        const [left, right] = output.channelData;
        if (!left || !output.sampleRate) throw new Error('自定义 TTS 服务返回的 MP3 缺少有效声道或采样率');
        samples += left.length;
        if (samples * 2 > MAX_AUDIO_BYTES) throw new Error('自定义 TTS 返回的音频过长');
        if (right) for (let i = 0; i < left.length; i++) left[i] = (left[i] + right[i]) * 0.5;
        const data = float32ToInt16(Buffer.from(left.buffer, left.byteOffset, left.byteLength));
        yield { mime: 'audio/pcm-s16', sampleRate: output.sampleRate, data };
      }
    }
    if (!samples) throw new Error('自定义 TTS 服务未返回可解码的 MP3 音频');
  } finally { decoder.free(); }
}

export class CustomSpeechProvider implements TTSProvider {
  readonly kind = 'custom';

  constructor(
    private readonly config: () => Config,
    private readonly credentials?: DeepseekProviderOptions['credentials'],
    private readonly fetchAudio = fetch,
  ) {}

  private endpoint(config: Config): URL {
    const url = new URL(config.customBaseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash) {
      throw new Error('自定义 TTS 地址需为 HTTPS 或本机 HTTP，且不含凭据、查询或片段');
    }
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith('/audio/speech') ? path : path + '/audio/speech';
    return url;
  }

  private async authorization(config: Config): Promise<Record<string, string>> {
    const ref = config.customKeyRef.trim();
    if (!ref) return {};
    const credentials = await this.credentials?.()?.resolve(ref);
    const key = credentials?.value || process.env[ref];
    if (!key) throw new Error('找不到自定义 TTS 的凭据引用');
    return { Authorization: `Bearer ${key}` };
  }

  async listVoices(): Promise<VoiceInfo[]> {
    const config = this.config();
    const id = (config.provider === 'custom' ? config.defaultVoice : config.voiceByProvider?.custom) || defaultVoiceFor('custom');
    const catalogue = await this.discoverVoices(config);
    return catalogue.length ? catalogue : [{ id, name: id, gender: '', locale: '' }];
  }

  async discoverVoices(config: Config, caller?: AbortSignal): Promise<VoiceInfo[]> {
    caller?.throwIfAborted();
    try {
      const endpoint = this.endpoint(config);
      endpoint.pathname = endpoint.pathname.replace(/\/speech$/u, '/voices');
      const timeout = AbortSignal.timeout(2500);
      const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
      const response = await this.fetchAudio(endpoint, {
        method: 'GET', headers: { Accept: 'application/json', ...await this.authorization(config) }, signal, redirect: 'error',
      });
      if (!response.ok) await response.body?.cancel().catch(() => {});
      else {
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for await (const chunk of speechBody(response, signal)) {
          bytes += chunk.length;
          if (bytes > 128 * 1024) throw new Error('自定义 TTS 音色目录过大');
          chunks.push(chunk);
        }
        const document = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as { voices?: unknown } | null;
        const rows: unknown[] = Array.isArray(document?.voices) ? document.voices : Array.isArray(document) ? document : [];
        const voices = new Map<string, VoiceInfo>();
        const kokoro = /^kokoro(?:[-_]|$)/iu.test(config.customModel.trim() || 'kokoro');
        for (const row of rows) {
          const voice = catalogueVoice(row, kokoro);
          if (voice && !voices.has(voice.id)) voices.set(voice.id, voice);
          if (voices.size === 200) break;
        }
        if (voices.size) return [...voices.values()];
      }
    } catch {
      caller?.throwIfAborted();
      // Audio-only providers can omit the optional catalogue.
    }
    return [];
  }

  async health(): Promise<ProviderHealth> {
    try {
      this.endpoint(this.config());
      return { available: true, message: '地址已配置；用试听验证语音服务' };
    } catch {
      return { available: false, message: '请填写兼容语音服务的 Base URL' };
    }
  }

  async *stream(text: string, voice: string, signal?: AbortSignal, config = this.config()): AsyncGenerator<ProviderChunk> {
    const endpoint = this.endpoint(config);
    const authorization = await this.authorization(config);
    for (const input of splitIntoSegments(text, 2000, 0)) {
      const timeout = AbortSignal.timeout(Math.ceil(config.timeout));
      const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await this.fetchAudio(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authorization },
        signal: active,
        redirect: 'error',
        body: JSON.stringify({
          model: config.customModel.trim() || 'kokoro',
          voice: voice || defaultVoiceFor('custom'),
          input,
          response_format: config.customFormat,
          ...(config.customInstructions.trim() ? { instructions: config.customInstructions.trim() } : {}),
        }),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`自定义 TTS 服务返回 HTTP ${response.status}`);
      }
      const mime = speechMime(response);
      if (MP3_MIME.has(mime) || (config.customFormat === 'mp3' && (!mime || mime === 'application/octet-stream'))) {
        yield* decodeSpeechMp3(response, active);
      } else yield* readSpeechAudio(response, active, config.customFormat);
    }
  }
}
