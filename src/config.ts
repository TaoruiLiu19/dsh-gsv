import type { Config, ProviderKind, VoicePreset } from './types.js';

/** 默认值（与 Config Schema 保持一致；用于无值/精简宿主兜底）。 */
export const DEFAULT_API_URL = 'http://localhost:9880';
export const DEFAULT_INSTALL_DIR = './GSV-TTS-Lite';
export const DEFAULT_VOICE_REGISTRY_URL = 'https://taoruiliu19.github.io/gsv-market/voices.json';
/** 默认凭据引用名：与 Harness 的 DeepSeek 模型鉴权同名，因此可直接复用已保存的 Key。 */
export const DEFAULT_DEEPSEEK_KEY_REF = 'DEEPSEEK_API_KEY';
export const DEFAULT_CUSTOM_NARRATION_CONCURRENCY = 2;
export const SCHEMA_VERSION = 1;

// Market 1.0.5 duplicated the opening line and included a literal backslash-n.
// Never replace a custom transcript, even if its voice has the same name.
const legacyPrompt = "我们都是小怪兽，有一天会被正义的奥特曼杀死。我们都是小怪兽，有一天会被正义的奥特曼杀死。\\n今天能不能出去玩，知道了，我该睡觉了。晚安，过会儿我就要回家了，可以再陪我玩一会儿吗？能带我出去玩吗？迪士尼就好";
const correctedPrompt = '我们都是小怪兽，有一天会被正义的奥特曼杀死。今天，能不能出去玩？知道了，我该睡觉了。晚安。过会儿我就要回家了，可以再陪我玩一会儿吗？能带我出去玩吗？迪士尼就好。';

export function alignMarketVoice(voice: VoicePreset): VoicePreset {
  if (voice?.source !== 'registry' || voice.id !== 'voice-5cadda94') return voice;
  if (voice.promptText !== legacyPrompt && voice.promptText !== legacyPrompt.replace('\\n', '\n')) return voice;
  return { ...voice, promptText: correctedPrompt };
}

/**
 * DSH 0.2+ 的 `Schema.volatile()` 字段在插件 `apply(config)` 中不是普通值，
 * 而是可读引用 `{ get(): T }`：设置面板保存后宿主就地更新引用，插件无需重载即可读到新值。
 * 这里统一做一次「解引用 + 默认值兜底」，把引用形态或普通形态的配置都归一成快照。
 */
export interface ConfigRef<T> {
  get(): T;
}

/** 判断一个配置值是否是宿主下发的 volatile 引用。 */
export function isConfigRef(value: unknown): value is ConfigRef<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { get?: unknown }).get === 'function'
  );
}

/** 解引用单个配置值；引用缺值时回退 fallback。 */
export function readConfigValue<T>(value: unknown, fallback: T): T {
  if (isConfigRef(value)) {
    const current = value.get();
    return current === undefined ? fallback : (current as T);
  }
  return value === undefined ? fallback : (value as T);
}

/**
 * 未显式选择 provider 时的判定：
 * - 已配置音色预设 → gsv（老用户沿用本地专业模式，声音不变）
 * - 全新安装（无音色）→ edge（云端快速体验，装上即听）
 * 显式选择（含 deepseek）一律尊重，避免把用户切回别的引擎。
 */
export function resolveProviderKind(stored: unknown, voices: readonly VoicePreset[]): ProviderKind {
  if (stored === 'gsv' || stored === 'edge' || stored === 'deepseek' || stored === 'custom') return stored;
  return voices.length > 0 ? 'gsv' : 'edge';
}

/** 读取显式持久化的 provider（未设置时为 undefined），用于迁移守卫判断是否需要写回。 */
export function storedProvider(raw: unknown): unknown {
  return readConfigValue<unknown>(raw, undefined);
}

/**
 * 引擎启动方式：新配置 engineMode 优先；
 * 兼容 5.1.0 开发期的 autoStart（true=常驻，false/缺省=节能）。
 */
export function resolveEngineMode(source: Record<string, unknown>): 'always' | 'eco' {
  const mode = readConfigValue<unknown>(source.engineMode, undefined);
  if (mode === 'always' || mode === 'eco') return mode;
  return readConfigValue<unknown>(source.autoStart, false) === true ? 'always' : 'eco';
}

/** 把 `apply(ctx, config)` 收到的配置（含 volatile 引用）归一为当前生效的普通对象。 */
export function snapshotConfig(raw: unknown): Config {
  const source = (raw ?? {}) as Record<string, unknown>;
  const voices = readConfigValue<VoicePreset[]>(source.voices, []);
  const list = Array.isArray(voices) ? voices.map(alignMarketVoice) : [];
  const timeout = readConfigValue(source.timeout, 30000);
  const budget = readConfigValue<number | null>(source.deepseekAutoCharsPerDay, null);
  const customFormat = readConfigValue<string>(source.customFormat, 'pcm');
  const customNarrationConcurrency = readConfigValue(source.customNarrationConcurrency, DEFAULT_CUSTOM_NARRATION_CONCURRENCY);
  const provider = resolveProviderKind(readConfigValue<unknown>(source.provider, undefined), list);
  const storedVoices = readConfigValue<Record<string, unknown>>(source.voiceByProvider, {});
  const voiceByProvider: Config['voiceByProvider'] = {};
  for (const id of ['edge', 'deepseek', 'custom', 'gsv'] as const) {
    if (typeof storedVoices?.[id] === 'string') voiceByProvider[id] = storedVoices[id];
  }
  return {
    apiUrl: readConfigValue(source.apiUrl, DEFAULT_API_URL),
    voices: list,
    defaultVoice: voiceByProvider[provider] ?? readConfigValue(source.defaultVoice, ''),
    voiceByProvider,
    autoPlay: readConfigValue(source.autoPlay, false),
    liveReply: readConfigValue(source.liveReply, false),
    engineMode: resolveEngineMode(source),
    interruptOnNew: readConfigValue(source.interruptOnNew, true),
    // AbortSignal.timeout / 工具 timeoutMs 都要求正数：非法值回退默认，避免旧配置把插件弄挂
    timeout: Number.isFinite(timeout) && timeout > 0 ? timeout : 30000,
    installDir: readConfigValue(source.installDir, DEFAULT_INSTALL_DIR),
    voiceRegistryUrl: readConfigValue(source.voiceRegistryUrl, DEFAULT_VOICE_REGISTRY_URL),
    schemaVersion: readConfigValue(source.schemaVersion, SCHEMA_VERSION),
    provider,
    deepseekApiKey: String(readConfigValue(source.deepseekApiKey, '') ?? ''),
    deepseekApiKeyEnv: String(readConfigValue(source.deepseekApiKeyEnv, DEFAULT_DEEPSEEK_KEY_REF) ?? ''),
    customBaseUrl: String(readConfigValue(source.customBaseUrl, '')),
    customModel: String(readConfigValue(source.customModel, 'kokoro')),
    customKeyRef: String(readConfigValue(source.customKeyRef, '')),
    customInstructions: String(readConfigValue(source.customInstructions, '')),
    customFormat: customFormat === 'wav' || customFormat === 'mp3' ? customFormat : 'pcm',
    customNarrationConcurrency: Number.isInteger(customNarrationConcurrency) && customNarrationConcurrency >= 1
      && customNarrationConcurrency <= 4 ? customNarrationConcurrency : DEFAULT_CUSTOM_NARRATION_CONCURRENCY,
    gsvSpeed: Math.max(0.5, Math.min(2, Number(readConfigValue(source.gsvSpeed, 1)) || 1)),
    gsvModelManifest: String(readConfigValue(source.gsvModelManifest, '')),
    deepseekAutoCharsPerDay: typeof budget === 'number' && Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : null,
    lexicon: String(readConfigValue(source.lexicon, '') ?? ''),
    quotaDaily: readConfigValue<number | null>(source.quotaDaily, null),
  };
}
