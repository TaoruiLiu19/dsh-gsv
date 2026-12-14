import { HttpError } from './http.js';
import type { Config } from './types.js';

// References identify presets by name only. Paths and transcripts remain in the
// host configuration and are resolved afresh when a chapter is rendered.
export const DELIVERY_PACES = {
  natural: { name: '自然', rate: 1 },
  gentle: { name: '舒缓', rate: 0.89 },
  lively: { name: '轻快', rate: 1.1 },
  measured: { name: '沉稳', rate: 0.95 },
};
type Pace = keyof typeof DELIVERY_PACES;
interface Direction { pace: Pace; prompt: string; singleVoice?: string }
type Directions = Record<string, Direction>;

/** Once a chapter is cast, its voice names must never follow a changed default. */
export function requireNarrationPreset(config: Config, name: string, context = '朗读片段') {
  const preset = typeof name === 'string' && name.trim() ? config.voices.find(item => item.name === name) : undefined;
  if (!preset) {
    throw new HttpError(400, context + '指定的 GSV 音色「' + (name || '未指定') + '」不可用，请恢复原预设或重新选择音色');
  }
  return preset;
}

function reference(config: Config, name: string) {
  const voice = requireNarrationPreset(config, name, '语气设置');
  if (!voice.promptAudioPath?.trim() || !voice.promptText?.trim()) {
    throw new HttpError(400, '语气参考缺少音频或提示文本，请在声音设置中检查音色「' + name + '」');
  }
  return voice;
}

export function parseDirections(value: unknown, config: Config, cast: Record<string, string>): Directions | undefined {
  if (config.provider !== 'gsv' || value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 100) {
    throw new HttpError(400, '角色语气设置无效');
  }
  const entries: [string, Direction][] = [];
  for (const [role, options] of Object.entries(value)) {
    // Source edits and the next chapter can remove a member of the cast.
    if (!Object.hasOwn(cast, role)) continue;
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => key !== 'pace' && key !== 'prompt' && key !== 'singleVoice')) throw new HttpError(400, '角色语气字段无效');
    const { pace = 'natural', prompt = '', singleVoice = '' } = options;
    if (typeof pace !== 'string' || !Object.hasOwn(DELIVERY_PACES, pace)
      || typeof singleVoice !== 'string' || singleVoice.length > 128 || typeof prompt !== 'string' || prompt.length > 128) throw new HttpError(400, '请选择有效的朗读节奏及语气参考');
    if (prompt) reference(config, prompt);
    if (singleVoice && !reference(config, singleVoice).speakerAudioPath?.trim()) {
      throw new HttpError(400, '单字音色缺少参考音频，请在声音设置中检查音色「' + singleVoice + '」');
    }
    if (prompt || singleVoice || pace !== 'natural') {
      entries.push([role, { pace: pace as Pace, prompt, ...(singleVoice ? { singleVoice } : {}) }]);
    }
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function alternateVoice(raw: unknown, role: string, text: string) {
  if (!raw || !Object.hasOwn(raw, role) || !/^[\p{P}\s]*\p{Script=Han}[\p{P}\s]*$/u.test(text)) return;
  return (raw as Directions)[role].singleVoice;
}

export function directedConfig(cfg: Config, raw: unknown, role: string, voice: string, text: string): Config {
  if (cfg.provider !== 'gsv' || !raw || !Object.hasOwn(raw, role)) return cfg;
  const choice = (raw as Directions)[role];
  const style = DELIVERY_PACES[choice.pace];
  if (!style) throw new HttpError(400, '请重新选择角色节奏');
  const usePrompt = !alternateVoice(raw, role, text);
  const source = usePrompt && choice.prompt ? reference(cfg, choice.prompt) : undefined;
  const voices = source ? cfg.voices.map(v => v.name !== voice ? v
    : { ...v, promptAudioPath: source.promptAudioPath, promptText: source.promptText }) : cfg.voices;
  return { ...cfg, voices, gsvSpeed: Math.min(2, Math.max(0.5, Number(((cfg.gsvSpeed ?? 1) * style.rate).toFixed(3)))) };
}
