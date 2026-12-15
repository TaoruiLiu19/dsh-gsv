import { alternateVoice, directedConfig, parseDirections, requireNarrationPreset } from './narration-delivery.js';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { TTS_API_PATH, type AudioStore } from './audio-store.js';
import { getProviderDescriptor } from './catalog.js';
import { HttpError } from './http.js';
import { compileLexicon, parseLexicon } from './lexicon.js';
import { NarrationArchive, NARRATION_ID } from './narration-archive.js';
import type { EpubCover } from './narration-epub.js';
import { prepareNarrationBook, writeNarrationAudio, type NarrationAudioRange } from './narration-export.js';
import { NarrationM4bExports, prepareM4bBook } from './narration-m4b.js';
import { MAX_AUTOMATIC_BOOK_CHAPTERS, MAX_BOOK_BATCH_CHAPTERS, MAX_WORKBENCH_UPLOAD_CHAPTERS, narrationLineAt, narrationSpeed, needsNarrationVoices, planNarration, type NarrationPart, type NarrationPlan,
  type NarrationSpeakerHistory } from './narration-plan.js';
import { splitIntoSegments } from './segmenter.js';
import { TextCleaner } from './text-cleaner.js';
import type { NarrationLookahead, TTSService } from './tts.service.js';
import type { Config, ProviderKind, VoiceInfo } from './types.js';

interface PlayedPart extends NarrationPart {
  url: string;
  duration: number;
  pauseBefore?: number;
  archived?: { key: string; range: NarrationAudioRange };
}
type ChapterCheckpoint = Pick<PlayedPart, 'duration' | 'pauseBefore'> & { archived: NonNullable<PlayedPart['archived']> };
interface ArchivedClip { file: string; range: NarrationAudioRange; duration: number; }
type Status = 'draft' | 'queued' | 'rendering' | 'complete' | 'failed' | 'cancelled';
interface AttachmentChapter { fingerprint: string; chapter: number; total?: number; }
interface BookAttachment extends AttachmentChapter { cover?: EpubCover; automatic?: boolean; }
interface BookPronunciation { value: string; started: number; }
interface Task {
  id: string;
  book: string;
  chapter: number;
  attachment?: AttachmentChapter;
  bookPronunciation?: BookPronunciation;
  pronunciationOnly?: boolean;
  reuseFrom?: string;
  input: Record<string, unknown>;
  plan: NarrationPlan;
  format: 'mp3' | 'wav';
  masterAudio?: boolean;
  abort: AbortController;
  status: Status;
  parts: PlayedPart[];
  duration: number;
  started: number;
  renderStarted?: number;
  ended?: number;
  firstAudioMs?: number;
  audioUrl?: string;
  filename?: string;
  error?: string;
  running?: Promise<void>;
  progressListeners?: Set<() => void>;
  batch?: symbol;
}

const MAX_ACTIVE = 3;
const MAX_TASKS = 48;
const EDGE_WINDOW = 16;
const EDGE_GROUP_CHARS = 480;
const EDGE_GROUP_PARTS = 8;
const EDGE_LOOKAHEAD_CHAPTERS = 2;
const AUDITION_MAX_CHARS = 80;
const MAX_BOOK_PRONUNCIATION = 4000;
type Clip = Awaited<ReturnType<TTSService['synthesizeNarrationPart']>>;
type ClipResult = { clip: Clip } | { error: unknown };
type ArchivedTask = Omit<Task, 'abort' | 'running' | 'audioUrl' | 'plan' | 'batch' | 'progressListeners'> & {
  provider: ProviderKind;
  plan: Omit<NarrationPlan, 'config'>;
};

interface ChapterEntry extends Pick<Task, 'id' | 'chapter' | 'attachment' | 'started' | 'status' | 'format' | 'filename'> {
  title: string;
  provider: ProviderKind;
  roles: string[];
  needsReview?: true;
}

interface BookEntry {
  latest: ChapterEntry;
  latestScript?: ChapterEntry;
  title?: { value: string; started: number };
  pronunciation?: BookPronunciation;
  chapters: Map<number, ChapterEntry>;
  latestByProvider: Map<ProviderKind, ChapterEntry>;
}

interface ListeningProgress { id: string; chapter: number; seconds: number; seenAt: number; finished: boolean; }

interface NarrationSubmission { config: Config; customVoices: readonly VoiceInfo[]; }
interface QueuedChapter { batch: symbol; config: Config; chapter: number; }

function parseBookPronunciation(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_BOOK_PRONUNCIATION) {
    throw new HttpError(400, '本书发音词典最多支持 4000 个字符');
  }
  const lines = value.trim().split(/\r?\n/u).map(line => line.trim());
  for (const [index, line] of lines.entries()) {
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const rule = /^([^=]+?)\s*(?:=>|=)\s*(.+)$/u.exec(line);
    if (!rule || !rule[1].trim() || !rule[2].trim() || rule[1].trim() === rule[2].trim()
      || /[\u0000-\u001f\p{Surrogate}]/u.test(line)) {
      throw new HttpError(400, `发音词典第 ${index + 1} 行请填写不同的“词语=读法”`);
    }
  }
  return lines.join('\n');
}

function withBookPronunciation(config: Config, pronunciation: unknown): Config {
  if (typeof pronunciation !== 'string' || !pronunciation) return config;
  return { ...config, lexicon: [config.lexicon, `[${config.provider}]`, pronunciation].join('\n') };
}

function sameRecordedClip(part: PlayedPart | undefined, previous: PlayedPart) {
  return Boolean(part?.archived && previous.archived && part.archived.key === previous.archived.key
    && part.archived.range.length === previous.archived.range.length
    && part.archived.range.sampleRate === previous.archived.range.sampleRate && part.duration === previous.duration);
}

function compactClipText(part: NarrationPart) { return part.text.replace(/\s+/gu, ''); }

function edgeWindowKey(voice: string, text: string) { return JSON.stringify([voice, text]); }

export class NarrationTasks {
  private readonly tasks = new Map<string, Task>();
  private readonly books = new Map<string, BookEntry>();
  private readonly queued = new Map<string, Map<string, QueuedChapter>>();
  private readonly active = new Set<Task>();
  private disposing = false;
  private historyLoaded = false;
  private readonly archive: NarrationArchive;
  private readonly m4b: NarrationM4bExports;
  private readonly releaseArchive: () => void;
  private readonly archivedParts = new Map<string, ArchivedClip>();

  constructor(private readonly config: () => Config, private readonly tts: TTSService, private readonly audio: AudioStore,
    private readonly origin: () => string | undefined = () => undefined, archiveDirectory?: string) {
    this.archive = new NarrationArchive(audio, archiveDirectory);
    this.releaseArchive = audio.registerArchive((key, request) => {
      let clip = this.archivedParts.get(key);
      // An open chapter may outlive even the cross-book reuse cache.
      if (!clip) for (const task of this.tasks.values()) {
        const part = task.parts.find(part => part.archived?.key === key);
        if (part?.archived && task.filename) {
          clip = { file: task.filename, range: part.archived.range, duration: part.duration };
          break;
        }
      }
      if (!clip) return;
      this.recentReads.set(clip.file.slice(6, -4), Date.now());
      return this.archive.servePart(request, clip.file, clip.range);
    });
    this.m4b = new NarrationM4bExports(join(this.archive.directory, 'exports'));
  }

  private loading?: Promise<void>;
  private readonly recentReads = new Map<string, number>();
  private cleanupRunning = false;
  private readonly importing = new Set<string>();
  private readonly pending = new Set<Promise<unknown>>();

  // Only store chapter summaries. A record containing a script, configuration,
  // or the complete list of clips is read lazily by lookup().
  private catalog() {
    return JSON.stringify([...this.books].map(([id, book]) => [id, {
      ...book, chapters: [...book.chapters], latestByProvider: [...book.latestByProvider],
    }]));
  }

  private restoreCatalog(text?: string) {
    if (!text) return false;
    try {
      const books = new Map<string, BookEntry>(JSON.parse(text));
      for (const [id, book] of books) {
        if (!NARRATION_ID.test(id) || !NARRATION_ID.test(book.latest.id)) return false;
        book.chapters = new Map(book.chapters);
        book.latestByProvider = new Map(book.latestByProvider);
        for (const entry of [book.latest, book.latestScript, ...book.chapters.values(), ...book.latestByProvider.values()]) {
          if (entry?.status === 'queued' || entry?.status === 'rendering') entry.status = 'failed';
        }
      }
      for (const [id, book] of books) this.books.set(id, book);
      this.historyLoaded = true;
      return true;
    } catch { return false; }
  }

  // DSH routes and tools await this barrier before exposing any archive state.
  ready(): Promise<void> {
    if (this.historyLoaded) return Promise.resolve();
    return this.loading ??= this.loadHistoryAsync().finally(() => { this.loading = undefined; });
  }

  private async loadHistoryAsync() {
    if (this.restoreCatalog(await this.archive.catalogText())) return;
    const config = this.config();
    for await (const saved of this.archive.history<ArchivedTask>(true)) {
      if (this.disposing) return;
      if (this.tasks.has(saved.id) || this.queued.get(saved.book)?.has(saved.id)) continue;
      const task = this.restore(saved, config);
      if (!task) continue;
      this.noteChapter(task);
      this.indexAudio(task);
    }
    this.historyLoaded = true;
  }

  private checkedCatalog = false;
  private loadHistory() {
    // Direct synchronous callers may load the snapshot, but a missing index
    // must never suppress a subsequent asynchronous legacy migration.
    if (this.historyLoaded || this.checkedCatalog) return;
    this.checkedCatalog = true;
    this.restoreCatalog(this.archive.readCatalog());
  }

  private async prepareSubmission(inputs: readonly Record<string, unknown>[], settings: Record<string, unknown>,
    previous: Task | undefined, signal: AbortSignal): Promise<NarrationSubmission> {
    signal.throwIfAborted();
    const config = this.config();
    const provider = settings.provider ?? previous?.plan.config.provider ?? config.provider;
    if (provider !== 'custom') return { config, customVoices: [] };
    const profile = previous ? this.latestBookTask(previous.book, 'custom') : undefined;
    const latest = previous ? this.latestBookTask(previous.book) ?? previous : undefined;
    const needsVoices = inputs.some(input => {
      const current = { ...settings, ...input };
      const fallback = current.fallbackVoice ?? profile?.input.fallbackVoice;
      if (typeof fallback === 'string' && fallback.trim()) return false;
      const cast = { ...profile?.input.cast as Record<string, unknown>, ...current.cast as Record<string, unknown> };
      const aliases = { ...latest?.input.aliases as Record<string, unknown>, ...current.aliases as Record<string, unknown> };
      return needsNarrationVoices(current.script ?? previous?.input.script, cast, aliases);
    });
    const customVoices = needsVoices ? await this.tts.discoverCustomVoices(config, signal) : [];
    signal.throwIfAborted();
    return { config, customVoices };
  }

  // Validate with the same provider, pronunciation and speaker rules as submit().
  // Never expose the provider config, create a history entry or start a render.
  async preview(input: Record<string, unknown>, signal: AbortSignal) {
    const { config, customVoices } = await this.prepareSubmission([input], input, undefined, signal);
    const { plan } = this.prepareTask(input, config, undefined, { customVoices });
    return { script: input.script, cast: plan.cast, provider: plan.config.provider,
      sharedVoices: plan.sharedVoices, total: plan.parts.length };
  }

  async submit(input: Record<string, unknown>, signal: AbortSignal) {
    await this.ready();
    const previous = input.from === undefined ? undefined : this.get(input.from);
    return this.start(input, await this.prepareSubmission([input], input, previous, signal));
  }

  start(input: Record<string, unknown>, submission?: NarrationSubmission) {
    if (this.cleanupRunning) throw new HttpError(409, '正在检查旧版本，请稍后重试');
    this.loadHistory();
    const previous = input.from === undefined ? undefined : this.get(input.from);
    const draft = this.draftRequested(input, previous);
    if (!draft && previous && input.nextChapter === true && this.queued.has(previous.book)) {
      return this.startBook([input], { from: previous.id }, submission);
    }
    if (!draft && this.active.size >= MAX_ACTIVE) {
      throw new HttpError(429, '已有多个小说任务在生成，请等待或停止一个任务');
    }
    if (previous?.status === 'queued') throw new HttpError(409, '本章正在排队，停止本章后可以修改和重新生成');
    const task = this.prepareTask(input, submission?.config ?? this.config(), previous, { customVoices: submission?.customVoices });
    if (draft) {
      this.saveBatch([task], 'draft');
      return this.summary(task);
    }
    this.record(task);
    this.noteChapter(task);
    this.cacheTask(task);
    this.begin(task);
    return this.summary(task);
  }

  async audition(input: Record<string, unknown>, signal: AbortSignal) {
    await this.ready();
    signal.throwIfAborted();
    const line = input.line;
    if (line !== undefined && (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)) {
      throw new HttpError(400, '请选择有效的试听行号');
    }
    if (line === undefined && (typeof input.role !== 'string' || !input.role.trim() || input.role.length > 32)) {
      throw new HttpError(400, '请选择要试听的角色');
    }
    this.loadHistory();
    const previous = input.from === undefined ? undefined : this.get(input.from);
    const { config, customVoices } = await this.prepareSubmission([input], input, previous, signal);
    const task = this.prepareTask(input, config, previous, { customVoices });
    const { plan, format, masterAudio } = task;
    const part = line === undefined ? plan.parts.find(item => item.role === input.role)
      : narrationLineAt(String(task.input.script), line, task.input.aliases);
    if (!part) throw new HttpError(400, '当前脚本没有这个角色的台词');
    const voice = alternateVoice(task.input.directions, part.role, part.text) || plan.cast[part.role];
    const text = part.text.length <= AUDITION_MAX_CHARS ? part.text
      : splitIntoSegments(part.text, AUDITION_MAX_CHARS, AUDITION_MAX_CHARS)[0].replace(/\p{Surrogate}$/u, '');
    const options = { reuse: this.chapterReuse(task, signal), masterAudio, opening: true };
    const { audioUrl, duration } = plan.config.provider === 'edge' && format === 'wav'
      ? (await this.tts.synthesizeEdgeNarration([text], voice, plan.config, signal, options))[0]
      : await this.tts.synthesizeNarrationPart(text, voice, directedConfig(plan.config, task.input.directions, part.role, voice, text), signal, options);
    return { audioUrl, duration, text, voice };
  }

  async submitBook(inputs: readonly Record<string, unknown>[], settings: Record<string, unknown>, signal: AbortSignal,
    attachment?: BookAttachment) {
    await this.ready();
    const previous = settings.from === undefined ? undefined : this.get(settings.from);
    const latest = previous ? this.latestBookTask(previous.book) ?? previous : undefined;
    const submission = await this.prepareSubmission(inputs, settings, latest, signal);
    if (previous && this.importing.has(previous.book)) {
      await Promise.allSettled([...this.pending]);
      signal.throwIfAborted();
    }
    const start = this.bookStart(inputs, settings, attachment);
    const records = this.bookTasks(inputs, settings, start.previous, submission, attachment);
    return this.saveMany(records, start.draft ? 'draft' : 'queued', signal, attachment?.cover);
  }

  startBook(inputs: readonly Record<string, unknown>[], settings: Record<string, unknown>, submission?: NarrationSubmission,
    attachment?: BookAttachment) {
    const { previous, draft } = this.bookStart(inputs, settings, attachment);
    const tasks = [...this.bookTasks(inputs, settings, previous, submission, attachment)];
    this.saveBatch(tasks, draft ? 'draft' : 'queued');
    if (attachment?.cover) {
      try { this.archive.recordCover(tasks[0].book, attachment.cover); }
      catch { /* Saving optional artwork must not change a successful chapter submission. */ }
    }
    return { ...this.summary(tasks[0]), chapterCount: tasks.length,
      uncertain: tasks.flatMap(task => task.plan.uncertain),
      unmapped: [...new Set(tasks.flatMap(task => task.plan.unmapped))] };
  }

  private bookStart(inputs: readonly Record<string, unknown>[], settings: Record<string, unknown>, attachment?: BookAttachment) {
    this.loadHistory();
    const limit = attachment?.total !== undefined ? MAX_WORKBENCH_UPLOAD_CHAPTERS
      : attachment?.automatic ? MAX_AUTOMATIC_BOOK_CHAPTERS : MAX_BOOK_BATCH_CHAPTERS;
    if (!inputs.length || inputs.length > limit) throw new HttpError(400, '整书章节数量无效');
    let previous = settings.from === undefined ? undefined : this.get(settings.from);
    if (previous && attachment) {
      // Validate against the current archive after async provider discovery and before queuing any chapter.
      const next = this.nextAttachmentChapter(previous.id, attachment.fingerprint);
      if (next === undefined) throw new HttpError(409, '续导请选择原来的同一份小说文件');
      if (next !== attachment.chapter) {
        throw new HttpError(409, '此附件的续章应从第 ' + next + ' 章开始，请先查看当前提交进度');
      }
    }
    if (previous) previous = this.latestBookTask(previous.book) ?? previous;
    const draft = this.draftRequested(settings, previous);
    return { previous, draft };
  }

  private *bookTasks(inputs: readonly Record<string, unknown>[], settings: Record<string, unknown>,
    previous: Task | undefined, submission?: NarrationSubmission, attachment?: BookAttachment) {
    const config = submission?.config ?? this.config();
    for (const [index, input] of inputs.entries()) {
      const merged = { ...settings, ...input, nextChapter: Boolean(previous) };
      try {
        const chapterAttachment = attachment && { fingerprint: attachment.fingerprint, chapter: attachment.chapter + index,
          ...(attachment.total === undefined ? {} : { total: attachment.total }) };
        const task = this.prepareTask(merged, config, previous, {
          staged: index > 0, customVoices: submission?.customVoices, attachment: chapterAttachment,
        });
        yield task;
        previous = task;
      } catch (error) {
        if (error instanceof HttpError) throw new HttpError(error.status, `第 ${index + 1} 章：${error.message}`);
        throw error;
      }
    }
  }

  private saveMany(tasks: Iterable<Task>, status: 'draft' | 'queued', signal: AbortSignal, cover?: EpubCover) {
    const work = this.writeMany(tasks, status, signal, cover);
    this.pending.add(work);
    return work.finally(() => this.pending.delete(work));
  }

  private async writeMany(tasks: Iterable<Task>, status: 'draft' | 'queued', signal: AbortSignal, cover?: EpubCover) {
    if (this.cleanupRunning) throw new HttpError(409, '正在检查旧版本，请稍后重试');
    const batch = Symbol();
    const rows: { entry: ChapterEntry; config: Config; title: unknown; pronunciation?: BookPronunciation }[] = [];
    const uncertain: string[] = [];
    const unmapped = new Set<string>();
    const written: string[] = [];
    let first: Task | undefined;
    let version: string | undefined;
    let window: Task[] = [];
    const flush = async () => {
      const results = await Promise.allSettled(window.map(async task => {
        await this.archive.recordAsync(task.id, this.serialized(task));
        written.push(task.id);
      }));
      window = [];
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    };
    try {
      for (const task of tasks) {
        signal.throwIfAborted();
        if (this.disposing) throw new HttpError(409, '插件正在关闭');
        if (!first) {
          if (this.importing.has(task.book)) throw new HttpError(409, '这本书正在保存，请稍后再试');
          this.importing.add(task.book);
          first = task;
          version = this.books.get(task.book)?.latest.id;
        }
        task.status = status;
        rows.push({ entry: this.chapterEntry(task), config: task.plan.config, title: task.input.bookTitle,
          pronunciation: task.bookPronunciation });
        uncertain.push(...task.plan.uncertain);
        for (const name of task.plan.unmapped) unmapped.add(name);
        window.push(task);
        if (window.length === 8) await flush();
      }
      if (!first) throw new HttpError(400, '整书章节数量无效');
      if (window.length) await flush();
      if (cover) await this.archive.recordArtwork(first.book, cover).catch(() => {});
      signal.throwIfAborted();
      if (this.disposing || this.books.get(first.book)?.latest.id !== version) throw new HttpError(409, '章节已更改，请重新提交');
    } catch (error) {
      await this.archive.rollback(written);
      throw error;
    } finally {
      if (first) this.importing.delete(first.book);
    }
    // Publish the lightweight index only once every chapter is durable.
    const book = first.book;
    const waiting = status === 'queued' ? this.queued.get(book) ?? new Map<string, QueuedChapter>() : undefined;
    if (waiting) this.queued.set(book, waiting);
    for (const { entry, title, pronunciation, config } of rows) {
      this.noteEntry(book, entry, title, pronunciation);
      waiting?.set(entry.id, { batch, config, chapter: entry.chapter });
    }
    first.batch = batch;
    this.cacheTask(first);
    if (waiting) this.pumpQueue();
    return { ...this.summary(first), chapterCount: rows.length, uncertain, unmapped: [...unmapped] };
  }

  private draftRequested(input: Record<string, unknown>, previous?: Task) {
    if (input.draft !== undefined && typeof input.draft !== 'boolean') throw new HttpError(400, '草稿选项无效');
    if (previous?.status === 'draft') this.assertCurrentDraft(previous);
    return input.draft === true || previous?.status === 'draft';
  }

  private assertCurrentDraft(task: Task) {
    if (task.status !== 'draft' || this.books.get(task.book)?.chapters.get(task.chapter)?.id !== task.id) {
      throw new HttpError(409, '草稿已有更新，请从章节列表重新打开');
    }
  }

  async submitDraft(id: unknown, edits: Record<string, unknown>, signal: AbortSignal) {
    await this.ready();
    const previous = this.get(id);
    this.assertCurrentDraft(previous);
    const submission = await this.prepareSubmission([edits], edits, previous, signal);
    return this.saveMany(this.draftTasks(id, edits, submission), 'queued', signal);
  }

  async submitAllDrafts(id: unknown, signal: AbortSignal) {
    await this.ready();
    return this.saveMany(this.draftTasks(id), 'queued', signal);
  }

  publishBook(id: unknown, edits?: Record<string, unknown>, submission?: NarrationSubmission) {
    const tasks = [...this.draftTasks(id, edits, submission)];
    this.saveBatch(tasks, 'queued');
    return { ...this.summary(tasks[0]), chapterCount: tasks.length };
  }

  private *draftTasks(id: unknown, edits?: Record<string, unknown>, submission?: NarrationSubmission) {
    const selected = this.get(id);
    if (edits || selected.status === 'draft') this.assertCurrentDraft(selected);
    const drafts = this.bookChapters(selected.book).filter(chapter => chapter.status === 'draft');
    if (!drafts.length) throw new HttpError(409, '这本书没有可生成的草稿');
    const config = submission?.config ?? this.config();
    const adjusted = edits ? this.prepareTask(edits, config, selected, { customVoices: submission?.customVoices }) : undefined;
    let started = this.books.get(selected.book)?.latest.started ?? 0;
    for (const chapter of drafts) {
      const profile = adjusted?.plan.config.provider === chapter.provider ? adjusted.input : undefined;
      const task = adjusted && chapter.id === selected.id ? adjusted
        : this.prepareTask({ ...(profile ? { cast: profile.cast, fallbackVoice: profile.fallbackVoice ?? '' } : {}),
          ...(edits?.bookTitle === undefined ? {} : { bookTitle: adjusted?.input.bookTitle }),
          ...(edits?.pronunciation === undefined ? {} : { pronunciation: adjusted?.input.pronunciation }),
          ...(edits?.speed === undefined ? {} : { speed: adjusted?.input.speed }) }, config, this.get(chapter.id));
      task.started = Math.max(task.started, started + 1);
      started = task.started;
      yield task;
    }
  }

  retryBook(id: unknown) {
    const book = this.get(id).book;
    const chapters = this.bookChapters(book);
    if (chapters.some(chapter => chapter.status === 'queued' || chapter.status === 'rendering')) {
      throw new HttpError(409, '请等本书正在生成的章节完成后再重试');
    }
    const config = this.config();
    let started = this.books.get(book)?.latest.started ?? 0;
    const tasks = chapters.filter(chapter => chapter.status === 'failed' || chapter.status === 'cancelled').map(chapter => {
      const task = this.prepareTask({}, config, this.get(chapter.id));
      task.started = Math.max(task.started, started + 1);
      started = task.started;
      return task;
    });
    if (!tasks.length) throw new HttpError(409, '这本书没有需要重试的章节');
    this.saveBatch(tasks, 'queued');
    return { ...this.summary(tasks[0]), chapterCount: tasks.length };
  }

  recastBook(id: unknown, value: unknown) {
    const selected = this.get(id);
    const { book, plan } = selected;
    const chapters = this.bookChapters(book);
    if (selected.status !== 'complete' || !chapters.some(chapter => chapter.id === selected.id)) {
      throw new HttpError(409, '请从章节列表打开已经生成的当前版本');
    }
    if (chapters.some(chapter => chapter.status === 'queued' || chapter.status === 'rendering')) {
      throw new HttpError(409, '请等本书正在生成的章节完成后再更新音色');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '请提供角色音色表');
    const changes = Object.entries(value);
    if (!changes.length || changes.some(([role, voice]) => !Object.hasOwn(plan.cast, role)
      || typeof voice !== 'string' || !voice.trim() || voice.length > 128)) {
      throw new HttpError(400, '请选择本章的角色并填写有效音色');
    }
    const { provider } = plan.config;
    const config = this.config();
    const cast = Object.fromEntries(changes.map(([role, voice]) => [role, voice.trim()]));
    const profile = this.latestBookTask(book, provider)?.input.cast as Record<string, string> | undefined;
    let started = this.books.get(book)?.latest.started ?? 0;
    const tasks = chapters.filter(chapter => chapter.provider === provider && chapter.status === 'complete').flatMap(chapter => {
      const previous = this.get(chapter.id);
      const overrides = Object.fromEntries(Object.entries(cast).filter(([role, voice]) =>
        Object.hasOwn(previous.plan.cast, role) && previous.plan.cast[role] !== voice));
      if (!Object.keys(overrides).length) return [];
      const originalCast = previous.plan.fallbackVoice
        ? Object.fromEntries(Object.entries(previous.plan.cast).filter(([role]) => !previous.plan.unmapped.includes(role)))
        : previous.plan.cast;
      const task = this.prepareTask({ cast: { ...originalCast, ...overrides } }, config, previous, { staged: true });
      task.input.cast = { ...(task.input.cast as Record<string, string>), ...profile, ...cast };
      task.started = Math.max(task.started, started + 1);
      started = task.started;
      return [task];
    });
    if (!tasks.length) throw new HttpError(409, '已生成章节中没有需要更换的音色');
    this.saveBatch(tasks, 'queued');
    return { ...this.summary(tasks[0]), chapterCount: tasks.length };
  }

  pronounceBook(id: unknown, value: unknown) {
    const selected = this.get(id);
    const { book } = selected;
    const chapters = this.bookChapters(book);
    if (selected.status !== 'complete' || !chapters.some(chapter => chapter.id === selected.id)) {
      throw new HttpError(409, '请从章节列表打开已经生成的当前版本');
    }
    if (chapters.some(chapter => chapter.status === 'queued' || chapter.status === 'rendering')) {
      throw new HttpError(409, '请等本书正在生成的章节完成后再更新读音');
    }
    const pronunciation = parseBookPronunciation(value);
    const configured = this.config();
    let started = Math.max(Date.now(), (this.books.get(book)?.latest.started ?? 0) + 1,
      (this.books.get(book)?.pronunciation?.started ?? 0) + 1);
    const tasks: Task[] = [];
    for (const { id, provider, status } of chapters) {
      if (status !== 'complete') continue;
      const previous = this.get(id);
      if ((previous.input.pronunciation ?? '') === pronunciation) continue;
      const base = { ...configured, provider };
      const config = withBookPronunciation(base, pronunciation);
      const old = withBookPronunciation(base, previous.input.pronunciation);
      const before = compileLexicon(parseLexicon(old.lexicon), provider);
      const after = compileLexicon(parseLexicon(config.lexicon), provider);
      if (!previous.plan.parts.some(({ text }) => {
        const cleaned = TextCleaner.clean(text);
        return before(cleaned) !== after(cleaned);
      })) continue;
      const task = this.pronunciationRevision(previous, config, pronunciation, started++);
      task.bookPronunciation = { value: pronunciation, started: task.started };
      tasks.push(task);
    }
    if (!tasks.length) {
      const updated = { ...selected, bookPronunciation: { value: pronunciation, started } };
      this.record(updated);
      this.tasks.set(updated.id, updated);
      this.noteChapter(updated);
    } else {
      this.saveBatch(tasks, 'queued');
    }
    return { ...this.summary(tasks[0] ?? selected), pronunciation, chapterCount: tasks.length };
  }

  private pronunciationRevision(previous: Task, config: Config, pronunciation: unknown, started: number): Task {
    const { book, chapter, attachment, format, masterAudio } = previous;
    // Recheck this chapter's actual assignments, not the cumulative cast of
    // the entire book. Validation must finish before saveBatch changes any chapter.
    if (config.provider === 'gsv') {
      const { cast, parts, fallbackVoice } = previous.plan;
      if (fallbackVoice) requireNarrationPreset(config, fallbackVoice, `第 ${chapter} 章备用音色设置`);
      for (const [role, name] of Object.entries(cast)) {
        requireNarrationPreset(config, name, `第 ${chapter} 章的角色「${role}」`);
      }
      // A short answer or an older archive can override the role's regular voice.
      for (const { role, voice } of parts) {
        if (voice !== cast[role]) requireNarrationPreset(config, voice, `第 ${chapter} 章的角色「${role}」`);
      }
    }
    const directions = parseDirections(previous.input.directions, config, previous.plan.cast);
    return {
      id: randomUUID(), book, chapter, attachment, format, masterAudio, pronunciationOnly: true,
      reuseFrom: previous.filename ? previous.id : previous.reuseFrom,
      input: { ...previous.input, pronunciation, directions }, plan: { ...previous.plan, config },
      abort: new AbortController(), status: 'rendering', parts: [], duration: 0, started,
    };
  }

  private saveBatch(tasks: Task[], status: 'draft' | 'queued') {
    if (this.cleanupRunning) throw new HttpError(409, '正在检查旧版本，请稍后重试');
    const written: string[] = [];
    try {
      for (const task of tasks) {
        task.status = status;
        this.record(task);
        written.push(task.id);
      }
    } catch (error) {
      for (const id of written) this.archive.discard(id);
      throw error;
    }
    const batch = Symbol();
    const book = tasks[0].book;
    const waiting = status === 'queued' ? this.queued.get(book) ?? new Map<string, QueuedChapter>() : undefined;
    if (waiting) this.queued.set(book, waiting);
    for (const task of tasks) {
      this.noteChapter(task);
      this.cacheTask(task);
      if (waiting) {
        task.batch = batch;
        waiting.set(task.id, { batch, config: task.plan.config, chapter: task.chapter });
      }
    }
    if (waiting) this.pumpQueue();
  }

  private prepareTask(input: Record<string, unknown>, config: Config, previous?: Task,
    { staged = false, customVoices, attachment = input.nextChapter === true ? undefined : previous?.attachment }: {
      staged?: boolean; customVoices?: readonly VoiceInfo[]; attachment?: AttachmentChapter;
    } = {}): Task {
    if (input.nextChapter === true && (!previous || typeof input.script !== 'string' || !input.script.trim())) {
      throw new HttpError(400, '请指定已有章节并提供下一章的台词');
    }
    const merged: Record<string, unknown> = { ...previous?.input, ...input };
    if (previous && input.bookTitle === undefined) merged.bookTitle = this.books.get(previous.book)?.title?.value ?? previous.input.bookTitle;
    const bookTitle = merged.bookTitle;
    const pronunciation = input.pronunciation === undefined
      ? (previous && this.books.get(previous.book)?.pronunciation?.value) ?? previous?.input.pronunciation
      : parseBookPronunciation(input.pronunciation);
    const book = previous?.book ?? randomUUID();
    const started = Math.max(Date.now(), (this.books.get(book)?.latest.started ?? 0) + 1,
      (this.books.get(book)?.pronunciation?.started ?? 0) + 1, (previous?.started ?? 0) + 1);
    if (previous?.pronunciationOnly && (previous.status === 'failed' || previous.status === 'cancelled')
      && Object.keys(input).every(key => key === 'from')) {
      const next = withBookPronunciation({ ...config, provider: previous.plan.config.provider }, pronunciation);
      return this.pronunciationRevision(previous, next, pronunciation, started);
    }
    if (bookTitle !== undefined && (typeof bookTitle !== 'string' || !bookTitle.trim()
      || bookTitle.trim().length > 120 || /[\u0000-\u001f\p{Surrogate}]/u.test(bookTitle))) {
      throw new HttpError(400, '书名须为 1–120 个字符，且不能换行');
    }
    if (previous) {
      if (input.provider === undefined) merged.provider = previous.plan.config.provider;
      const latest = staged ? previous : this.latestBookTask(previous.book) ?? previous;
      const selected = typeof merged.provider === 'string' ? getProviderDescriptor(merged.provider) : undefined;
      const voiceProfile = staged && selected?.id === previous.plan.config.provider ? previous
        : selected ? this.latestBookTask(previous.book, selected.id) : undefined;
      if (input.fallbackVoice === undefined) merged.fallbackVoice = voiceProfile?.input.fallbackVoice;
      if (input.cast === undefined || (input.cast && typeof input.cast === 'object' && !Array.isArray(input.cast))) {
        merged.cast = { ...(voiceProfile?.input.cast as Record<string, string>), ...input.cast };
      }
      if (input.aliases === undefined || (input.aliases && typeof input.aliases === 'object' && !Array.isArray(input.aliases))) {
        merged.aliases = { ...(latest.input.aliases as Record<string, string>), ...input.aliases };
      }
    }
    // Edits can intentionally change the reading text. An explicitly supplied source is still checked.
    if (input.script !== undefined && input.script !== previous?.input.script && input.source === undefined) delete merged.source;
    const chapter = previous && input.nextChapter === true
      ? Math.max(previous.chapter, (staged ? undefined : this.bookChapters(book).at(-1)?.chapter) ?? 0) + 1
      : previous?.chapter ?? 1;
    if (input.nextChapter === true && input.title === undefined) merged.title = `第 ${chapter} 章`;
    // Existing GSV chapters keep their boundaries so duration-only edits can reuse archived clips.
    const shortGsvOpening = input.nextChapter === true || previous?.plan.config.provider !== 'gsv'
      || previous.input.shortGsvOpening === true;
    const archived = input.nextChapter !== true && previous?.parts.length && previous.plan.config.provider === merged.provider
      && typeof previous.input.script === 'string' ? { script: previous.input.script, parts: previous.plan.parts } : undefined;
    const { bookCast, directions, ...plan } = planNarration(merged, config, {
      shortGsvOpening, customVoices, previous: archived, uploadedBook: attachment?.total !== undefined,
    });
    plan.config = withBookPronunciation(plan.config, pronunciation);
    const speed = narrationSpeed(merged.speed);
    const { script, source, aliases, title } = merged;
    const id = previous ? randomUUID() : book;
    const format = previous?.plan.config.provider === plan.config.provider ? previous.format : 'wav';
    const pauseMs = merged.pauseMs === undefined ? 0 : merged.pauseMs;
    if (pauseMs !== 0 && pauseMs !== 250 && pauseMs !== 350 && pauseMs !== 500) {
      throw new HttpError(400, '换角停顿可选原样、250、350 或 500 毫秒');
    }
    if (pauseMs && format === 'mp3') throw new HttpError(400, '此 MP3 项目按原样保留停顿');
    const masterAudio = format === 'wav' && (previous?.plan.config.provider !== plan.config.provider || previous.masterAudio === true);
    return {
      id, book, chapter, attachment,
      reuseFrom: input.nextChapter === true ? undefined : previous?.filename ? previous.id : previous?.reuseFrom,
      input: { script, source, cast: bookCast, bookTitle: bookTitle?.trim(), pronunciation,
        aliases, title, directions, provider: plan.config.provider, pauseMs, fallbackVoice: plan.fallbackVoice, speed,
        shortGsvOpening: plan.config.provider === 'gsv' ? shortGsvOpening : undefined }, plan, format, masterAudio,
      abort: new AbortController(), status: 'rendering', parts: [], duration: 0,
      started, bookPronunciation: input.pronunciation !== undefined && typeof pronunciation === 'string'
        ? { value: pronunciation, started } : undefined,
    };
  }

  private pumpQueue() {
    if (this.disposing) return;
    const runningBooks = new Set([...this.active].map(task => task.book));
    for (const [book, chapters] of this.queued) {
      if (this.active.size >= MAX_ACTIVE) break;
      if (runningBooks.has(book)) continue;
      for (const [id, waiting] of chapters) {
        const task = this.lookup(id);
        this.dequeue(book, id);
        if (task?.status === 'queued') {
          this.begin(task);
          break;
        } else if (!task) {
          const chapter = this.books.get(book)?.chapters.get(waiting.chapter);
          if (chapter?.id === id) chapter.status = 'failed';
        }
      }
    }
  }

  private dequeue(book: string, id: string) {
    const chapters = this.queued.get(book);
    if (!chapters) return;
    chapters.delete(id);
    if (!chapters.size) this.queued.delete(book);
  }

  private begin(task: Task) {
    // A queued task is already durable. Checkpoints are keyed by task id, so we
    // can recover an interrupted chapter without rewriting its entire script.
    const queued = task.status === 'queued';
    task.status = 'rendering';
    task.renderStarted = Date.now();
    if (queued) this.noteChapter(task);
    this.active.add(task);
    task.running = this.render(task).finally(() => {
      this.active.delete(task);
      this.pumpQueue();
    });
  }

  private record(task: Task) {
    this.archive.record(task.id, this.serialized(task));
  }

  private serialized(task: Task) {
    const { id, book, chapter, attachment, input, duration, started, renderStarted, ended, firstAudioMs, filename, status, error,
      format, masterAudio } = task;
    const { title, cast, parts, uncertain, sharedVoices, unmapped, fallbackVoice, config } = task.plan;
    const value: ArchivedTask = {
      id, book, chapter, attachment, input, duration, started, renderStarted, ended, firstAudioMs, filename, status, error, format, masterAudio,
      bookPronunciation: task.bookPronunciation, pronunciationOnly: task.pronunciationOnly, reuseFrom: task.reuseFrom,
      provider: config.provider, plan: { title, cast, parts, uncertain, sharedVoices, unmapped, fallbackVoice },
      parts: task.parts.map(part => ({ ...part, url: '' })),
    };
    return value;
  }

  private chapterEntry(task: Task): ChapterEntry {
    const { id, chapter, attachment, started, status, format, filename } = task;
    const entry: ChapterEntry = { id, chapter, attachment, started, status, format, filename,
      title: task.plan.title, provider: task.plan.config.provider, roles: Object.keys(task.plan.cast ?? {}),
      ...(task.plan.uncertain?.length ? { needsReview: true } : {}) };
    return entry;
  }

  private noteChapter(task: Task) {
    this.noteEntry(task.book, this.chapterEntry(task), task.input.bookTitle, task.bookPronunciation, task.pronunciationOnly);
  }

  private noteEntry(bookId: string, entry: ChapterEntry, title: unknown,
    pronunciation?: BookPronunciation, pronunciationOnly?: boolean) {
    const { id, chapter, started } = entry;
    const book: BookEntry = this.books.get(bookId) ?? { latest: entry, chapters: new Map(), latestByProvider: new Map() };
    if (!pronunciationOnly && typeof title === 'string' && (!book.title || started >= book.title.started)) {
      book.title = { value: title, started };
    }
    if (pronunciation && (!book.pronunciation || pronunciation.started >= book.pronunciation.started)) {
      book.pronunciation = pronunciation;
    }
    const newerThan = (current?: ChapterEntry) => !current || id === current.id || started > current.started;
    if (newerThan(book.latest)) book.latest = entry;
    if (newerThan(book.chapters.get(chapter))) book.chapters.set(chapter, entry);
    if (!pronunciationOnly) {
      if (newerThan(book.latestScript)) book.latestScript = entry;
      if (newerThan(book.latestByProvider.get(entry.provider))) book.latestByProvider.set(entry.provider, entry);
    }
    this.books.set(bookId, book);
  }

  private restore(saved: ArchivedTask, config = this.config(), waiting?: QueuedChapter): Task | undefined {
    if (!saved || !NARRATION_ID.test(saved.id) || !NARRATION_ID.test(saved.book) || !Number.isSafeInteger(saved.chapter) || saved.chapter < 1
      || !getProviderDescriptor(saved.provider) || !saved.plan
      || !Array.isArray(saved.plan.parts) || !Array.isArray(saved.parts) || typeof saved.input?.script !== 'string') return undefined;
    const interrupted = saved.status === 'rendering' || (saved.status === 'queued' && !waiting);
    const format = saved.format ?? (saved.provider === 'edge' ? 'mp3' : 'wav');
    if (format !== 'wav' && format !== 'mp3') return undefined;
    const filename = `novel_${saved.id}.${format}`;
    const complete = saved.status === 'complete' && saved.filename === filename;
    const parts = interrupted ? this.recoverParts(saved, filename, format)
      : saved.filename === filename ? saved.parts : [];
    return {
      ...saved, format, batch: waiting?.batch, abort: new AbortController(),
      plan: { ...saved.plan, unmapped: saved.plan.unmapped ?? [],
        config: waiting ? config : withBookPronunciation({ ...config, provider: saved.provider }, saved.input.pronunciation) },
      status: interrupted ? 'failed' : saved.status,
      ended: interrupted ? Date.now() : saved.ended,
      error: interrupted ? '任务因应用关闭中断，可重试未完成部分。' : saved.error,
      parts, duration: interrupted ? parts.reduce((sum, part) => sum + part.duration + (part.pauseBefore ?? 0), 0) : saved.duration,
      filename: complete || parts.length ? filename : undefined,
      audioUrl: complete ? this.archiveUrl(filename) : undefined,
    };
  }

  private recoverParts(saved: ArchivedTask, filename: string, format: 'mp3' | 'wav'): PlayedPart[] {
    const size = this.archive.audioSize(filename);
    if (!size) return [];
    const parts: PlayedPart[] = [];
    let end = format === 'wav' ? 44 : 0;
    for (const part of this.archive.checkpoints<ChapterCheckpoint>(saved.id)) {
      const planned = saved.plan.parts[parts.length];
      const range = part?.archived?.range;
      const pause = part?.pauseBefore ?? 0;
      if (!planned || !range || !Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.length)
        || range.length < 1 || range.offset + range.length > size || !Number.isFinite(pause) || pause < 0
        || range.offset !== end + (format === 'wav' ? Math.round(pause * range.sampleRate) * 2 : 0)
        || (format === 'wav' && (!Number.isInteger(range.sampleRate) || range.sampleRate < 1000
          || range.sampleRate > 384000 || range.length % 2))
        || !Number.isFinite(part.duration) || part.duration <= 0) break;
      end = range.offset + range.length;
      parts.push({ ...planned, archived: part.archived, duration: part.duration, pauseBefore: pause, url: '' });
    }
    return parts;
  }

  private archiveUrl(filename: string): string {
    return `${this.origin() ?? ''}${TTS_API_PATH}/narration/audio?file=${encodeURIComponent(filename)}`;
  }

  serveArchivedAudio(request: Request): Response {
    const filename = new URL(request.url).searchParams.get('file') ?? '';
    const file = /^novel_(.+)\.(mp3|wav)$/u.exec(filename);
    if (!file || !NARRATION_ID.test(file[1])) return new Response(null, { status: 404 });
    this.loadHistory();
    const task = this.lookup(file[1]);
    if (!task || task.filename !== filename) return new Response(null, { status: 404 });
    this.recentReads.set(task.id, Date.now());
    if (task.status === 'complete') return this.archive.serve(request, filename);
    if (this.hasPreview(task)) return this.archive.serve(request, filename, task.parts.at(-1)?.archived?.range);
    return new Response(null, { status: 404 });
  }

  private hasPreview(task: Task) {
    return (task.status === 'failed' || task.status === 'cancelled') && Boolean(task.filename && task.parts.length);
  }

  private *chapterAudio(task: Task): Iterable<[string, ArchivedClip]> {
    const { filename } = task;
    if (!filename) return;
    for (const part of task.parts) {
      const indexed = part.archived;
      if (!indexed || !/^speech_[a-f0-9]{64}\.(wav|mp3)$/u.test(indexed.key) || !indexed.range) continue;
      yield [indexed.key, { file: filename, range: indexed.range, duration: part.duration }];
    }
  }

  private indexAudio(task: Task) {
    for (const [key, clip] of this.chapterAudio(task)) this.rememberClip(key, clip);
  }

  private rememberClip(key: string, clip: ArchivedClip) {
    this.archivedParts.delete(key);
    this.archivedParts.set(key, clip);
    if (this.archivedParts.size > 8192) this.archivedParts.delete(this.archivedParts.keys().next().value!);
  }

  async cleanHistory(confirm: unknown, signal: AbortSignal) {
    await this.ready();
    if (this.cleanupRunning || this.pending.size || this.active.size || this.queued.size) {
      throw new HttpError(409, '请等导入或生成结束后再清理');
    }
    this.cleanupRunning = true;
    try {
      const now = Date.now();
      for (const [id, at] of this.recentReads) if (at <= now - 3600_000) this.recentReads.delete(id);
      const before = now - 30 * 86400_000;
      const candidates: { id: string; bytes: number; format: 'wav' | 'mp3'; signature: string }[] = [];
      const retained = new Set<string>();
      for (const [bookId, book] of this.books) {
        const progress = this.archive.readProgress<ListeningProgress>(bookId);
        if (progress) retained.add(progress.id);
        for (const entry of [book.latest, book.latestScript, ...book.latestByProvider.values()]) {
          if (entry) retained.add(entry.id);
        }
      }
      for await (const record of this.archive.history<ArchivedTask>()) {
        signal.throwIfAborted();
        if (record.reuseFrom && record.status !== 'complete') retained.add(record.reuseFrom);
        const book = this.books.get(record.book);
        const current = book?.chapters.get(record.chapter);
        // Only prune revisions superseded by a durable, finished chapter.
        // Failed or unfinished chapters may depend on any previous recording.
        if (!book || !current || current.id === record.id || current.status !== 'complete'
          || record.status !== 'complete' || !Number.isFinite(record.chapter)
          || current.filename !== 'novel_' + current.id + '.' + current.format || current.started <= record.started || record.started >= before
          || retained.has(record.id)
          || record.bookPronunciation?.started && record.bookPronunciation.started === book.pronunciation?.started
          || (this.recentReads.get(record.id) ?? 0) > now - 3600_000) continue;
        if (!await this.archive.hasReplacement(current.id, current.format)) continue;
        const files = await this.archive.revisionFiles(record.id, record.format, before);
        if (!files.length) continue;
        candidates.push({ id: record.id, format: record.format, signature: JSON.stringify(files),
          bytes: files.reduce((sum, file) => sum + file.bytes, 0) });
      }
      const revisions = candidates.filter(item => !retained.has(item.id));
      const bytes = revisions.reduce((sum, item) => sum + item.bytes, 0);
      revisions.sort((a, b) => a.id.localeCompare(b.id));
      const token = createHash('sha256').update(JSON.stringify(revisions)).digest('hex');
      if (confirm === undefined) return { count: revisions.length, bytes, token };
      if (confirm !== token) throw new HttpError(409, '待清理内容已变动，请重新检查');
      let removed = 0;
      for (const item of revisions) {
        signal.throwIfAborted();
        if (this.pending.size || this.active.size || this.queued.size || this.disposing) break;
        if ((this.recentReads.get(item.id) ?? 0) > now - 3600_000) continue;
        if (!await this.archive.removeRevision(item.id, item.format, before, item.signature)) continue;
        this.tasks.delete(item.id);
        for (const [key, clip] of this.archivedParts) {
          if (clip.file === 'novel_' + item.id + '.' + item.format) this.archivedParts.delete(key);
        }
        removed++;
      }
      return { removed };
    } finally { this.cleanupRunning = false; }
  }

  library() {
    this.loadHistory();
    return [...this.books.values()].map(book => book.latest).sort((a, b) => b.started - a.started)
      .slice(0, 50).flatMap(entry => {
        const task = this.lookup(entry.id);
        return task ? [this.summary(task)] : [];
      });
  }

  private latestBookTask(book: string, provider?: ProviderKind): Task | undefined {
    const entry = this.books.get(book);
    const latest = provider === undefined ? entry?.latestScript : entry?.latestByProvider.get(provider);
    return latest ? this.lookup(latest.id) : undefined;
  }

  speakerHistory(id: unknown): NarrationSpeakerHistory {
    const task = this.get(id);
    const book = this.books.get(task.book);
    const latest = this.latestBookTask(task.book) ?? task;
    const roles = new Set(Object.keys(task.plan.cast ?? {}));
    for (const chapter of book?.chapters.values() ?? []) {
      for (const role of chapter.roles) roles.add(role);
    }
    for (const profile of book?.latestByProvider.values() ?? []) {
      for (const role of Object.keys(this.lookup(profile.id)?.input.cast ?? {})) roles.add(role);
    }
    return { roles: [...roles], aliases: (latest.input.aliases ?? {}) as Record<string, string> };
  }

  nextAttachmentChapter(id: unknown, fingerprint: string) {
    return this.nextBookAttachmentChapter(this.get(id).book, fingerprint);
  }

  private nextBookAttachmentChapter(id: string, fingerprint: string) {
    const book = this.books.get(id);
    let last = 0;
    for (const { attachment } of book?.chapters.values() ?? []) {
      if (attachment?.fingerprint === fingerprint && Number.isSafeInteger(attachment.chapter)) last = Math.max(last, attachment.chapter);
    }
    return last ? last + 1 : undefined;
  }

  private remainingUploadChapters(task: Task) {
    const attachment = task.attachment;
    if (!attachment?.total) return 0;
    const next = this.nextBookAttachmentChapter(task.book, attachment.fingerprint) ?? attachment.chapter + 1;
    return Math.max(0, attachment.total - next + 1);
  }

  context(id: unknown) {
    const task = this.get(id);
    const latest = this.latestBookTask(task.book) ?? task;
    const voiceProfile = this.latestBookTask(task.book, task.plan.config.provider) ?? task;
    return {
      ...this.summary(task), script: String(task.input.script),
      pronunciation: this.books.get(task.book)?.pronunciation?.value,
      bookCast: (voiceProfile.input.cast ?? {}) as Record<string, string>,
      aliases: (latest.input.aliases ?? {}) as Record<string, string>,
      chapters: this.bookChapters(task.book).map(({ id, chapter, title, status, needsReview }) =>
        ({ id, chapter, title, status, ...(needsReview ? { needsReview } : {}) })),
    };
  }

  status(id: unknown, after = 0, includeScript = after === 0) {
    const task = this.get(id);
    this.recentReads.set(task.id, Date.now());
    const voiceProfile = includeScript ? this.latestBookTask(task.book, task.plan.config.provider) ?? task : undefined;
    return { ...this.summary(task), firstAudioMs: task.firstAudioMs,
      elapsedMs: task.status === 'queued' || task.status === 'draft' ? 0
        : Math.max(0, (task.ended ?? Date.now()) - (task.renderStarted ?? task.started)),
      duration: task.duration, parts: task.parts.slice(after).map(({ archived, ...part }) => part),
      audioUrl: task.audioUrl, previewUrl: this.hasPreview(task) ? this.archiveUrl(task.filename!) : undefined,
      error: task.error,
      script: includeScript ? task.input.script : undefined,
      directions: includeScript ? task.input.directions : undefined,
      pronunciation: includeScript ? this.books.get(task.book)?.pronunciation?.value ?? '' : undefined,
      bookCast: voiceProfile?.input.cast,
      listening: includeScript || task.parts.length > after || task.status === 'cancelled' || task.status === 'failed'
        ? this.listeningProgress(task.book) : undefined,
      chapters: this.bookChapters(task.book).map(({ id, chapter, title, status, provider, needsReview }) =>
        ({ id, chapter, title, status, provider, ...(needsReview ? { needsReview } : {}), viewUrl: this.viewUrl(id) })) };
  }

  async waitForProgress(id: unknown, after: number, signal: AbortSignal) {
    const task = this.get(id);
    signal.throwIfAborted();
    if (task.status !== 'rendering' || task.parts.length !== after) return;
    const listeners = task.progressListeners ??= new Set();
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    await new Promise<void>(resolve => {
      const finish = () => {
        listeners.delete(finish);
        waiting.removeEventListener('abort', finish);
        resolve();
      };
      if (waiting.aborted) finish();
      else {
        listeners.add(finish);
        waiting.addEventListener('abort', finish, { once: true });
      }
    });
    signal.throwIfAborted();
  }

  private notifyProgress(task: Task) {
    for (const listener of task.progressListeners ?? []) listener();
  }

  saveListeningProgress(input: Record<string, unknown>) {
    const task = this.get(input.id);
    const { seconds, seenAt, finished } = input;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || typeof seenAt !== 'number'
      || !Number.isSafeInteger(seenAt) || seenAt < 1 || (finished !== undefined && typeof finished !== 'boolean')) {
      throw new HttpError(400, '收听进度无效');
    }
    const chapter = this.books.get(task.book)?.chapters.get(task.chapter);
    if (chapter?.id !== task.id) return { saved: false };
    const previous = this.archive.readProgress<ListeningProgress>(task.book);
    const date = Math.min(seenAt, Date.now() + 60_000);
    if (previous && date < previous.seenAt) return { saved: false };
    const position = Math.min(seconds, task.duration);
    const atEnd = finished === true && task.status === 'complete' && task.duration - position <= 1;
    this.archive.recordProgress(task.book, { id: task.id, chapter: task.chapter, seconds: position,
      seenAt: date, finished: atEnd });
    return { saved: true };
  }

  private listeningProgress(book: string) {
    const saved = this.archive.readProgress<ListeningProgress>(book);
    if (!saved || !NARRATION_ID.test(saved.id) || !Number.isSafeInteger(saved.chapter)
      || !Number.isFinite(saved.seconds) || saved.seconds < 0) return undefined;
    const chapter = this.books.get(book)?.chapters.get(saved.chapter);
    if (!chapter) return undefined;
    const sameChapter = saved.id === chapter.id;
    const position = sameChapter ? saved.seconds : this.revisedListeningPosition(book, chapter, saved);
    return { id: chapter.id, chapter: chapter.chapter, title: chapter.title, viewUrl: this.viewUrl(chapter.id),
      seconds: position === 'pending' ? saved.seconds : position ?? 0, revised: position === undefined,
      ...(position === 'pending' ? { pending: true } : {}), finished: sameChapter && saved.finished === true };
  }

  private revisedListeningPosition(book: string, chapter: ChapterEntry, saved: ListeningProgress): number | 'pending' | undefined {
    if (saved.seconds <= 0) return;
    const current = this.lookup(chapter.id);
    const prior = this.lookup(saved.id);
    if (!current || prior?.book !== book || prior.chapter !== chapter.chapter || saved.seconds > prior.duration) return;

    let oldEnd = 0;
    let offset = 0;
    let identicalPrefix = current.format === prior.format;
    for (const [index, previous] of prior.parts.entries()) {
      const pause = previous.pauseBefore ?? 0;
      const oldStart = oldEnd + pause;
      oldEnd += previous.duration + pause;
      const replacement = current.parts[index];
      identicalPrefix &&= sameRecordedClip(replacement, previous) && (replacement?.pauseBefore ?? 0) === pause;
      if (saved.seconds < oldEnd || (saved.seconds === oldEnd && index === prior.parts.length - 1)) {
        if (identicalPrefix) return saved.seconds;
        if (current.plan.parts.map(compactClipText).join('') !== prior.plan.parts.map(compactClipText).join('')) return;
        // Follow the character offset so repeated dialogue resumes at the same occurrence.
        return this.positionAtTextOffset(current, offset, previous, Math.max(0, saved.seconds - oldStart));
      }
      offset += compactClipText(previous).length;
    }
  }

  private positionAtTextOffset(task: Task, offset: number, previous: PlayedPart, elapsed: number) {
    let textStart = 0;
    let audioEnd = 0;
    for (const [index, planned] of task.plan.parts.entries()) {
      const part = task.parts[index];
      if (!part) return task.status === 'queued' || task.status === 'rendering' ? 'pending' as const : undefined;
      const audioStart = audioEnd + (part.pauseBefore ?? 0);
      const textEnd = textStart + compactClipText(planned).length;
      if (offset < textEnd) {
        return audioStart + (offset === textStart && sameRecordedClip(part, previous) ? elapsed : 0);
      }
      textStart = textEnd;
      audioEnd = audioStart + part.duration;
    }
  }

  private bookChapters(book: string) {
    return [...(this.books.get(book)?.chapters.values() ?? [])].sort((a, b) => a.chapter - b.chapter);
  }

  private bookForExport(task: Task, m4b: boolean, speed: number) {
    if (this.remainingUploadChapters(task)) throw new HttpError(409, '同一文件还有章节未导入，请先续导再下载全书');
    const chapters = this.bookChapters(task.book);
    if (chapters.some((chapter, index) => chapter.chapter !== index + 1)) throw new HttpError(409, '有章节记录缺失，请补齐后再导出全书');
    if (chapters.some(chapter => chapter.status !== 'complete' || !chapter.filename)) {
      throw new HttpError(409, '请完成书中所有章节后再导出');
    }
    if (m4b && chapters.some(chapter => chapter.format !== 'wav')) throw new HttpError(409, 'M4B 需要 WAV 章节，请先重新生成旧版 MP3 章节');
    if (!m4b && chapters.some(chapter => chapter.provider !== chapters[0].provider)) {
      throw new HttpError(409, '原始格式导出需要各章使用同一个提供方');
    }
    const format = chapters[0].format;
    if (chapters.some(chapter => chapter.format !== format)) throw new HttpError(409, '全书导出需要各章使用同一种音频格式');
    const key = chapters.map(chapter => chapter.id).join(',');
    const title = this.books.get(task.book)?.title?.value ?? chapters[0].title;
    const cover = m4b ? this.archive.cover(task.book) : undefined;
    const versionParts = ['m4b', key, speed, title, ...(cover ? [cover.version] : [])];
    const version = createHash('sha256').update(m4b ? JSON.stringify(versionParts) : key).digest('hex');
    const paths = chapters.map(chapter => join(this.archive.directory, chapter.filename!));
    return { chapters, format, version, paths, title, cover: cover?.path };
  }

  async exportBook(id: unknown, signal: AbortSignal, requestedFormat?: unknown, requestedSpeed?: unknown) {
    await this.ready();
    if (requestedFormat !== undefined && requestedFormat !== 'm4b') throw new HttpError(400, '无效的全书导出格式');
    const task = this.get(id);
    const m4b = requestedFormat === 'm4b';
    const speed = narrationSpeed(requestedSpeed === undefined && m4b ? task.input.speed : requestedSpeed);
    if (!m4b && speed !== 1) throw new HttpError(400, '调速导出请选择 M4B 有声书');
    const { chapters, format, version, paths, title, cover } = this.bookForExport(task, m4b, speed);
    const query = new URLSearchParams({ id: task.id, version });
    if (m4b) {
      signal.throwIfAborted();
      if (!this.m4b.has(version)) {
        const prepared = await prepareM4bBook(paths, chapters.map(chapter => chapter.title), signal, speed, title, cover);
        this.m4b.start(version, prepared);
      }
      query.set('format', 'm4b');
      query.set('speed', String(speed));
    } else await prepareNarrationBook(paths, format, signal);
    const audioUrl = `${this.origin() ?? ''}${TTS_API_PATH}/narration/book/audio?${query}`;
    return { audioUrl, title, chapters: chapters.length, format: m4b ? 'm4b' : format, version: m4b ? version : undefined, speed };
  }

  bookEncoding(id: unknown, requestedVersion: string | null, speedParam: string | null = null) {
    const task = this.get(id);
    const speed = narrationSpeed(speedParam === null ? task.input.speed : Number(speedParam));
    const { version } = this.bookForExport(task, true, speed);
    if (requestedVersion !== version) throw new HttpError(409, '章节有更新，请重新发起全书下载');
    return this.m4b.status(version);
  }

  async serveBook(request: Request) {
    const query = new URL(request.url).searchParams;
    const task = this.get(query.get('id'));
    const m4b = query.get('format') === 'm4b';
    const speedParam = query.get('speed');
    const speed = narrationSpeed(speedParam === null ? (m4b ? task.input.speed : undefined) : Number(speedParam));
    if (!m4b && speed !== 1) throw new HttpError(400, '调速导出请选择 M4B 有声书');
    const { format, version, paths, title } = this.bookForExport(task, m4b, speed);
    if (query.get('version') !== version) throw new HttpError(409, '章节有更新，请重新发起全书下载');
    if (m4b) return this.m4b.serve(version, title, request);
    const prepared = await prepareNarrationBook(paths, format, request.signal);
    return prepared.serve(request, title);
  }

  cancel(id: unknown) {
    const task = this.get(id);
    this.stopTask(task);
    return this.summary(task);
  }

  cancelBook(id: unknown) {
    const book = this.get(id).book;
    let stopped = 0;
    for (const id of this.queued.get(book)?.keys() ?? []) {
      const task = this.lookup(id);
      if (task) { this.stopTask(task); stopped++; }
    }
    for (const task of this.active) {
      if (task.book === book) { this.stopTask(task); stopped++; }
    }
    return { stopped };
  }

  private stopTask(task: Task) {
    if (task.status === 'queued') {
      task.status = 'cancelled';
      task.ended = Date.now();
      try { this.record(task); }
      catch (error) { task.status = 'queued'; task.ended = undefined; throw error; }
      this.dequeue(task.book, task.id);
      this.noteChapter(task);
    } else if (task.status === 'rendering') task.abort.abort();
  }

  async dispose() {
    if (!this.historyLoaded && this.books.size && !this.loading) await this.ready().catch(() => {});
    this.disposing = true;
    for (const task of this.active) task.abort.abort();
    await Promise.allSettled([...this.pending, this.loading, this.m4b.dispose(), ...[...this.active].map(task => task.running)]);
    if (this.historyLoaded && this.books.size) {
      await this.archive.saveCatalog(this.catalog()).catch(() => {});
    }
    this.releaseArchive();
    this.queued.clear();
    this.tasks.clear();
    this.books.clear();
  }

  private cacheTask(task: Task) {
    if (this.tasks.size >= MAX_TASKS) {
      const oldest = [...this.tasks.values()].find(item => item.status !== 'rendering');
      if (oldest) this.tasks.delete(oldest.id);
    }
    this.tasks.set(task.id, task);
  }

  private lookup(id: string): Task | undefined {
    const cached = this.tasks.get(id);
    if (cached) return cached;
    const saved = this.archive.read<ArchivedTask>(id);
    const waiting = saved ? this.queued.get(saved.book)?.get(id) : undefined;
    const task = saved ? this.restore(saved, waiting?.config, waiting) : undefined;
    if (task) {
      this.cacheTask(task);
      this.noteChapter(task);
      this.indexAudio(task);
    }
    return task;
  }

  private get(id: unknown): Task {
    this.loadHistory();
    const task = typeof id === 'string' ? this.lookup(id) : undefined;
    if (!task) throw new HttpError(404, '小说朗读任务不存在或已过期');
    return task;
  }

  private viewUrl(id: string) {
    return `${this.origin() ?? ''}${TTS_API_PATH}/narration?id=${id}`;
  }

  private summary(task: Task) {
    return {
      id: task.id, book: task.book, chapter: task.chapter, title: task.plan.title,
      bookTitle: this.books.get(task.book)?.title?.value, status: task.status, provider: task.plan.config.provider,
      format: task.format, cast: task.plan.cast, aliases: task.input.aliases ?? {}, pauseMs: task.input.pauseMs ?? 0,
      uncertain: task.plan.uncertain, sharedVoices: task.plan.sharedVoices, unmapped: task.plan.unmapped,
      fallbackVoice: task.plan.fallbackVoice, speed: narrationSpeed(task.input.speed),
      total: task.plan.parts.length, ready: task.parts.length,
      remainingUploadChapters: this.remainingUploadChapters(task),
      viewUrl: this.viewUrl(task.id),
    };
  }

  private edgeLookahead(task: Task, windowIndices: ReadonlyMap<string, number>): Map<string, NarrationLookahead[]> {
    const candidates = new Map<string, NarrationLookahead[]>();
    if (task.batch === undefined) return candidates;
    const following = this.queued.get(task.book);
    if (!following) return candidates;
    const owners = new Map<string, (() => boolean)[]>();
    let scanned = 0;
    for (const [id, waiting] of following) {
      if (waiting.batch !== task.batch) continue;
      if (scanned++ >= EDGE_LOOKAHEAD_CHAPTERS) break;
      const next = this.lookup(id);
      if (!next || next.plan.config.provider !== 'edge' || next.format !== 'wav' || next.masterAudio !== task.masterAudio) continue;
      // Only the revised chapter's own render checks its archived clips before requesting new audio.
      if (next.reuseFrom || next.plan.config.lexicon !== task.plan.config.lexicon) continue;
      const wanted = () => following.get(id) === waiting;
      for (const { voice, text } of next.plan.parts.slice(0, EDGE_WINDOW)) {
        const key = edgeWindowKey(voice, text);
        if (windowIndices.has(key)) continue;
        const existing = owners.get(key);
        if (existing) { existing.push(wanted); continue; }
        // Cancelling one queued chapter must not discard a line still needed by another.
        const chapters = [wanted];
        owners.set(key, chapters);
        const candidate = { text, wanted: () => chapters.some(check => check()) };
        const voiceParts = candidates.get(voice);
        if (voiceParts) voiceParts.push(candidate);
        else candidates.set(voice, [candidate]);
      }
    }
    return candidates;
  }

  private chapterReuse(task: Task, signal: AbortSignal) {
    const clips = new Map<string, ArchivedClip>();
    // The previous version has its own audio, independent of the shared cache.
    // Walk past partial revisions to reach the last complete version.
    for (let id = task.reuseFrom, started = task.started; id;) {
      const previous = this.lookup(id);
      if (!previous || previous.book !== task.book || previous.chapter !== task.chapter || previous.started >= started) break;
      for (const [key, clip] of this.chapterAudio(previous)) {
        if (!clips.has(key)) clips.set(key, clip);
      }
      if (previous.status === 'complete') break;
      id = previous.reuseFrom;
      started = previous.started;
    }
    return async (key: string) => {
      const source = clips.get(key);
      if (source) {
        const data = await this.archive.readPart(source.file, source.range, signal);
        if (data) return { data, duration: source.duration };
        clips.delete(key);
      }
      const shared = this.archivedParts.get(key);
      if (!shared) return undefined;
      const alreadyTried = shared.file === source?.file && shared.range.offset === source.range.offset
        && shared.range.length === source.range.length;
      const data = alreadyTried ? undefined : await this.archive.readPart(shared.file, shared.range, signal);
      if (!data && this.archivedParts.get(key) === shared) this.archivedParts.delete(key);
      return data ? { data, duration: shared.duration } : undefined;
    };
  }

  private async render(task: Task) {
    const { plan } = task;
    const signal = task.abort.signal;
    const useEdgeBatch = plan.config.provider === 'edge' && task.format === 'wav';
    const name = `novel_${task.id}.${task.format}`;
    let synthesisFailure: Error | undefined;
    const running = new Map<number, Promise<ClipResult>>();
    const isCustom = plan.config.provider === 'custom';
    const parallel = isCustom ? plan.config.customNarrationConcurrency : plan.config.provider === 'gsv' ? 1 : 2;
    // A compatible server can finish a later clip before the head of the queue.
    // Keep one extra clip buffered without increasing concurrent requests.
    const bufferLimit = parallel + (isCustom && parallel > 1 ? 1 : 0);
    const reuse = this.chapterReuse(task, signal);
    let consumed = 0;
    let next = 0;
    let pending = 0;
    let failed = false;
    const fill = () => {
      while (!signal.aborted && !failed && pending < parallel && next < Math.min(consumed + bufferLimit, plan.parts.length)) {
        const index = next++;
        const part = plan.parts[index];
        pending++;
        const delivery = directedConfig(plan.config, task.input.directions, part.role, part.voice, part.text);
        running.set(index, this.tts.synthesizeNarrationPart(part.text, part.voice, delivery, signal,
          { reuse, masterAudio: task.masterAudio, opening: index === 0 }).then(clip => {
          pending--;
          fill();
          return { clip };
        }, error => {
          failed = true;
          pending--;
          return { error };
        }));
      }
    };
    const repeats = new Map<number, number>();
    const launchEdgeWindow = (start: number) => {
      const groups: number[][] = [];
      const last = new Map<string, { indices: number[]; chars: number }>();
      const windowIndices = new Map<string, number>();
      repeats.clear();
      const first = plan.parts[0];
      let openingChars = first.text.length;
      for (let index = start; index < Math.min(start + EDGE_WINDOW, plan.parts.length); index++) {
        const { text, voice } = plan.parts[index];
        const key = edgeWindowKey(voice, text);
        const original = windowIndices.get(key);
        if (original !== undefined) { repeats.set(index, original); continue; }
        windowIndices.set(key, index);
        // Count this voice's short turns, even when several other speakers intervene.
        if (start === 0 && index > 0 && voice === first.voice && !last.has(voice) && groups[0].length < 3
          && first.text.length <= 24 && openingChars + text.length + 2 <= 46) {
          groups[0].push(index);
          openingChars += text.length + 2;
          continue;
        }
        const open = index === 0 ? undefined : last.get(voice);
        if (open && open.chars + text.length + 2 <= EDGE_GROUP_CHARS && open.indices.length < EDGE_GROUP_PARTS) {
          open.indices.push(index);
          open.chars += text.length + 2;
        } else {
          const indices = [index];
          groups.push(indices);
          if (index !== 0) last.set(voice, { indices, chars: text.length });
        }
      }
      const lookaheadByVoice = start + EDGE_WINDOW >= plan.parts.length ? this.edgeLookahead(task, windowIndices) : undefined;
      let aheadCount = 0;
      for (const indices of groups) {
        const completions: ((result: ClipResult) => void)[] = [];
        for (const [sub, index] of indices.entries()) {
          running.set(index, new Promise(resolve => { completions[sub] = resolve; }));
        }
        const onClip = (index: number, clip: Clip) => completions[index]({ clip });
        const voice = plan.parts[indices[0]].voice;
        const texts = indices.map(index => plan.parts[index].text);
        const opening = indices[0] === 0;
        const lookahead: NarrationLookahead[] = [];
        const candidates = opening ? undefined : lookaheadByVoice?.get(voice);
        if (candidates?.length && aheadCount < EDGE_GROUP_PARTS) {
          let chars = texts.join('\n\n').length;
          const budget = Math.min(EDGE_GROUP_PARTS - texts.length, EDGE_GROUP_PARTS - aheadCount);
          while (candidates.length && lookahead.length < budget) {
            const candidate = candidates[0];
            if (chars + candidate.text.length + 2 > EDGE_GROUP_CHARS) break;
            lookahead.push(candidates.shift()!);
            chars += candidate.text.length + 2;
          }
          aheadCount += lookahead.length;
        }
        void this.tts.synthesizeEdgeNarration(texts, voice, plan.config, signal,
          { reuse, masterAudio: task.masterAudio, opening, onClip, lookahead })
          .then(clips => clips.forEach((clip, index) => onClip(index, clip)),
            error => completions.forEach(complete => complete({ error })));
      }
      // Share synthesis only. Every occurrence still has its own role, pause, archive range and checkpoint.
      for (const [index, original] of repeats) running.set(index, running.get(original)!);
    };
    try {
      await writeNarrationAudio(join(this.archive.directory, name), signal, async append => {
        if (!useEdgeBatch) fill();
        for (const [index, part] of plan.parts.entries()) {
          signal.throwIfAborted();
          if (useEdgeBatch && index % EDGE_WINDOW === 0) launchEdgeWindow(index);
          const result = await running.get(index)!;
          running.delete(index);
          signal.throwIfAborted();
          if ('error' in result) {
            synthesisFailure = new Error(`第 ${index + 1} 段（${part.role}）生成失败：${String((result.error as Error)?.message ?? result.error)}`);
            if (task.parts.length === 0) throw synthesisFailure;
            break;
          }
          if (!useEdgeBatch) {
            consumed = index + 1;
            fill();
          }
          const { clip } = result;
          const pauseMs = index > 0 && plan.parts[index - 1].role !== part.role ? Number(task.input.pauseMs ?? 0) : 0;
          const path = join(this.audio.directory, clip.filename);
          const range = await append(path, pauseMs).catch(async error => {
            // A repeated turn can outlive its temporary cache entry. Its first
            // occurrence is already in the chapter, without the leading pause.
            const original = repeats.get(index);
            if (error.code !== 'ENOENT' || original === undefined) throw error;
            const stored = task.parts[original]?.archived;
            if (stored?.key !== clip.filename) throw error;
            const data = await this.archive.readPart(name, stored.range, signal);
            if (!data) throw error;
            this.audio.saveRaw(clip.filename, data);
            return append(path, pauseMs);
          });
          const pauseBefore = pauseMs ? Math.round(pauseMs * range.sampleRate / 1000) / range.sampleRate : 0;
          const checkpoint = { duration: clip.duration, pauseBefore, archived: { key: clip.filename, range } };
          await this.archive.checkpoint(task.id, checkpoint);
          task.filename = name;
          task.firstAudioMs ??= Math.max(0, Date.now() - (task.renderStarted ?? task.started));
          task.duration += clip.duration + pauseBefore;
          task.parts.push({ ...part, ...checkpoint, url: clip.audioUrl });
          this.rememberClip(clip.filename, { file: name, range, duration: clip.duration });
          this.notifyProgress(task);
        }
      });
      if (synthesisFailure) throw synthesisFailure;
      task.audioUrl = this.archiveUrl(name);
      task.status = 'complete';
    } catch (error) {
      task.status = signal.aborted ? 'cancelled' : 'failed';
      if (!signal.aborted) task.error = String((error as Error)?.message ?? error).slice(0, 400);
      task.abort.abort();
    } finally {
      task.ended = Date.now();
      this.indexAudio(task);
      this.noteChapter(task);
      this.notifyProgress(task);
      await Promise.allSettled(running.values());
      try {
        this.record(task);
        this.archive.discardCheckpoint(task.id);
        if (!task.filename) this.archive.discardAudio(name);
      } catch (error) { task.error ??= `保存小说记录失败：${(error as Error).message}`; }
    }
  }
}
