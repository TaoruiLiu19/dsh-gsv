import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { serveAudioBytes, TTS_API_PATH, type AudioStore } from './audio-store.js';
import { getProviderDescriptor, GSV_ENGINE, PROVIDER_CATALOG } from './catalog.js';
import { enginePaths, type EngineActionResult, type EngineManager } from './engine-manager.js';
import { engineDiagnostics } from './engine-diagnostics.js';
import { waitWithSignal } from './shared-work.js';
import { HttpError, json, readJson, streamResponse } from './http.js';
import { LiveSpeechQueue, type AssistantFrame } from './live-speech.js';
import { FIRST_SEGMENT_MAX_CHARS } from './text-cleaner.js';
import { readNovelStream } from './narration-import.js';
import { resolveNarrationInput, resolveUploadInBatches } from './narration-plan.js';
import { narrationPage, narrationScript, narrationStyle, studioMark } from './narration-page.js';
import type { NarrationTasks } from './narration-tasks.js';
import { companionAssets, type CompanionServer } from './companion/server.js';
import { characterFiles, characterMime } from './companion/atlas.js';
import { verifyModelManifest } from './model-manifest.js';
import type { SpeechStats } from './speech-stats.js';
import { parseLexicon, previewLexicon } from './lexicon.js';
import { type SpeechJob, type TTSService } from './tts.service.js';
import type { Config, ProviderKind } from './types.js';
import type { VoiceRegistryManager } from './voice-registry.js';
import { selectVoice } from './voice-selection.js';
import { defaultGsvVoice } from './voice-manager.js';

interface SessionMessage {
  id?: string;
  content?: { type: string; text?: string }[];
}

interface SessionEvent {
  type: string;
  data?: { message?: SessionMessage };
}

interface Session {
  id: string;
  snapshotEvents(): SessionEvent[];
}

type Method = 'GET' | 'HEAD' | 'POST';
interface RoutesContext {
  sessions: { get(id: string): Session | undefined };
  effect(register: () => (() => void) | void): void;
  on(event: 'session/event', handler: (session: Session, event: SessionEvent) => void): void;
  on(event: 'agent/assistant-stream', handler: (payload: { agent: { session: Session }; frame: AssistantFrame }) => void,
    options: { global: true }): void;
  connection: {
    fetch: {
      register(route: {
        path: string;
        methods: Method[];
        requestBody: 'buffered' | 'streaming';
        fetch(request: Request): Promise<Response>;
      }): void;
    };
  };
}

interface Services {
  config(): Config;
  tts: TTSService;
  audio: AudioStore;
  engine: EngineManager;
  registry: VoiceRegistryManager;
  narration: NarrationTasks;
  companion?: CompanionServer;
  previewText: string;
  startDefaultEngine(config: Config, signal: AbortSignal): Promise<EngineActionResult>;
  stats?: SpeechStats;
  writeVoiceSelection?(patch: ReturnType<typeof selectVoice>): Promise<void>;
}
const MAX_STREAM_TICKETS = 64;
const TICKET_TTL = 60_000;

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function speechText(message?: SessionMessage): string {
  return (message?.content ?? []).filter(part => part.type === 'text').map(part => part.text ?? '').join('');
}

async function* uploadedBytes(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally { reader.releaseLock(); }
}

export function registerPlaybackRoutes(ctx: RoutesContext, services: Services): void {
  const { config, tts, audio, engine, registry, previewText, stats } = services;
  const lifetime = new AbortController();
  const tickets = new Map<string, { job: SpeechJob; expires: number; attempt?: AbortSignal }>();
  const autoplay = new WeakMap<Session, LiveSpeechQueue>();
  let selection = Promise.resolve();
  ctx.effect(() => () => {
    lifetime.abort();
    tickets.clear();
  });

  function route(path: string, methods: Method[], handler: (request: Request) => Response | Promise<Response>,
    requestBody: 'buffered' | 'streaming' = 'buffered'): void {
    ctx.connection.fetch.register({
      path: TTS_API_PATH + path,
      methods,
      requestBody,
      async fetch(request) {
        try {
          const active = new Request(request, { signal: AbortSignal.any([request.signal, lifetime.signal]) });
          active.signal.throwIfAborted();
          if (path.startsWith('/narration/')) {
            await services.narration.ready?.();
            active.signal.throwIfAborted();
          }
          return await handler(active);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof HttpError ? error.status : 500;
          return json({ ok: false, message }, status);
        }
      },
    });
  }

  function sessionById(id: unknown): Session {
    const session = typeof id === 'string' ? ctx.sessions.get(id) : undefined;
    if (!session) throw new HttpError(404, '会话不存在');
    return session;
  }

  if (services.companion) {
    const companion = services.companion;
    for (const asset of companionAssets()) route('/companion' + asset.path, ['GET'], asset.response);
    route('/companion/control', ['GET', 'POST'], request => companion.control(request));
  }

  async function readSpeech(request: Request): Promise<SpeechJob> {
    const body = await readJson(request);
    const id = string(body.messageId);
    let text: string | undefined;
    if (body.sessionId !== undefined || id) {
      const session = sessionById(body.sessionId);
      const event = session.snapshotEvents().find(event => event.type === 'assistant/message' && event.data?.message?.id === id);
      if (!id || !event) throw new HttpError(404, '该会话中没有对应的助手消息');
      text = speechText(event.data?.message);
    } else {
      text = string(body.text);
    }
    return { ...prepare(text ?? ''), followText: body.followText === true };
  }

  function prepare(text: string, snapshot = config()): SpeechJob {
    try { return tts.prepareJob(text, undefined, undefined, undefined, snapshot); }
    catch (error) { throw new HttpError(400, (error as Error).message); }
  }

  function queueWav(job: SpeechJob, attempt?: AbortSignal): Response {
    const now = Date.now();
    for (const [token, value] of tickets) {
      if (value.expires <= now || tickets.size >= MAX_STREAM_TICKETS) tickets.delete(token);
    }
    const token = randomUUID();
    tickets.set(token, { job, expires: now + TICKET_TTL, attempt });
    return json({
      streamUrl: `${TTS_API_PATH}/speak/stream?token=${token}`,
      bubbleText: job.text,
      voiceUsed: typeof job.voice === 'string' ? job.voice : job.voice.name,
    });
  }

  async function* tracked<T>(job: SpeechJob, source: AsyncGenerator<T>, signal: AbortSignal): AsyncGenerator<T> {
    let cancelledAt = 0;
    const abort = () => { cancelledAt = performance.now(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      yield* source;
      if (!signal.aborted) stats?.record(job.config.provider, 'finish');
    } catch (error) {
      if (!signal.aborted) stats?.record(job.config.provider, 'failure');
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) stats?.record(job.config.provider, 'cancel', cancelledAt ? performance.now() - cancelledAt : 0);
    }
  }

  function segments(request: Request, job: SpeechJob): Response {
    const encode = new TextEncoder();
    return streamResponse(request, 'application/x-ndjson; charset=utf-8', async function* (signal) {
      let totalLen = 0;
      try {
        for await (const segment of tracked(job, tts.streamSegments(job, signal), signal)) {
          if (!segment.index) yield encode.encode(JSON.stringify({ type: 'start', total: segment.total }) + '\n');
          totalLen += segment.duration;
          yield encode.encode(JSON.stringify({ type: 'segment', ...segment }) + '\n');
        }
        yield encode.encode(JSON.stringify({ type: 'done', totalLen }) + '\n');
      } catch (error) {
        if (!signal.aborted) yield encode.encode(JSON.stringify({ type: 'error', message: (error as Error).message }) + '\n');
      }
    });
  }

  async function speak(request: Request, job: SpeechJob, attempt?: AbortSignal): Promise<Response> {
    if (attempt) request = new Request(request.url, {
      method: request.method, headers: request.headers, signal: AbortSignal.any([request.signal, attempt]),
    });
    request.signal.throwIfAborted();
    const accept = request.headers.get('accept') ?? '';
    const voiceUsed = typeof job.voice === 'string' ? job.voice : job.voice.name;
    let response;
    if (job.config.provider !== 'edge' && accept.includes('audio/wav')) {
      const cached = tts.cachedComplete(job);
      if (!cached && job.automatic && job.config.provider === 'deepseek' && !tts.hasWavInFlight(job)) {
        stats?.checkAutomaticBudget(job.text, job.config.deepseekAutoCharsPerDay ?? null);
      }
      response = cached
        ? json({ segments: [{ url: cached.audioUrl, duration: cached.duration, bubbleText: job.text }], voiceUsed })
        : queueWav(job, attempt);
    } else if (accept.includes('application/x-ndjson')) {
      response = segments(request, { ...job, followText: job.followText || !accept.includes('audio/wav') });
    } else {
      const result = await tts.synthesizeJobSegments(job, request.signal);
      response = json({ ...result, audioUrl: result.segments[0]?.url ?? null, audioLen: result.totalLen, voiceUsed });
    }
    response.headers.set('X-DSH-GSV-Provider', job.config.provider);
    return response;
  }

  route('/audio', ['GET', 'HEAD'], request => audio.serve(request));
  route('/narration', ['GET'], () => new Response(narrationPage, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
  } }));
  route('/narration.css', ['GET'], () => new Response(narrationStyle, { headers: {
    'Content-Type': 'text/css; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
  } }));
  route('/narration.js', ['GET'], () => new Response(narrationScript, { headers: {
    'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
  } }));
  route('/narration/mark.svg', ['GET'], () => new Response(studioMark, { headers: {
    'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
  } }));
  // Register only bundled artwork. Neither the player nor settings needs to open the book archive.
  const artwork = (file: string, mime: string) => {
    route('/' + file, ['GET', 'HEAD'], async request => {
      const art = await openAsBlob(new URL('../docs/images/' + file, import.meta.url));
      return new Response(request.method === 'HEAD' ? null : art, { headers: {
        'Content-Type': mime, 'Content-Length': String(art.size),
        'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      } });
    });
  };
  artwork('whalesong-ascii.gif', 'image/gif');
  for (const file of characterFiles) artwork('xijing/' + file, characterMime(file));
  for (const name of ['xijing', 'dafeiyu', 'dragon', 'claude', 'gemini']) artwork('xijing/thumbs/' + name + '.png', 'image/png');
  const sample = (file: string) => async (request: Request) => {
    const clip = await readFile(new URL('../docs/images/' + file, import.meta.url));
    const response = serveAudioBytes(request, clip.length, 'audio/mpeg', (start, end) =>
      new Blob([clip.subarray(start, end + 1)]).stream());
    response.headers.set('Cache-Control', 'private, max-age=86400');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    return response;
  };
  route('/narration/demo.mp3', ['GET', 'HEAD'], sample('novel-three-voices.mp3'));
  route('/welcome.mp3', ['GET', 'HEAD'], sample('welcome-zh-cn.mp3'));
  route('/narration/preview', ['POST'], async request => {
    const input = await readJson(request);
    const resolved = input.autoRoles === true ? resolveNarrationInput(input, () => undefined) : input;
    return json(await services.narration.preview(resolved, request.signal));
  });
  route('/narration/start', ['POST'], async request => {
    const input = await readJson(request);
    const history = input.autoRoles === true && input.from !== undefined ? services.narration.speakerHistory(input.from) : undefined;
    const resolved = input.autoRoles === true ? resolveNarrationInput(input, () => undefined, history) : input;
    return json(await services.narration.submit(resolved, request.signal), 202);
  });
  route('/narration/book/upload', ['POST'], async request => {
    const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/octet-stream') throw new HttpError(415, '请选择要上传的小说文件');
    const query = new URL(request.url).searchParams;
    const name = query.get('name');
    if (!name?.trim() || name.length > 255 || /[\u0000-\u001f]/u.test(name) || !request.body) {
      throw new HttpError(400, '请选择有效的小说文件');
    }
    const media = request.body;
    const provider = query.get('provider') || undefined;
    if (provider && !getProviderDescriptor(provider)) throw new HttpError(400, '无效的语音提供方');
    const size = request.headers.get('content-length');
    const from = query.get('from') || undefined;
    const history = from ? services.narration.speakerHistory(from) : undefined;
    const novel = await readNovelStream(name, () => uploadedBytes(media), request.signal, size === null ? undefined : Number(size));
    const first = from ? services.narration.nextAttachmentChapter(from, novel.fingerprint) : 1;
    if (first === undefined) throw new HttpError(409, '续导请选择原来的同一份小说文件');
    if (first > novel.chapters.length) throw new HttpError(409, '此文件的全部章节已导入');
    const chapters = await resolveUploadInBatches(novel.chapters, first, request.signal, history);
    const task = await services.narration.submitBook(chapters, { from, provider,
      draft: !from && query.get('draft') === '1' ? true : undefined, bookTitle: from ? undefined : novel.bookTitle },
      request.signal, { fingerprint: novel.fingerprint, chapter: first, total: novel.chapters.length, cover: novel.cover, automatic: true });
    return json(task, 202);
  }, 'streaming');
  route('/narration/audition', ['POST'], async request => json(await services.narration.audition(await readJson(request), request.signal)));
  route('/narration/status', ['GET'], async request => {
    const query = new URL(request.url).searchParams;
    const after = Number(query.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, '无效的播放位置');
    const id = query.get('id');
    if (query.get('wait') === '1') await services.narration.waitForProgress(id, after, request.signal);
    return json(services.narration.status(id, after, query.get('details') !== '0' && after === 0));
  });
  route('/narration/cancel', ['POST'], async request => json(services.narration.cancel((await readJson(request)).id)));
  route('/narration/listening', ['POST'], async request => json(services.narration.saveListeningProgress(await readJson(request))));
  route('/narration/book/cancel', ['POST'], async request => json(services.narration.cancelBook((await readJson(request)).id)));
  route('/narration/book/retry', ['POST'], async request => json(services.narration.retryBook((await readJson(request)).id), 202));
  route('/narration/book/recast', ['POST'], async request => {
    const { id, cast } = await readJson(request);
    return json(services.narration.recastBook(id, cast), 202);
  });
  route('/narration/book/pronunciation', ['POST'], async request => {
    const { id, pronunciation } = await readJson(request);
    return json(services.narration.pronounceBook(id, pronunciation), 202);
  });
  route('/narration/book/publish', ['POST'], async request => {
    const input = await readJson(request);
    const edits = Object.fromEntries(['script', 'cast', 'provider', 'title', 'pauseMs', 'fallbackVoice', 'speed', 'pronunciation', 'directions']
      .filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
    return json(Object.keys(edits).length ? await services.narration.submitDraft(input.id, edits, request.signal)
      : await services.narration.submitAllDrafts(input.id, request.signal), 202);
  });
  route('/narration/book', ['POST'], async request => {
    const input = await readJson(request);
    return json(await services.narration.exportBook(input.id, request.signal, input.format, input.speed));
  });
  route('/narration/book/encoding', ['GET'], request => {
    const query = new URL(request.url).searchParams;
    return json(services.narration.bookEncoding(query.get('id'), query.get('version'), query.get('speed')));
  });
  route('/narration/book/audio', ['GET', 'HEAD'], request => services.narration.serveBook(request));
  route('/narration/library/cleanup', ['POST'], async request =>
    json(await services.narration.cleanHistory((await readJson(request)).confirm, request.signal)));
  route('/narration/library', ['GET'], () => json(services.narration.library()));
  route('/narration/audio', ['GET', 'HEAD'], request => services.narration.serveArchivedAudio(request));
  route('/narration/warmup', ['POST'], async request => {
    const body = await readJson(request);
    const snapshot = config();
    if (body.defaultVoice === true) {
      if (body.voices !== undefined) throw new HttpError(400, '默认音色和指定音色只能选择一种');
      const voice = defaultGsvVoice(snapshot);
      if (!voice) throw new HttpError(400, '请先在声音设置中添加 GSV 音色。');
      return json({ results: await tts.warmupNarrationVoices([voice], snapshot, request.signal) });
    }
    const input = body.voices;
    if (!Array.isArray(input) || !input.length || input.length > 20
      || input.some(name => typeof name !== 'string' || !name.trim() || name.length > 128)) {
      throw new HttpError(400, '请选择 1–20 个 GSV 角色音色');
    }
    const voices = [...new Set<string>(input)].map(name => {
      const voice = snapshot.voices.find(preset => preset.name === name);
      if (!voice) throw new HttpError(400, `找不到 GSV 音色“${name}”`);
      return voice;
    });
    return json({ results: await tts.warmupNarrationVoices(voices, snapshot, request.signal) });
  });
  route('/speak', ['POST'], async request => speak(request, await readSpeech(request)));
  route('/speak/stream', ['GET'], request => {
    const token = new URL(request.url).searchParams.get('token') ?? '';
    const ticket = tickets.get(token);
    tickets.delete(token);
    if (!ticket || ticket.expires <= Date.now() || ticket.attempt?.aborted) throw new HttpError(404, '朗读流已过期，请重新点击朗读');
    const active = ticket.attempt ? new Request(request, { signal: AbortSignal.any([request.signal, ticket.attempt]) }) : request;
    return streamResponse(active, 'audio/wav', signal => tracked(ticket.job, tts.liveWav(ticket.job, signal), signal));
  });
  route('/speak/full', ['POST'], async request => {
    const job = await readSpeech(request);
    return json({ ...await tts.complete(job, request.signal), bubbleText: job.text, voiceUsed: typeof job.voice === 'string' ? job.voice : job.voice.name });
  });

  route('/engine/status', ['GET'], async request => json(await engine.status(config(), request.signal)));
  let checking = false;
  route('/engine/diagnostics', ['GET'], async request => {
    if (checking) throw new HttpError(429, '正在检查本机环境，请稍后再试。');
    checking = true;
    const deadline = AbortSignal.timeout(9000);
    const active = AbortSignal.any([request.signal, deadline]);
    try {
      const report = await waitWithSignal(engineDiagnostics(config(), engine, active), active);
      return json(report);
    } catch {
      if (deadline.aborted) throw new HttpError(504, '环境检查超时，请检查安装盘是否可用后重试。');
      throw new HttpError(503, '无法完成环境检查，请核对引擎路径和地址后重试。');
    } finally { checking = false; }
  });
  route('/engine/model-integrity', ['GET'], async request => {
    const settings = config();
    try {
      return json(await verifyModelManifest(enginePaths(settings.installDir).models, settings.gsvModelManifest, request.signal));
    } catch (error) { throw new HttpError(422, (error as Error).message); }
  });
  route('/metrics', ['GET', 'POST'], async request => {
    if (request.method === 'GET') return json(stats?.snapshot() ?? {});
    const { provider, firstAudioMs } = await readJson(request);
    if (typeof provider !== 'string' || !getProviderDescriptor(provider)
      || typeof firstAudioMs !== 'number' || !Number.isFinite(firstAudioMs) || firstAudioMs < 0 || firstAudioMs > 600000) {
      throw new HttpError(400, '无效的首音指标');
    }
    stats?.record(provider as ProviderKind, 'firstAudio', firstAudioMs);
    return json({ ok: true });
  });
  route('/engine/start', ['POST'], async request => json(await services.startDefaultEngine(config(), request.signal)));
  route('/engine/stop', ['POST'], async () => json(await engine.stop()));

  const provider = (value: unknown, fallback = config().provider): ProviderKind =>
    typeof value === 'string' && getProviderDescriptor(value) ? value as ProviderKind : fallback;
  route('/provider/catalog', ['POST'], () => json({
    providers: PROVIDER_CATALOG, engines: [GSV_ENGINE], current: config().provider,
  }));
  route('/settings/voice', ['POST'], async request => {
    if (!services.writeVoiceSelection) throw new HttpError(503, '声音设置不可写');
    const input = await readJson(request);
    if (typeof input.provider !== 'string' || !getProviderDescriptor(input.provider) ||
      (input.voice !== undefined && typeof input.voice !== 'string')) {
      throw new HttpError(400, '请选择有效的语音提供方和音色');
    }
    const job = selection.then(async () => {
      request.signal.throwIfAborted();
      const patch = selectVoice(config(), input.provider as ProviderKind, input.voice as string | undefined);
      await services.writeVoiceSelection!(patch);
      return patch;
    });
    selection = job.then(() => {}, () => {});
    return json(await job);
  });
  route('/provider/voices', ['POST'], async request => {
    const kind = provider((await readJson(request)).provider);
    return json({ provider: kind, voices: await tts.listVoices(kind) });
  });
  route('/provider/health', ['POST'], async request => {
    const kind = provider((await readJson(request)).provider);
    return json({ provider: kind, ...await tts.health(kind) });
  });
  route('/provider/preview', ['POST'], async request => {
    const body = await readJson(request);
    const voice = string(body.voice);
    if (!voice) throw new HttpError(400, '缺少云端音色 id');
    const current = config().provider;
    const kind = provider(body.provider, current === 'gsv' ? 'edge' : current);
    const audio = await tts.synthesize(previewText, voice, request.signal, kind);
    return json({ audioUrl: audio.audioUrl, audioLen: audio.audioLen, voiceUsed: voice, bubbleText: previewText });
  });
  route('/lexicon/preview', ['POST'], async request => {
    const body = await readJson(request);
    const text = string(body.text);
    if (!text) throw new HttpError(400, '缺少 text');
    const cfg = config();
    const lexicon = typeof body.lexicon === 'string' ? body.lexicon : cfg.lexicon;
    return json({ provider: cfg.provider, ...previewLexicon(text, parseLexicon(lexicon), cfg.provider) });
  });
  route('/preview', ['POST'], async request => {
    const body = await readJson(request);
    const voice = body.voice as Record<string, unknown> | undefined;
    const speakerAudioPath = string(voice?.speakerAudioPath);
    const promptAudioPath = string(voice?.promptAudioPath);
    if (!speakerAudioPath || !promptAudioPath) throw new HttpError(400, '试听需要参考音频与提示音频路径');
    const name = string(voice?.name) ?? '试听音色';
    const mix = voice?.speakerMix;
    if (mix !== undefined && (!mix || typeof mix !== 'object' || Array.isArray(mix)
      || Object.entries(mix).some(([path, weight]) => !path.trim() || typeof weight !== 'number'
        || !Number.isFinite(weight) || weight <= 0))) throw new HttpError(400, '请检查音色融合路径与权重');
    const noise = voice?.noiseScale;
    if (noise !== undefined && (typeof noise !== 'number' || !Number.isFinite(noise) || noise < 0 || noise > 2))
      throw new HttpError(400, '请将音色噪声设在 0 到 2 之间');
    // Custom lines belong exclusively to the explicit GSV audition. Never
    // forward them to the currently selected cloud provider or save in settings.
    if (body.sample !== undefined && (typeof body.sample !== 'string' || body.sample.length > 120)) {
      throw new HttpError(400, '试听文本最多 120 个字符');
    }
    const sample = string(body.sample) || (body.language === 'en' ? 'Hi, welcome back. How was your day?' : previewText);
    const audio = await tts.synthesize(sample, {
      name, speakerAudioPath, promptAudioPath, promptText: string(voice?.promptText) ?? '',
      speakerMix: mix as Record<string, number> | undefined, noiseScale: noise,
    }, request.signal, 'gsv');
    return json({ audioUrl: audio.audioUrl, audioLen: audio.audioLen, voiceUsed: name, bubbleText: sample });
  });
  route('/registry/list', ['POST'], async request => {
    const body = await readJson(request);
    return json(await registry.list(body.bundledOnly === true ? '' : string(body.registryUrl), request.signal));
  });
  route('/registry/sample', ['POST'], async request => {
    const { id, revision, confirm } = await readJson(request);
    if (typeof id !== 'string' || !id || typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision)) {
      throw new HttpError(400, '请从市场选择要试听的音色');
    }
    return json(await registry.sample(id, revision, confirm === true, request.signal));
  });
  route('/registry/install', ['POST'], async request => {
    const { id, confirm, revision } = await readJson(request);
    if (typeof id !== 'string' || !id) throw new HttpError(400, '缺少 id');
    if (revision !== undefined && (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))) {
      throw new HttpError(400, '无效的清单版本');
    }
    return json(await registry.install(id, confirm === true, revision));
  });
  route('/registry/remove', ['POST'], async request => {
    const { id, deleteFiles } = await readJson(request);
    if (typeof id !== 'string' || !id) throw new HttpError(400, '缺少 id');
    return json(await registry.remove(id, deleteFiles !== false));
  });

  function queue(session: Session) {
    let queue = autoplay.get(session);
    if (!queue) {
      queue = new LiveSpeechQueue();
      autoplay.set(session, queue);
    }
    return queue;
  }

  route('/autoplay/poll', ['POST'], async request => {
    const { sessionId, sinceSeq, revision, waitMs, skipAttempt } = await readJson(request);
    const session = sessionById(sessionId);
    const state = queue(session);
    const watch = typeof waitMs === 'number' && Number.isSafeInteger(waitMs);
    if (watch && typeof revision === 'number' && sinceSeq === state.sequence && config().autoPlay) {
      await state.waitForChange(revision, waitMs, request.signal);
      if (sessionById(sessionId) !== session) throw new HttpError(409, '会话已切换');
    }
    const settings = config();
    const latest = state.sequence;
    const control = {
      ...(watch ? { revision: state.revision } : {}),
      ...(state.cancelled.length ? { cancelled: state.cancelled } : {}),
    };
    if (!settings.autoPlay || !Number.isSafeInteger(sinceSeq) || Number(sinceSeq) > latest) {
      return json({ seq: latest, ...control });
    }
    const remaining = state.items.filter(item => item.seq > Number(sinceSeq)
      && (!skipAttempt || item.attemptId !== skipAttempt));
    const last = remaining.at(-1);
    const next = settings.interruptOnNew
      ? last?.attemptId ? remaining.find(item => item.attemptId === last.attemptId) : last
      : remaining[0];
    if (!next) return json({ seq: latest, ...control });
    const ahead = watch && settings.liveReply && next.attemptId && next.config?.provider === settings.provider
      && (settings.provider === 'edge' || settings.provider === 'gsv');
    return json({ seq: next.seq, messageId: next.messageId, attemptId: next.attemptId,
      ...(ahead ? { canPrepareNext: true } : {}), ...control });
  });
  route('/autoplay/speak', ['POST'], async request => {
    const { sessionId, seq, messageId, ahead, compact } = await readJson(request);
    const settings = config();
    if (!settings.autoPlay) throw new HttpError(409, '自动朗读已关闭');
    const queue = autoplay.get(sessionById(sessionId));
    const item = queue?.items.find(item => item.seq === seq && item.messageId === messageId);
    if (!queue || !item) throw new HttpError(404, '这条自动朗读消息已过期');
    if (ahead && (!item.attemptId || !settings.liveReply || item.config?.provider !== settings.provider
      || (settings.provider !== 'edge' && settings.provider !== 'gsv'))) {
      throw new HttpError(409, '当前引擎不预合成下一句');
    }
    // Only current clients that can advance the cursor opt in. Follow mode,
    // interactive playback and non-Edge providers retain their segment boundaries.
    if (ahead && compact === true && settings.provider === 'edge' && request.headers.get('accept')?.includes('audio/wav')) {
      const batch = queue.edgeBatch(item);
      if (batch.seq !== item.seq) {
        const job = prepare(batch.text, item.config);
        if (job.text.length <= FIRST_SEGMENT_MAX_CHARS) {
          const response = await speak(request, { ...job, automatic: true }, item.signal);
          response.headers.set('X-DSH-GSV-Through-Seq', String(batch.seq));
          return response;
        }
      }
    }
    return speak(request, { ...prepare(item.text, item.config), automatic: true }, item.signal);
  });
  ctx.on('session/event', (session, event) => {
    const settings = config();
    if (!settings.autoPlay || event.type !== 'assistant/message') return;
    const message = event.data?.message;
    const text = speechText(message);
    if (!message?.id || !text.trim()) return;
    queue(session).commit(message.id, text, settings.liveReply);
  });
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const settings = config();
    if (!ctx.sessions.get(agent.session.id)) return;
    if (settings.autoPlay && settings.liveReply) {
      const state = queue(agent.session);
      state.accept(frame, settings);
      if (frame.type === 'start' && settings.provider === 'edge' && state.liveReaderSignal) {
        tts.prepareLiveEdge?.(AbortSignal.any([lifetime.signal, state.liveReaderSignal]));
      }
    } else autoplay.get(agent.session)?.accept(frame, settings);
  }, { global: true });
}
