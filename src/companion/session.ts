import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { HttpError } from '../http.js';
import { candidate, cleanLine, emotions, readDecision, sample, type Line, type Mode } from './policy.js';
import type { Director } from './director.js';

export const leaseMs = 900;
const preparingLeaseMs = 4_000;
const liveMs = 8_000;
const fadeMs = 1_180;
const positions = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];
const modes: Mode[] = ['suggest', 'confirm', 'auto'];
const characters = ['xijing', 'dafeiyu', 'dragon', 'claude', 'gemini'] as const;
export type Layout = { character: typeof characters[number]; anchor: string; scale: number; volume: number; x: number; y: number; motion: 'system' | 'full' | 'reduce' };
export const defaultLayout: Layout = { character: 'xijing', anchor: positions[0], scale: 1, volume: 0.8, x: 0, y: 0, motion: 'system' };
type Clip = { bytes: Uint8Array; duration: number };
type Job = {
  id: string; line: Line; viewer?: string; topic?: string; deadline: number; test?: boolean;
  clip?: Clip; owner?: string; permitUntil?: number; started?: number; ended?: number; energy?: number;
};
type Dependencies = {
  voices(): string[];
  speech(text: string, voice: string, signal: AbortSignal): Promise<Clip>;
  warm(voice: string, signal: AbortSignal): Promise<boolean>;
};

function bounded(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, '无效的画面或音量设置');
  return Math.max(min, Math.min(max, value));
}

export class CompanionSession {
  layout = { ...defaultLayout };
  mode: Mode = 'suggest';
  cloud = false;
  voice = '';
  armed = false;
  muted = true;
  private message = '已停用';
  private sessionId = randomUUID();
  private generation = 0;
  private output?: { id: string; until: number };
  private readonly listeners = new Set<() => void>();
  private task?: { controller: AbortController; topic?: string; phase: 'warm' | 'speech' | 'director' };
  private suggestion?: Job;
  private job?: Job;
  private lastEnd = -Infinity;
  private starts: number[] = [];
  private viewers = new Map<string, number>();
  private topics = new Map<string, number>();
  private spoken = new Map<string, number>();
  private seen = new Map<string, number>();
  private negative = new Map<string, number>();
  private protectUntil = 0;
  private counts = { received: 0, local: 0, played: 0 };

  constructor(private readonly deps: Dependencies, private readonly director: Director) {}

  onOutputChange(notify: () => void) {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  }

  private wakeOutput() {
    for (const notify of this.listeners) notify();
  }

  private sweep(now = performance.now(), claimant?: string) {
    // A busy host can delay a poll while synthesizing. Only the same OBS
    // instance may recover, and only before any playback permission was given.
    const preparing = this.task?.phase === 'speech' || (this.job && this.job.permitUntil === undefined);
    const grace = preparing && (!claimant || claimant === this.output?.id) ? preparingLeaseMs - leaseMs : 0;
    if (this.output && this.output.until + grace <= now) {
      this.output = undefined;
      this.invalidate('OBS 连接断开');
    }
    if (this.suggestion && this.suggestion.deadline <= now) {
      this.suggestion = undefined;
      this.message = '建议已过期';
    }
    const playing = this.job;
    if (!playing) return;
    if (playing.ended !== undefined) {
      if (now - playing.ended >= fadeMs) this.job = undefined;
    } else if (playing.started === undefined ? now >= playing.deadline
      : now - playing.started > (playing.clip!.duration + 3) * 1000) {
      this.invalidate('播放已超时');
    }
  }

  state() {
    const now = performance.now();
    this.sweep(now);
    const { suggestion } = this;
    return {
      mode: this.mode, cloud: this.cloud, cloudAvailable: this.director.available(),
      armed: this.armed, muted: this.muted, connected: Boolean(this.output), warming: this.task?.phase === 'warm', layout: this.layout,
      voices: this.deps.voices(), voice: this.voice, note: this.message, counts: this.counts,
      usage: this.director.snapshot(this.sessionId),
      suggestion: suggestion && { ...suggestion.line, id: suggestion.id, remaining: Math.max(0, suggestion.deadline - now) },
      preview: this.presentation(),
    };
  }

  configure(input: Record<string, unknown>) {
    if (input.mode !== undefined) {
      const mode = input.mode as Mode;
      if (!modes.includes(mode)) throw new HttpError(400, '无效的互动模式');
      if (this.mode !== mode) this.invalidate('已切换互动模式');
      this.mode = mode;
    }
    if (input.cloud !== undefined) {
      if (input.cloud === true && !this.director.available()) throw new HttpError(409, '未配置专用 DEEPSEEK_LIVE_API_KEY');
      const cloud = input.cloud === true;
      if (this.cloud !== cloud) this.invalidate(cloud ? '已允许云端导演' : '已切到本地');
      this.cloud = cloud;
    }
    if (input.voice !== undefined) {
      if (typeof input.voice !== 'string' || (input.voice && !this.deps.voices().includes(input.voice))) {
        throw new HttpError(400, '请选择已安装的 GSV 音色');
      }
      if (this.voice !== input.voice) this.invalidate('已切换音色');
      this.voice = input.voice;
    }
    const { character, anchor, scale, volume, x, y, motion } = input;
    this.layout = {
      character: characters.find(name => name === character) ?? this.layout.character,
      anchor: typeof anchor === 'string' && positions.includes(anchor) ? anchor : this.layout.anchor,
      scale: scale === undefined ? this.layout.scale : bounded(scale, 0.6, 1.5),
      volume: volume === undefined ? this.layout.volume : bounded(volume, 0, 1),
      x: x === undefined ? this.layout.x : bounded(x, 0, 0.35),
      y: y === undefined ? this.layout.y : bounded(y, 0, 0.35),
      motion: motion === 'full' || motion === 'reduce' || motion === 'system' ? motion : this.layout.motion,
    };
    this.wakeOutput();
  }

  open() {
    if (!this.armed) this.sessionId = randomUUID();
    this.armed = true;
    this.muted = false;
    this.message = '本地试播已启用';
    this.wakeOutput();
  }

  stop(message = '已闭麦') {
    this.muted = true;
    this.invalidate(message);
  }

  close() {
    this.stop('已停用');
    this.armed = false;
    this.cloud = false;
    this.output = undefined;
  }

  disconnect() {
    this.output = undefined;
    this.invalidate('正在等待 OBS 重新连接');
  }

  private invalidate(message: string) {
    if (this.job?.started !== undefined && this.job.ended === undefined) this.lastEnd = performance.now();
    this.generation += 1;
    this.task?.controller.abort();
    this.job = this.suggestion = undefined;
    this.message = message;
    this.wakeOutput();
  }

  preview() {
    this.sweep();
    return this.presentation();
  }

  private presentation() {
    const job = this.job;
    return { generation: this.generation, layout: this.layout,
      line: job?.started === undefined ? undefined : { ...job.line, id: job.id, ending: job.ended !== undefined, energy: job.energy ?? 0 } };
  }

  exchange(id: string, active: boolean) {
    const now = performance.now();
    this.sweep(now, active ? id : undefined);
    if (!active && this.output?.id === id) this.disconnect();
    if (active && (!this.output || this.output.id === id)) this.output = { id, until: now + leaseMs };
    const primary = active && this.output?.id === id;
    const job = this.job;
    return { ...this.presentation(), primary, muted: !this.armed || this.muted,
      job: primary && job?.clip && job.owner === id && job.started === undefined
        ? { ...job.line, id: job.id, remaining: Math.max(0, job.deadline - now) } : undefined };
  }

  audio(id: string, jobId: string): Uint8Array | undefined {
    this.sweep();
    const job = this.job;
    if (!this.muted && this.output?.id === id && job?.owner === id && job.id === jobId && job.started === undefined) return job.clip?.bytes;
  }

  report(id: string, jobId: string, event: unknown, energy: unknown): boolean {
    const now = performance.now();
    this.sweep(now);
    const job = this.job;
    if (this.muted || this.output?.id !== id || job?.id !== jobId || job.owner !== id || !job.clip
      || job.ended !== undefined) return false;
    if (event === 'permit' && job.started === undefined && job.permitUntil === undefined && now < job.deadline
      && this.output.until > now) {
      job.permitUntil = Math.min(now + 500, job.deadline);
      return true;
    }
    if (event === 'started' && job.started === undefined && job.permitUntil !== undefined && now < job.permitUntil) {
      job.started = now;
      this.counts.played++;
      this.message = 'OBS 正在播放';
      if (!job.test) {
        this.starts.push(now);
        if (job.viewer) this.viewers.set(job.viewer, now);
        if (job.topic) this.topics.set(job.topic, now);
        this.spoken.set(job.line.text, now);
      }
      return true;
    }
    if (event === 'energy' && job.started !== undefined && typeof energy === 'number' && Number.isFinite(energy)) {
      job.energy = Math.max(0, Math.min(1, energy));
      return true;
    }
    if (event === 'ended' && job.started !== undefined) {
      job.ended = now;
      job.energy = 0;
      this.lastEnd = now;
      this.message = '已播放';
      return true;
    }
    if (event === 'audio-error') this.invalidate('OBS 无法加载或解码音频，请检查浏览器源');
    if (event === 'layout-error') this.invalidate('OBS 气泡排版不下，请缩短台词或调整大小');
    if (event === 'error') this.invalidate('OBS 播放启动失败');
    return false;
  }

  private ready() {
    this.sweep();
    if (!this.armed || this.muted) throw new HttpError(409, '请先启用本地试播或解除闭麦');
    if (!this.output) throw new HttpError(409, '请先连接 OBS 浏览器源');
    if (this.task || this.job) throw new HttpError(409, '当前已有一条语音任务');
    return this.output.id;
  }

  private async render(job: Job) {
    const owner = this.ready();
    const controller = new AbortController();
    this.task = { controller, topic: job.topic, phase: 'speech' };
    const generation = this.generation;
    try {
      const available = job.deadline - performance.now();
      if (available < 100) throw new HttpError(409, '台词已过期');
      this.message = 'GSV 正在合成';
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.ceil(available))]);
      const clip = await this.deps.speech(job.line.text, this.voice, signal);
      this.sweep();
      if (generation !== this.generation) return;
      signal.throwIfAborted();
      if (this.output?.id !== owner || performance.now() >= job.deadline) throw new HttpError(409, '台词已过期');
      if (!clip.bytes.length || !Number.isFinite(clip.duration) || clip.duration <= 0 || clip.duration > 30) {
        throw new HttpError(422, '测试台词音频时长无效');
      }
      this.job = { ...job, clip, owner };
      this.message = '等待 OBS 开始播放';
      this.wakeOutput();
    } catch (error) {
      if (generation !== this.generation) return;
      this.message = error instanceof HttpError ? error.message : 'GSV 合成失败或超时，请检查引擎和音色';
      throw new HttpError(422, this.message);
    } finally {
      if (this.task?.controller === controller) this.task = undefined;
    }
  }

  async test(text: unknown, emotion: unknown) {
    const spoken = cleanLine(text);
    if (!spoken || !emotions.includes(emotion as Line['emotion'])) throw new HttpError(400, '请输入不超过 32 字的纯文本，并选择情绪');
    this.suggestion = undefined;
    await this.render({ id: randomUUID(), line: { text: spoken, emotion: emotion as Line['emotion'] },
      deadline: performance.now() + 30_000, test: true });
  }

  async warm(signal: AbortSignal) {
    this.sweep();
    if (this.task || this.job || this.suggestion) throw new HttpError(409, '请等当前任务结束后再预热');
    const controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal]);
    this.task = { controller, phase: 'warm' };
    this.message = 'GSV 正在静音试合成';
    try {
      const ok = await this.deps.warm(this.voice, active);
      active.throwIfAborted();
      if (!ok) throw new HttpError(422, 'GSV 预热未收到语音，请检查引擎和音色');
      this.message = 'GSV 音色已预热，静音试合成成功';
    } catch (error) {
      if (controller.signal.aborted) return;
      this.message = error instanceof HttpError ? error.message : '未完成 GSV 预热，请检查引擎和音色';
      throw new HttpError(422, this.message);
    } finally {
      if (this.task?.controller === controller) this.task = undefined;
    }
  }

  async submit(value: unknown, viewerValue: unknown) {
    const now = performance.now();
    this.sweep(now);
    this.counts.received++;
    const input = candidate(value);
    if (!input) { this.message = '已过滤或跳过'; return; }
    const viewer = typeof viewerValue === 'string' && /^[\p{L}\p{N}_-]{1,32}$/u.test(viewerValue) ? viewerValue : '模拟观众';
    if (input.topic === 'protect') {
      if (this.negative.size >= 32) this.negative.clear();
      for (const [name, time] of this.negative) if (now - time > 10_000) this.negative.delete(name);
      this.negative.set(viewer, now);
      if (this.negative.size >= 3) this.protectUntil = now + 120_000;
      if (now < this.protectUntil) {
        // The third viewer can arrive before either async stage has a job.
        // Invalidate its generation even if the provider ignores cancellation.
        if (this.task?.topic === 'protect' || this.suggestion?.topic === 'protect'
          || (this.job?.topic === 'protect' && this.job.started === undefined)) {
          this.invalidate('此话题暂歇');
        }
        this.message = '此话题暂歇';
        return;
      }
    }
    if (this.task || this.job || this.suggestion) { this.message = '已跳过，有一条任务正在处理'; return; }
    if (this.mode !== 'suggest') this.ready();
    if (this.armed && this.muted) { this.message = '已闭麦'; return; }
    this.starts = this.starts.filter(at => now - at < 60_000);
    const cooling = (map: Map<string, number>, key: string, limit: number) => now - (map.get(key) ?? -Infinity) < limit;
    if (this.starts.length >= 4 || now - this.lastEnd < 4_000 || cooling(this.viewers, viewer, 30_000)
      || cooling(this.topics, input.topic, 60_000) || cooling(this.seen, input.simple, 10_000)) {
      this.message = '已去重或仍在冷却'; return;
    }
    for (const map of [this.viewers, this.topics, this.spoken, this.seen]) {
      for (const [key, at] of map) if (now - at > 600_000) map.delete(key);
      if (map.size > 256) map.delete(map.keys().next().value!);
    }
    this.seen.set(input.simple, now);
    let line = input.local;
    const choices = input.choices.filter(pick => !cooling(this.spoken, pick.text, 600_000));
    if (line && cooling(this.spoken, line.text, 600_000)) line = undefined;
    let draft: Line | undefined = line;
    if (draft) this.counts.local++;
    if (!draft && this.cloud && (this.mode !== 'auto' || choices.length)) {
      const controller = new AbortController();
      this.task = { controller, topic: input.topic, phase: 'director' };
      const generation = this.generation;
      this.message = '导演正在判断';
      try {
        const result = await this.director.decide(input.text, choices, this.mode, this.sessionId, controller.signal);
        if (generation !== this.generation) return;
        draft = readDecision(result, this.mode, choices, input.text);
      } catch (error) {
        if (generation !== this.generation) return;
        this.message = error instanceof HttpError ? error.message : '导演请求失败或超时';
        return;
      } finally {
        if (this.task?.controller === controller) this.task = undefined;
      }
    }
    if (!draft || cooling(this.spoken, draft.text, 600_000) || now + liveMs <= performance.now()) {
      this.message = '本条保持安静'; return;
    }
    const job: Job = { id: randomUUID(), line: { text: draft.text, emotion: draft.emotion },
      viewer, topic: input.topic, deadline: now + liveMs };
    if (this.mode === 'auto') await this.render(job);
    else { this.suggestion = job; this.message = this.mode === 'suggest' ? '已有本地建议' : '等待主播确认'; }
  }

  async approve(id: unknown, edited: unknown) {
    this.sweep();
    const job = this.suggestion;
    if (this.mode !== 'confirm' || !job || job.id !== id) throw new HttpError(409, '此建议已过期或不能播放');
    const text = edited === undefined ? job.line.text : cleanLine(edited);
    if (!text) throw new HttpError(400, '编辑后的台词不符合要求');
    this.suggestion = undefined;
    await this.render({ ...job, line: { ...job.line, text } });
  }

  dismiss() { this.suggestion = undefined; this.message = '已跳过建议'; }
  static readonly sample = sample;
}
