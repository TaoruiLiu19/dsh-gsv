import { speechSentences } from './segmenter.js';
import { FIRST_SEGMENT_MAX_CHARS, MAX_SEGMENTED_TEXT_LENGTH, speechSurface, TextCleaner } from './text-cleaner.js';
import type { Config } from './types.js';

export type AssistantFrame =
  | { type: 'start'; attemptId: string }
  | { type: 'chunk'; attemptId: string; chunk: { type: string; text?: string } }
  | { type: 'end'; attemptId: string; outcome: { kind: string; eventType?: string } };

export interface PendingSpeech {
  seq: number;
  messageId: string;
  text: string;
  attemptId?: string;
  signal?: AbortSignal;
  config?: Config;
}

interface Attempt {
  id: string;
  controller: AbortController;
  raw: string;
  fenced: string;
  overflow: boolean;
  midLine: boolean;
  committed?: { id: string; text: string };
  emitted: boolean;
  settings: Config;
}

// Start long spoken replies at a real pause, without splitting numbers, words
// or Markdown placeholders. Paid providers keep their sentence request count.
function openingClause(surface: string, raw: string): number {
  // Inspect only a bounded window once. A list of thousands of commas
  // should not repeatedly rescan an ever-growing sentence.
  const head = surface.slice(0, 240);
  if (!/[，；,;]/u.test(head)) return 0;
  let han = 0, letters = 0;
  for (const hit of head.matchAll(/\p{L}|[，；]|[,;](?=\s)/gu)) {
    if (/\p{L}/u.test(hit[0])) {
      letters++;
      if (/\p{Script=Han}/u.test(hit[0])) han++;
    } else if (han >= 14 || letters >= 40) {
      const end = hit.index + 1;
      return /[\[\]`|*_~]|https?:\/\//iu.test(raw.slice(0, end)) ? 0 : end;
    }
  }
  return 0;
}

export class LiveSpeechQueue {
  readonly items: PendingSpeech[] = [];
  readonly cancelled: string[] = [];
  sequence = 0;
  revision = 0;
  private readonly listeners = new Set<() => void>();
  private retained = 0;

  get liveReaderSignal(): AbortSignal | undefined {
    return this.listeners.size ? this.attempt?.controller.signal : undefined;
  }

  // Long polls carry only a cursor. A withdrawal wakes the player even if
  // there is no new sentence. A bounded timeout tolerates lost connections.
  async waitForChange(revision: number, timeout: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (revision !== this.revision || this.listeners.size >= 16 || timeout <= 0) return;
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.listeners.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.min(timeout, 1500));
      this.listeners.add(finish);
      signal.addEventListener('abort', finish, { once: true });
    });
    signal.throwIfAborted();
  }

  private notify() {
    this.revision++;
    for (const wake of this.listeners) wake();
  }

  private attempt?: Attempt;

  add(messageId: string, text: string, attempt?: Attempt): void {
    if (!text.trim() || this.items.some(item => item.messageId === messageId)) return;
    this.items.push({ seq: ++this.sequence, messageId, text, ...(attempt ? {
      attemptId: attempt.id, signal: attempt.controller.signal, config: attempt.settings,
    } : {}) });
    this.retained += text.length;
    // One rapidly generated answer can easily contain more than 32 sentences.
    // Bound both the item count and the text held per session.
    while (this.items.length > (attempt ? 512 : 32) ||
      (this.items.length > 1 && this.retained > MAX_SEGMENTED_TEXT_LENGTH * 2)) {
      this.retained -= this.items.shift()!.text.length;
    }
    this.notify();
  }

  // Once generation is committed, adjacent short sentences need not open
  // one Edge connection each. Never wait to fill a batch or mutate the queue:
  // another reader may be following sentence-by-sentence in the same session.
  edgeBatch(item: PendingSpeech): Pick<PendingSpeech, 'seq' | 'text'> {
    let { seq, text } = item;
    if (item.config?.provider !== 'edge' || !item.signal || item.signal.aborted
      || item.signal === this.attempt?.controller.signal) return { seq, text };
    const start = this.items.indexOf(item);
    if (start < 0) return { seq, text };
    for (const next of this.items.slice(start + 1, start + 3)) {
      if (next.signal !== item.signal || next.seq !== seq + 1 || text.length + next.text.length > FIRST_SEGMENT_MAX_CHARS) break;
      text += next.text;
      seq = next.seq;
    }
    return { seq, text };
  }

  commit(messageId: string, text: string, live: boolean): void {
    if (live && this.attempt) this.attempt.committed = { id: messageId, text };
    else this.add(messageId, text, undefined);
  }

  accept(frame: AssistantFrame, config: Config): void {
    if (!config.autoPlay || !config.liveReply) {
      if (this.attempt) this.withdraw(this.attempt);
      this.attempt = undefined;
      return;
    }
    if (frame.type === 'start') {
      if (this.attempt) this.withdraw(this.attempt);
      this.attempt = { id: frame.attemptId, raw: '', fenced: '', overflow: false, midLine: false,
        emitted: false, controller: new AbortController(), settings: config };
      return;
    }
    const active = this.attempt;
    if (!active || active.id !== frame.attemptId) return;
    if (frame.type === 'chunk') {
      if (frame.chunk.type === 'text-delta' && frame.chunk.text) this.consume(active, frame.chunk.text, false);
      return;
    }
    if (frame.outcome.kind === 'committed' && frame.outcome.eventType === 'assistant/message') {
      this.consume(active, '', true);
      if (!active.emitted && active.committed && TextCleaner.clean(active.committed.text)) {
        this.add(active.committed.id, active.committed.text, active);
      }
    } else {
      this.withdraw(active);
    }
    this.attempt = undefined;
  }

  private withdraw(attempt: Attempt): void {
    attempt.controller.abort();
    this.cancelled.push(attempt.id);
    if (this.cancelled.length > 16) this.cancelled.shift();
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].attemptId === attempt.id) {
        this.retained -= this.items[i].text.length;
        this.items.splice(i, 1);
      }
    }
    this.notify();
  }

  private consume(attempt: Attempt, delta: string, final: boolean): void {
    if (attempt.overflow) return;
    attempt.raw += delta;
    if (attempt.raw.length > MAX_SEGMENTED_TEXT_LENGTH) {
      attempt.raw = '';
      attempt.overflow = true;
      return;
    }
    let midLine = attempt.midLine;
    const emit = (text: string) => {
      if (!/[\p{L}\p{N}]/u.test(text)) return;
      attempt.emitted = true;
      this.add(`${attempt.id}:${this.sequence + 1}`, text, attempt);
    };
    for (;;) {
      const before = attempt.raw;
      let cut: number;
      if (attempt.fenced) {
        const closing = new RegExp('^ {0,3}' + attempt.fenced[0] + '{' + attempt.fenced.length + ',}', 'mu').exec(before);
        if (!closing) break;
        cut = closing.index + closing[0].length;
        attempt.fenced = '';
      } else {
        const opening = /^ {0,3}(`{3,}|~{3,})/mu.exec(before);
        if (!opening) break;
        cut = opening.index + opening[0].length;
        emit(speechSurface(before.slice(0, opening.index), false, midLine));
        attempt.fenced = opening[1];
      }
      attempt.raw = before.slice(cut);
      midLine = cut > 0 ? before[cut - 1] !== '\n' : midLine;
    }
    if (attempt.fenced) {
      attempt.raw = final ? '' : attempt.raw.match(/(?:`{1,2}|~{1,2})$/)?.[0] ?? '';
      attempt.midLine = midLine;
      return;
    }
    let consumed = 0;
    const visible = speechSurface(attempt.raw, !final, midLine);
    const provider = attempt.settings.provider;
    let pending = '';
    for (const segment of speechSentences(visible, !final)) {
      pending += segment;
      // A one-character Mandarin reply is more reliable with its next line of
      // context. Never add words, drop a final interjection or join two attempts.
      if (provider === 'gsv' && /^[\s\p{P}]*\p{Script=Han}[\s\p{P}]*$/u.test(pending)) continue;
      emit(pending);
      consumed += pending.length;
      pending = '';
    }
    if (final && pending) {
      emit(pending);
      consumed += pending.length;
    }
    if (!final && !attempt.emitted && (provider === 'edge' || provider === 'gsv')) {
      const tail = visible.slice(consumed);
      const end = openingClause(tail, attempt.raw.slice(consumed));
      if (end) {
        emit(tail.slice(0, end));
        consumed += end;
      }
    }
    if (consumed > 0) {
      const before = attempt.raw;
      attempt.raw = before.slice(consumed);
      midLine = before[consumed - 1] !== '\n';
    }
    attempt.midLine = midLine;
  }
}
