import type { VoicePreset, Config } from './types.js';

/** The workbench can use local narration while regular replies still use another provider. */
export function defaultGsvVoice(config: Config): VoicePreset | undefined {
  const name = config.provider === 'gsv' ? config.defaultVoice : config.voiceByProvider?.gsv;
  return config.voices.find(voice => voice.name === name) ?? config.voices[0];
}

/**
 * 音色预设查询。构造时传入配置读取函数而不是配置快照：
 * DSH 0.2+ 的设置保存是 volatile 就地更新，读函数能始终拿到最新音色列表。
 */
export class VoiceManager {
  constructor(private getConfig: () => Config) {}

  private voices(): VoicePreset[] {
    const voices = this.getConfig().voices;
    return Array.isArray(voices) ? voices : [];
  }

  list(): VoicePreset[] {
    return this.voices();
  }

  /** 按名称精确查找；找不到返回 undefined，不回落。用于用户显式指定的音色。 */
  find(name?: string): VoicePreset | undefined {
    return name ? this.voices().find((v) => v.name === name) : undefined;
  }

  get(name?: string): VoicePreset | undefined {
    const list = this.voices();
    if (name) {
      const named = list.find((v) => v.name === name);
      if (named) return named;
    }
    const defaultName = this.getConfig().defaultVoice;
    if (defaultName) {
      const fallback = list.find((v) => v.name === defaultName);
      if (fallback) return fallback;
    }
    return list[0];
  }

  get defaultName(): string {
    return this.getConfig().defaultVoice;
  }
}
