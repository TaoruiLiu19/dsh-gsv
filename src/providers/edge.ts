import { listVoices as libListVoices } from 'edge-tts-universal';
import { EdgeTTS } from 'node-edge-tts';
import type { ProviderChunk, ProviderHealth, SpeechCue, TTSProvider, VoiceInfo } from '../types.js';
import { waitWithSignal } from '../shared-work.js';
import { defaultVoiceFor, isValidVoiceId } from '../catalog.js';

interface EdgeStreamMessage {
  type?: string;
  data?: Buffer;
  cue?: SpeechCue;
}

interface EdgeCommunicateLike {
  stream(): AsyncGenerator<EdgeStreamMessage, void, unknown>;
}

type EdgeSocket = Awaited<ReturnType<EdgeTTS['_connectWebSocket']>>;
interface EdgeOptions {
  voice?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  connection?: Promise<EdgeSocket | null>;
}

interface EdgeCommunicateCtor {
  new (text: string, options?: EdgeOptions): EdgeCommunicateLike;
}

/** Edge 合法音色 id 形如 zh-CN-XiaoxiaoNeural / zh-CN-liaoning-XiaobeiNeural。 */
export function isEdgeVoiceId(value: string): boolean {
  return /^[a-z]{2,3}-[A-Za-z0-9-]+Neural$/.test(value);
}

export const EDGE_FALLBACK_VOICE = 'zh-CN-XiaoxiaoNeural';

/** 注入的库依赖（单测用假实现替换）。 */
export interface EdgeLib {
  Communicate: EdgeCommunicateCtor;
  listVoices: typeof libListVoices;
}

/**
 * 微软在 2026-10 把 Edge Read Aloud 合成迁到 api.msedgeservices.com；
 * edge-tts-universal@1.4.0 仍指向旧地址并会在握手 403 时挂起。
 * 合成改走 node-edge-tts（新端点 + 握手失败会 reject），音色列表仍用原库。
 */
class NodeEdgeCommunicate implements EdgeCommunicateLike {
  constructor(private text: string, private options?: EdgeOptions) {}

  async *stream(): AsyncGenerator<EdgeStreamMessage, void, unknown> {
    const signal = this.options?.signal;
    const connection = this.options?.connection;
    const tts = new class extends EdgeTTS {
      override async _connectWebSocket() {
        const handshake = (async () => {
          const reserved = await connection;
          if (reserved?.readyState === 1) return reserved;
          signal?.throwIfAborted();
          return super._connectWebSocket();
        })();
        let socket: EdgeSocket;
        try {
          socket = await waitWithSignal(handshake, signal);
        } catch (error) {
          // node-edge-tts cannot abort a pending handshake. Release the caller
          // immediately and close a late socket before it can send any text.
          if (signal?.aborted) void handshake.then(value => value.terminate(), () => {});
          throw error;
        }
        const abort = () => socket.terminate();
        if (signal?.aborted) {
          abort();
          signal.throwIfAborted();
        }
        signal?.addEventListener('abort', abort, { once: true });
        socket.once('close', () => signal?.removeEventListener('abort', abort));
        return socket;
      }
    }({
      voice: this.options?.voice ?? 'zh-CN-XiaoxiaoNeural',
      timeout: this.options?.timeoutMs ?? 30000,
      saveSubtitles: true,
    });
    for await (const chunk of tts.streamAudio(this.text)) {
      if (Buffer.isBuffer(chunk) && chunk.length > 0) {
        yield { type: 'audio', data: chunk };
      } else if (!Buffer.isBuffer(chunk) && chunk.end > chunk.start) {
        yield { type: 'boundary', cue: { text: chunk.part, start: chunk.start / 1000, end: chunk.end / 1000 } };
      }
    }
  }
}

/** 精选音色（优先序）：中文全系 + 主流英文。按此序过滤 listVoices，稳定且 20+。 */
const CURATED = [
  'zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural', 'zh-CN-YunyeNeural',
  'zh-CN-XiaoyiNeural', 'zh-CN-YunjianNeural', 'zh-CN-YunxiaNeural',
  'zh-CN-XiaochenNeural', 'zh-CN-YunyangNeural', 'zh-CN-YunfengNeural',
  'zh-CN-YunhaoNeural', 'zh-CN-YunjieNeural', 'zh-CN-YunzeNeural',
  'zh-CN-XiaohanNeural', 'zh-CN-XiaomengNeural', 'zh-CN-XiaomoNeural',
  'zh-CN-XiaoqiuNeural', 'zh-CN-XiaoruiNeural', 'zh-CN-XiaoshuangNeural',
  'zh-CN-XiaoxiaoDialectsNeural', 'zh-CN-XiaoyouNeural',
  'zh-CN-liaoning-XiaobeiNeural', 'zh-CN-shaanxi-XiaoniNeural',
  'en-US-AriaNeural', 'en-US-GuyNeural', 'en-US-EmmaMultilingualNeural', 'en-GB-SoniaNeural',
];

/** 微软 Azure 神经声音的官方中文名（无映射时回退库的 FriendlyName）。 */
const ZH_NAMES: Record<string, string> = {
  'zh-CN-XiaoxiaoNeural': '晓晓',
  'zh-CN-YunxiNeural': '云希',
  'zh-CN-YunyeNeural': '云野',
  'zh-CN-XiaoyiNeural': '晓伊',
  'zh-CN-YunjianNeural': '云健',
  'zh-CN-YunxiaNeural': '云夏',
  'zh-CN-XiaochenNeural': '晓辰',
  'zh-CN-YunyangNeural': '云扬',
  'zh-CN-YunfengNeural': '云枫',
  'zh-CN-YunhaoNeural': '云皓',
  'zh-CN-YunjieNeural': '云杰',
  'zh-CN-YunzeNeural': '云泽',
  'zh-CN-XiaohanNeural': '晓涵',
  'zh-CN-XiaomengNeural': '晓梦',
  'zh-CN-XiaomoNeural': '晓墨',
  'zh-CN-XiaoqiuNeural': '晓秋',
  'zh-CN-XiaoruiNeural': '晓睿',
  'zh-CN-XiaoshuangNeural': '晓双',
  'zh-CN-XiaoxiaoDialectsNeural': '晓晓（方言）',
  'zh-CN-XiaoyouNeural': '晓悠',
  'zh-CN-liaoning-XiaobeiNeural': '晓北（辽宁）',
  'zh-CN-shaanxi-XiaoniNeural': '晓妮（陕西）',
};

/** 主流英文音色的简写名（FriendlyName 太长，下拉/工具里直接用人名）。 */
const EN_NAMES: Record<string, string> = {
  'en-US-AriaNeural': 'Aria',
  'en-US-GuyNeural': 'Guy',
  'en-US-EmmaMultilingualNeural': 'Emma',
  'en-GB-SoniaNeural': 'Sonia',
};

/** 显示名：中文/英文映射优先；其余从 FriendlyName 截短（去 "Microsoft … Online" 前缀）。 */
function displayName(v: { ShortName: string; FriendlyName?: string }): string {
  const mapped = ZH_NAMES[v.ShortName] ?? EN_NAMES[v.ShortName];
  if (mapped) return mapped;
  const fn = v.FriendlyName ?? '';
  const m = fn.match(/^Microsoft\s+(.+?)(?:\s+Online\b.*)?$/i);
  if (m) return m[1].trim();
  return v.ShortName;
}

const HEALTH_VOICE = 'zh-CN-XiaoxiaoNeural';
const HEALTH_TEXT = '你好';
const HEALTH_TIMEOUT_MS = 8000;

/**
 * 微软 Edge 云端 TTS（简单模式）提供方。
 * node-edge-tts 负责合成，edge-tts-universal 负责音色目录。
 * 健康检测共享试合成结果，失败时退避。
 */
export class EdgeProvider implements TTSProvider {
  readonly kind = 'edge' as const;
  private lib: EdgeLib;
  private reservation?: { take: () => Promise<EdgeSocket | null> };
  private checking?: Promise<ProviderHealth>;
  private healthCache = { at: Number.NEGATIVE_INFINITY, backoff: 30000, ok: true, rateLimited: false, message: '' };

  constructor(lib?: Partial<EdgeLib>, private clock: () => number = () => Date.now()) {
    this.lib = {
      Communicate: lib?.Communicate ?? NodeEdgeCommunicate,
      listVoices: lib?.listVoices ?? libListVoices,
    };
  }

  /** A live reader is already watching. Do only the handshake while the
   * assistant writes its first sentence. One socket, no text, no background
   * reconnect. Only an actual automatic read may claim the reservation. */
  prepareLive(signal: AbortSignal): void {
    if (signal.aborted || this.reservation || this.lib.Communicate !== NodeEdgeCommunicate) return;
    if (!this.healthCache.ok && this.clock() - this.healthCache.at < this.healthCache.backoff) return;
    const connection = new EdgeTTS({ timeout: 4000 })._connectWebSocket().catch(() => null);
    const take = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', discard);
      this.reservation = undefined;
      return connection;
    };
    const discard = () => { void take().then(socket => socket?.terminate()); };
    const timer = setTimeout(discard, 8000);
    timer.unref();
    signal.addEventListener('abort', discard, { once: true });
    this.reservation = { take };
  }

  async listVoices(): Promise<VoiceInfo[]> {
    const all = await this.lib.listVoices();
    const byId = new Map<string, VoiceInfo>();
    for (const v of all) {
      byId.set(v.ShortName, {
        id: v.ShortName,
        name: displayName(v),
        gender: v.Gender ?? '',
        locale: v.Locale ?? '',
      });
    }
    const out: VoiceInfo[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      const v = byId.get(id);
      if (v && !seen.has(id)) { seen.add(id); out.push(v); }
    };
    for (const id of CURATED) push(id);
    for (const v of byId.values()) {
      if (!seen.has(v.id) && (v.locale.startsWith('zh-CN') || v.locale === 'en-US' || v.locale === 'en-GB')) push(v.id);
    }
    return out;
  }

  async *stream(text: string, voice: string, signal?: AbortSignal, timeoutMs?: number, automatic = false): AsyncIterable<ProviderChunk> {
    // 兼容旧配置：provider=edge 但 defaultVoice 还是本地音色名（如「拉菲」）。
    // 非法 id 会让 Edge 以 1007 关闭，这里回退到默认可用的晓晓。
    const voiceId = isValidVoiceId('edge', voice) ? voice : (defaultVoiceFor('edge') || EDGE_FALLBACK_VOICE);
    if (signal?.aborted) return;
    const connection = automatic ? this.reservation?.take() : undefined;
    const c = new this.lib.Communicate(text, { voice: voiceId, signal, timeoutMs, connection });
    const it = c.stream();
    try {
      while (true) {
        if (signal?.aborted) break;
        const { done, value } = await it.next();
        if (done) break;
        if (value.type === 'audio' && value.data && value.data.length > 0) {
          yield { mime: 'audio/mpeg', data: value.data };
        } else if (value.cue) {
          yield { mime: 'audio/meta', data: new Uint8Array(0), cues: [value.cue] };
        }
      }
    } finally {
      try { await it.return?.(undefined); } catch { /* 忽略 */ }
    }
  }

  async health(): Promise<ProviderHealth> {
    if (this.checking) return this.checking;
    const now = this.clock();
    if (now - this.healthCache.at < this.healthCache.backoff) {
      return {
        available: this.healthCache.ok,
        ...(this.healthCache.rateLimited ? { rateLimited: true } : {}),
        ...(this.healthCache.message ? { message: this.healthCache.message } : {}),
      };
    }
    const check = this.checking = this.checkHealth();
    try { return await check; }
    finally {
      this.healthCache.at = this.clock();
      this.checking = undefined;
    }
  }

  private async checkHealth(): Promise<ProviderHealth> {
    try {
      await this.testSynthesis();
      this.healthCache.ok = true;
      this.healthCache.backoff = 30000; // 成功重置
      this.healthCache.rateLimited = false;
      this.healthCache.message = '';
      return { available: true };
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      const rateLimited = /429|rate\s*limit|throttl/i.test(msg);
      this.healthCache.ok = false;
      this.healthCache.rateLimited = rateLimited;
      this.healthCache.message = msg.slice(0, 200);
      this.healthCache.backoff = Math.min(this.healthCache.backoff * 2, 120000); // 30→60→120
      return { available: false, ...(rateLimited ? { rateLimited: true } : {}), message: this.healthCache.message };
    }
  }

  /** 试合成 1 秒"你好"：消费到首块音频即视为可用；限时兜底（定时器必清理，防进程挂起）。 */
  private async testSynthesis(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    try {
      const task = (async () => {
        let got = false;
        for await (const chunk of this.stream(HEALTH_TEXT, HEALTH_VOICE, controller.signal, HEALTH_TIMEOUT_MS)) {
          if (chunk.data && chunk.data.length > 0) { got = true; break; }
        }
        if (!got) throw new Error('试合成未产出音频');
      })();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('试合成超时')), HEALTH_TIMEOUT_MS);
      });
      await Promise.race([task, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort();
    }
  }
}
