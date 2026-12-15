import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { copyFile, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AudioStore } from './audio-store.js';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { Config, VoicePreset, VoiceRegistry, VoiceRegistryPkg } from './types.js';

/** 单文件下载硬上限（独立于清单声明，防超限）。 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** 允许的音频后缀白名单。 */
export const ALLOWED_EXT = ['.wav', '.mp3', '.ogg', '.flac', '.m4a'];
/** 音色 id 白名单。 */
export const ID_RE = /^[a-z0-9][a-z0-9-_]*$/;
/** sha256 十六进制串。 */
const SHA_RE = /^[0-9a-f]{64}$/;

export type RegistrySource = 'bundled' | 'remote';

export interface RegistryListEntry extends VoiceRegistryPkg {
  installed: boolean;
  /** Bind the selection to the exact files, origin, usage rights and transcript displayed. */
  revision: string;
  /** Additional public hosts, derived locally for specific built-in assets only. */
  mirrors: string[];
  /** 逐音色免确认标记：只认随包清单里的显式 trusted 声明。 */
  trusted: boolean;
}

export interface RegistryListResult {
  source: RegistrySource;
  trusted: boolean;
  version: string;
  voices: RegistryListEntry[];
}

export interface RegistryInstallResult {
  ok: boolean;
  /** 阶段 1 需要确认时置 true（信任边界外不下载任何字节） */
  needsConfirm?: boolean;
  pkg?: VoiceRegistryPkg;
  voice?: VoicePreset;
  /** 安装后的完整音色列表（供客户端立即刷新下拉/列表，不依赖宿主同步） */
  voices?: VoicePreset[];
  message: string;
}

export interface RegistryRemoveResult {
  ok: boolean;
  /** 卸载后的完整音色列表 */
  voices?: VoicePreset[];
  message: string;
}

export interface RegistryFetchers {
  /** 拉取文本（清单）。 */
  fetchText(url: string): Promise<string>;
  /** 下载二进制（音频）。 */
  fetchBinary(url: string): Promise<Buffer>;
}

/** 包内离线清单路径（编译后 lib/ 同级的 docs/voices.json）。 */
export function bundledManifestPath(): string {
  const here = fileURLToPath(new URL('.', import.meta.url)); // .../lib/
  return resolve(here, '..', 'docs', 'voices.json');
}

/** 包内随插件分发的音色素材目录（docs/voices/）。 */
export function bundledVoicesDir(): string {
  const here = fileURLToPath(new URL('.', import.meta.url)); // .../lib/
  return resolve(here, '..', 'docs', 'voices');
}

/**
 * 清单 URL 若指向包内素材（文件名与 docs/voices/ 下文件一致），直接返回本地路径。
 * 包内音色离线安装：不依赖外部 CDN 网络（TLS/断网都不影响），sha256 照常校验。
 */
export function resolveBundledFile(url: string): string | null {
  try {
    const base = basename(new URL(url).pathname);
    const p = join(bundledVoicesDir(), base);
    return existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

function revision(pkg: VoiceRegistryPkg, trusted: boolean): string {
  return createHash('sha256').update(JSON.stringify([
    pkg.id, pkg.name, pkg.author, pkg.license, trusted, pkg.speaker, pkg.prompt,
    pkg.sha256.speaker, pkg.sha256.prompt, pkg.promptText,
  ])).digest('hex');
}

function extension(url: string): string {
  const ext = extname(httpsUrl(url).pathname).toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) throw new Error('音频后缀不允许: ' + (ext || '(无)'));
  return ext;
}

// A public release may not ship the recordings themselves. Only the two
// project repositories are eligible for the alternate transport. Never pass
// remote manifest paths, signed queries or user-defined URLs to a mirror.
function alternateSources(url: string, bundled: boolean): string[] {
  if (!bundled) return [];
  const raw = /^https:\/\/raw\.githubusercontent\.com\/TaoruiLiu19\/(dsh-gsv\/master\/docs|gsv-market\/main)\/voices\/([a-z0-9_-]+\.mp3)$/.exec(url);
  const page = /^https:\/\/taoruiliu19\.github\.io\/gsv-market\/voices\/([a-z0-9_-]+\.mp3)$/.exec(url);
  if (!raw && !page) return [];
  const plugin = raw?.[1] === 'dsh-gsv/master/docs';
  const repo = plugin ? 'dsh-gsv' : 'gsv-market';
  const ref = plugin ? 'master' : 'main';
  const file = (plugin ? 'docs/' : '') + 'voices/' + (raw?.[2] ?? page![1]);
  return [
    `https://cdn.jsdelivr.net/gh/TaoruiLiu19/${repo}@${ref}/${file}`,
    `https://api.github.com/repos/TaoruiLiu19/${repo}/contents/${file}?ref=${ref}`,
  ];
}

function transportFailure(error: unknown): boolean {
  const cause = (error as Error)?.cause as NodeJS.ErrnoException | undefined;
  const code = cause?.code ?? (error as NodeJS.ErrnoException)?.code ?? '';
  return (error as Error)?.name === 'TimeoutError' || (error as Error)?.message === 'fetch failed'
    || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(code)
    || /拉取失败: HTTP (502|503|504)$/.test((error as Error)?.message ?? '');
}

function sampleName(pkg: VoiceRegistryPkg): string {
  return 'market_' + pkg.sha256.speaker + extension(pkg.speaker);
}

async function fileDigest(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

function bounded(label: string, limit: number, hash?: ReturnType<typeof createHash>): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.byteLength;
      if (size > limit) return done(new Error(label + '超限（' + size + ' > ' + limit + ' 字节）'));
      hash?.update(chunk);
      done(null, chunk);
    },
    flush(done) { done(size ? undefined : new Error(label + '为空')); },
  });
}

function httpsUrl(value: string | URL, base?: URL): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('仅允许不含凭据的 HTTPS 地址');
  return url;
}

async function responseStream(response: Response, label: string, limit: number): Promise<Readable> {
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || size > limit || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error(label + '拉取失败: HTTP ' + response.status);
    if (size > limit) throw new Error(label + '超限（' + size + ' > ' + limit + ' 字节）');
    throw new Error(label + '为空');
  }
  return Readable.from(response.body as unknown as AsyncIterable<Uint8Array>);
}

async function manifestText(source: Readable): Promise<string> {
  let text = '';
  const decoder = new TextDecoder();
  await pipeline(source, bounded('清单', MAX_MANIFEST_BYTES), async (chunks) => {
    for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
  });
  return text + decoder.decode();
}

/**
 * 网络层重试：仅当 fetch 抛异常（连接/TLS/超时等抖动）时重试，最多 attempts 次；
 * 仅对临时网关错误和连接异常重试，404 等确定性错误直接返回。
 */
export async function fetchRetry(
  fetchImpl: (url: string) => Promise<Response>,
  url: string,
  attempts = 3,
  signal?: AbortSignal,
): Promise<Response> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    signal?.throwIfAborted();
    try {
      const response = await fetchImpl(url);
      if (i === attempts || ![502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel().catch(() => {});
    } catch (e) {
      signal?.throwIfAborted();
      last = e;
    }
    if (i < attempts) await sleep(1000 * i, undefined, { signal });
  }
  throw last;
}

/** 清单结构校验：schema、id/name 唯一、https 直链、sha256 格式。 */
export function validateManifest(raw: unknown): VoiceRegistry {
  const m = raw as VoiceRegistry;
  const errors: string[] = [];
  if (!m || typeof m !== 'object') throw new Error('清单格式错误：非对象');
  if (m.schema !== 1) errors.push(`schema 必须为 1（实际 ${String(m.schema)}）`);
  if (typeof m.version !== 'string' || !m.version) errors.push('缺少 version');
  if (!Array.isArray(m.voices)) errors.push('缺少 voices 数组');
  if (Array.isArray(m.voices)) {
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const [i, v] of m.voices.entries()) {
      const where = `voices[${i}]`;
      if (!v || typeof v !== 'object') {
        errors.push(`${where} 非对象`);
        continue;
      }
      if (typeof v.id !== 'string' || !ID_RE.test(v.id)) {
        errors.push(`${where}.id 非法（须匹配 ${ID_RE}）`);
      } else if (ids.has(v.id)) {
        errors.push(`${where}.id 重复: ${v.id}`);
      } else {
        ids.add(v.id);
      }
      if (typeof v.name !== 'string' || !v.name.trim()) {
        errors.push(`${where}.name 缺失`);
      } else if (names.has(v.name)) {
        errors.push(`${where}.name 重复: ${v.name}`);
      } else {
        names.add(v.name);
      }
      if (v.author !== undefined && typeof v.author !== 'string') errors.push(`${where}.author 非法`);
      if (v.promptText !== undefined && typeof v.promptText !== 'string') errors.push(`${where}.promptText 非法`);
      if (typeof v.license !== 'string' || !v.license) errors.push(`${where}.license 缺失`);
      if (typeof v.speaker !== 'string' || !v.speaker.startsWith('https://')) {
        errors.push(`${where}.speaker 必须为 https:// 直链`);
      }
      if (typeof v.prompt !== 'string' || !v.prompt.startsWith('https://')) {
        errors.push(`${where}.prompt 必须为 https:// 直链`);
      }
      const s = (v as VoiceRegistryPkg).sha256;
      if (!s || typeof s.speaker !== 'string' || !SHA_RE.test(s.speaker)) {
        errors.push(`${where}.sha256.speaker 非法`);
      }
      if (!s || typeof s.prompt !== 'string' || !SHA_RE.test(s.prompt)) {
        errors.push(`${where}.sha256.prompt 非法`);
      }
      if (v.trusted !== undefined && typeof v.trusted !== 'boolean') {
        errors.push(`${where}.trusted 必须为布尔值`);
      }
    }
  }
  if (errors.length) throw new Error('清单校验失败：' + errors.join('；'));
  return m as VoiceRegistry;
}

/**
 * 音色注册表核心（工具与 HTTP 路由共享）。
 *
 * 信任规则（A+ 混合模式）：
 * - 只有随包 docs/voices.json 中显式标记 trusted: true 的音色免确认；包内清单本身不再自动授予信任。
 * - 远端清单中的新增音色，以及包内未标记 trusted 的音色，一律两阶段确认；远端自报 trusted 无效。
 * - 合并逻辑：以 id 为键，包内优先（保留随包清单中的 trusted 状态），远端只补充新 id。
 */
export class VoiceRegistryManager {
  private mutations: Promise<unknown> = Promise.resolve();

  constructor(
    private opts: {
      getConfig: () => Config;
      /** 持久化配置补丁（settings.update(ns, patch)），volatile 配置就地热更新 */
      writeConfig: (patch: Partial<Config>) => Promise<void>;
      fetchers?: Partial<RegistryFetchers>;
      fetch?: typeof fetch;
      audio?: AudioStore;
    },
  ) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(operation);
    this.mutations = result.catch(() => {});
    return result;
  }

  private async remoteStream(url: string, label: string, limit: number, timeout: number, signal?: AbortSignal, attempts = 3): Promise<Readable> {
    const request = this.opts.fetch ?? fetch;
    let target = httpsUrl(url);
    const rawContents = target.hostname === 'api.github.com' && target.pathname.includes('/contents/');
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await fetchRetry(u => request(u, {
        headers: { 'Cache-Control': 'no-cache', ...(rawContents ? { Accept: 'application/vnd.github.raw+json' } : {}) },
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      }), target.href, attempts, signal);
      const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location');
      if (!next) return responseStream(response, label, limit);
      await response.body?.cancel().catch(() => {});
      target = httpsUrl(next, target);
    }
    throw new Error(label + '重定向次数过多');
  }

  /**
   * 解析清单（A+ 混合模式）：
   * - 始终加载包内清单（显式 trusted 音色的唯一来源）
   * - 有 voiceRegistryUrl 时，额外拉取远端清单并合并：包内音色优先（保留 trusted），远端只补充新 id
   * - 无 voiceRegistryUrl 时，仅用包内清单
   */
  private async resolveRegistry(registryUrl?: string, installing?: string, signal?: AbortSignal): Promise<{
    source: RegistrySource;
    trusted: boolean;
    manifest: VoiceRegistry;
    bundledIds: Set<string>;
    trustedIds: Set<string>;
  }> {
    signal?.throwIfAborted();
    // 始终加载包内清单
    const bundledPath = bundledManifestPath();
    if (!existsSync(bundledPath)) throw new Error('包内清单缺失: ' + bundledPath);
    const bundledText = await manifestText(createReadStream(bundledPath));
    const bundledManifest = validateManifest(JSON.parse(bundledText));
    const bundledIds = new Set(bundledManifest.voices.map((v) => v.id));
    const trustedIds = new Set(bundledManifest.voices.filter((v) => v.trusted === true).map((v) => v.id));

    const url = (registryUrl ?? this.opts.getConfig().voiceRegistryUrl ?? '').trim();
    // Bundled entries always take precedence. Installing one must not depend on a second manifest fetch.
    if (!url || (installing && bundledIds.has(installing))) {
      return {
        source: 'bundled', trusted: bundledManifest.trusted === true, manifest: bundledManifest, bundledIds, trustedIds,
      };
    }

    if (!url.startsWith('https://')) throw new Error('voiceRegistryUrl 必须为 https:// 地址');
    const injected = this.opts.fetchers?.fetchText;
    const source = injected ? Readable.from([Buffer.from(await injected(url))])
      : await this.remoteStream(url, '清单', MAX_MANIFEST_BYTES, 20000, signal);
    const remoteText = await manifestText(source);
    const remoteManifest = validateManifest(JSON.parse(remoteText));

    // A+ 合并：包内音色优先（trusted），远端只补充包内未收录的新 id
    const remoteOnly = remoteManifest.voices.filter((v) => !bundledIds.has(v.id));
    const merged: VoiceRegistry = {
      schema: remoteManifest.schema,
      version: remoteManifest.version,
      trusted: false,
      voices: [...bundledManifest.voices, ...remoteOnly],
    };
    return { source: 'remote', trusted: false, manifest: merged, bundledIds, trustedIds };
  }

  /** 市场列表：拉取清单并标注已安装状态与 per-voice 信任标记。 */
  async list(registryUrl?: string, signal?: AbortSignal): Promise<RegistryListResult> {
    const { source, trusted, manifest, trustedIds, bundledIds } = await this.resolveRegistry(registryUrl, undefined, signal);
    const installed = new Set(
      this.opts.getConfig().voices.filter((v) => v.source === 'registry' && v.id).map((v) => v.id as string),
    );
    return {
      source,
      trusted,
      version: manifest.version,
      voices: manifest.voices.map((v) => ({
        ...v, installed: installed.has(v.id), trusted: trustedIds.has(v.id), revision: revision(v, trustedIds.has(v.id)),
        mirrors: [...new Set([v.speaker, v.prompt].flatMap(url => alternateSources(url, bundledIds.has(v.id)))
          .map(address => new URL(address).hostname))],
      })),
    };
  }

  /** The caller can select a listed recording, never an arbitrary URL or filesystem path.
   * Sample the source without synthesizing, starting an engine or writing user settings. */
  sample(id: string, expected: string, confirmed: boolean, signal: AbortSignal) {
    return this.serialize(async () => {
      signal.throwIfAborted();
      const audio = this.opts.audio;
      if (!audio) throw new Error('试听缓存不可用');
      const { manifest, bundledIds, trustedIds } = await this.resolveRegistry(undefined, id, signal);
      const pkg = manifest.voices.find(v => v.id === id);
      const trusted = trustedIds.has(id);
      if (!pkg || expected !== revision(pkg, trusted)) throw new Error('音色信息已变化，请刷新市场后重新试听');
      if (!trusted && !confirmed) throw new Error('请先核对来源与许可并确认试听');
      signal.throwIfAborted();
      const name = sampleName(pkg);
      if (audio.has(name)) {
        const cached = join(audio.directory, name);
        if (await fileDigest(cached).catch(() => '') === pkg.sha256.speaker) return { audioUrl: audio.urlFor(name) };
        rmSync(cached, { force: true });
      }
      const pending = audio.temporaryPath(name);
      try {
        await this.downloadPart(pkg, 'speaker', bundledIds.has(id), pending, signal);
        signal.throwIfAborted();
        return { audioUrl: audio.publish(name, pending).url };
      } finally {
        rmSync(pending, { force: true });
      }
    });
  }

  /**
   * 安装（两阶段幂等）：
   * - 仅随包清单中显式 trusted: true 的音色免确认；其余音色需二次确认。
   * - 需确认时第一段返回 needsConfirm，不下载任何字节；
   * - confirm 后才下载 → sha256 校验 → 原子落盘 → 写 Config.voices。
   */
  install(id: string, confirm: boolean, expected?: string): Promise<RegistryInstallResult> {
    return this.serialize(() => this.installVoice(id, confirm, expected));
  }

  private async installVoice(id: string, confirm: boolean, expected?: string): Promise<RegistryInstallResult> {
    const { manifest, bundledIds, trustedIds } = await this.resolveRegistry(undefined, id);
    const pkg = manifest.voices.find((v) => v.id === id);
    if (!pkg) return { ok: false, message: `清单中不存在音色 "${id}"` };

    const needsConfirm = !trustedIds.has(id);
    if (expected === undefined ? needsConfirm : expected !== revision(pkg, !needsConfirm)) {
      return { ok: false, message: '音色版本凭据缺失或已变化，请刷新市场后携带 revision 重新确认' };
    }
    if (needsConfirm && !confirm) {
      return { ok: false, needsConfirm: true, pkg, message: `该音色未标记为随包可信（或来自远端清单），需要确认后安装` };
    }

    const conflicts = (v: VoicePreset) => v.name === pkg.name && !(v.source === 'registry' && v.id === id);
    const conflict = '已有同名音色，请先为原预设改名';
    if (this.opts.getConfig().voices.some(conflicts)) return { ok: false, message: conflict };
    let staging: string | undefined;
    let published: string | undefined;
    try {
      const dir = this.voiceDir(pkg.id);
      const base = resolve(dir, '..');
      mkdirSync(base, { recursive: true });
      staging = mkdtempSync(join(base, '.stage-'));
      const files = await this.stage(pkg, staging, bundledIds.has(id));
      mkdirSync(dir, { recursive: true });
      const revision = join(dir, 'revision-' + basename(staging).slice('.stage-'.length));
      renameSync(staging, revision);
      published = revision;
      const voice: VoicePreset = {
        name: pkg.name, id: pkg.id, source: 'registry', promptText: pkg.promptText,
        speakerAudioPath: join(revision, files.speaker), promptAudioPath: join(revision, files.prompt),
      };
      const cfg = this.opts.getConfig();
      if (cfg.voices.some(conflicts)) throw new Error(conflict);
      const next = [
        ...cfg.voices.filter((v) => !(v.source === 'registry' && v.id === pkg.id)),
        voice,
      ];
      await this.opts.writeConfig({ voices: next });
      return { ok: true, pkg, voice, voices: next, message: '已安装音色 "' + pkg.name + '"' };
    } catch (e) {
      if (published) rmSync(published, { recursive: true, force: true });
      return { ok: false, message: String((e as Error)?.message ?? e) };
    } finally {
      if (staging) rmSync(staging, { recursive: true, force: true });
    }
  }

  /** 卸载：仅限 source:'registry'，按 id 精确匹配；defaultVoice 悬空一并清空；deleteFiles 限定在 voices 目录内。 */
  remove(id: string, deleteFiles: boolean): Promise<RegistryRemoveResult> {
    return this.serialize(() => this.removeVoice(id, deleteFiles));
  }

  private async removeVoice(id: string, deleteFiles: boolean): Promise<RegistryRemoveResult> {
    const cfg = this.opts.getConfig();
    const voice = cfg.voices.find((v) => v.id === id);
    if (!voice) return { ok: false, message: `未安装音色 "${id}"` };
    if (voice.source !== 'registry') {
      return { ok: false, message: `音色 "${voice.name}" 为自定义音色，注册表卸载仅限注册表安装的音色` };
    }
    const next = cfg.voices.filter((v) => !(v.id === id && v.source === 'registry'));
    const patch: Partial<Config> = { voices: next };
    if (cfg.voiceByProvider?.gsv === voice.name) {
      patch.voiceByProvider = { ...cfg.voiceByProvider, gsv: '' };
    }
    if (cfg.provider === 'gsv' && cfg.defaultVoice === voice.name) patch.defaultVoice = '';
    await this.opts.writeConfig(patch);
    if (deleteFiles) {
      const dir = this.voiceDir(id);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
    return { ok: true, voices: next, message: `已卸载音色 "${voice.name}"` };
  }

  private async stage(pkg: VoiceRegistryPkg, staging: string, bundled: boolean) {
    const files = { speaker: 'speaker' + extension(pkg.speaker), prompt: 'prompt' + extension(pkg.prompt) };
    for (const part of ['speaker', 'prompt'] as const) {
      const url = pkg[part];
      // When both roles use the same verified recording, keep two independent
      // files but do not risk a second network transfer of the same bytes.
      if (part === 'prompt' && url === pkg.speaker && pkg.sha256.prompt === pkg.sha256.speaker) {
        await copyFile(join(staging, files.speaker), join(staging, files.prompt));
        continue;
      }
      await this.downloadPart(pkg, part, bundled, join(staging, files[part]));
    }
    return files;
  }

  private async downloadPart(pkg: VoiceRegistryPkg, part: 'speaker' | 'prompt', bundled: boolean,
    target: string, signal?: AbortSignal) {
    const url = pkg[part];
    const audio = this.opts.audio;
    // The recording approved for preview may still be available. Verify the bytes
    // again when installing and always write an independent, durable file.
    const cached = part === 'speaker' && audio?.has(sampleName(pkg)) ? join(audio.directory, sampleName(pkg)) : null;
    const installed = part === 'speaker' && signal ? await this.installedSpeaker(pkg) : null;
    const local = cached ?? (bundled ? resolveBundledFile(url) : null) ?? installed;
    const injected = this.opts.fetchers?.fetchBinary;
    const alternatives = alternateSources(url, bundled);
    const attempts = local || injected ? 1 : Math.max(2, alternatives.length + 1);
    for (let i = 0; i < attempts; i++) {
      signal?.throwIfAborted();
      const hash = createHash('sha256');
      // A file switch is allowed only on transport failure. Use a fresh stream
      // and hash on each attempt, including a timeout after response headers.
      const address = alternatives[i - 1] ?? url;
      let receiving = false;
      try {
        const source = local ? createReadStream(local)
          : injected ? Readable.from([await injected(url)])
          : await this.remoteStream(address, part + ' 文件', MAX_FILE_BYTES,
            alternatives.length ? 25000 : 60000, signal, alternatives.length ? 1 : 3);
        receiving = true;
        await pipeline(source, bounded(part + ' 文件', MAX_FILE_BYTES, hash),
          createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
      } catch (error) {
        signal?.throwIfAborted();
        if (local || injected || !transportFailure(error)) throw error;
        // For other catalogs fetchRetry has already handled pre-header retries.
        if (i + 1 >= attempts || (!alternatives.length && !receiving)) {
          throw new Error('录音下载失败，请检查网络后重试（' + httpsUrl(address).hostname + '）', { cause: error });
        }
        if (receiving) rmSync(target, { force: true });
        continue;
      }
      const actual = hash.digest('hex');
      const expected = pkg.sha256[part];
      if (actual !== expected) {
        throw new Error(part + ' sha256 校验失败（期望 ' + expected.slice(0, 12) + '…，实际 ' + actual.slice(0, 12) + '…）');
      }
      return;
    }
    throw new Error('录音下载中断');
  }

  /** After a restart, an installed preset can still play its original recording
   * offline. Only consider files laid out by this installer and verify the digest
   * before publishing, even if the preset was edited in the meantime. */
  private async installedSpeaker(pkg: VoiceRegistryPkg): Promise<string | null> {
    const cfg = this.opts.getConfig();
    const preset = cfg.voices.find(v => v.source === 'registry' && v.id === pkg.id);
    if (!preset?.speakerAudioPath || !cfg.installDir) return null;
    const path = resolve(preset.speakerAudioPath);
    const rev = basename(resolve(path, '..'));
    if (!/^revision-[a-zA-Z0-9_-]+$/.test(rev)
      || path !== join(this.voiceDir(pkg.id), rev, 'speaker' + extension(pkg.speaker))) return null;
    try {
      if (!lstatSync(path).isFile()) return null;
      return await fileDigest(path) === pkg.sha256.speaker ? path : null;
    } catch { return null; }
  }

  /** 安装/删除目录：resolve 后必须仍位于 <installDir>/voices/ 之下。 */
  private voiceDir(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`非法音色 id: ${id}`);
    const base = resolve(this.opts.getConfig().installDir, 'voices');
    const dir = join(base, id);
    const prefix = base + sep;
    if (dir !== base && !dir.startsWith(prefix)) throw new Error(`非法安装路径: ${id}`);
    return dir;
  }
}
