import { speechSentences } from './segmenter.js';
import { MAX_SEGMENTED_TEXT_LENGTH, speechSurface, TextCleaner } from './text-cleaner.js';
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
  committed?: { id: string; text: string };
  emitted: boolean;
  settings: Config;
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
      this.attempt = { id: frame.attemptId, raw: '', fenced: '', overflow: false,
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
    const emit = (text: string) => {
      if (!/[\p{L}\p{N}]/u.test(text)) return;
      attempt.emitted = true;
      this.add(`${attempt.id}:${this.sequence + 1}`, text, attempt);
    };
    for (;;) {
      const token = attempt.fenced || /```|~~~/u.exec(attempt.raw)?.[0];
      if (!token) break;
      const marker = attempt.raw.indexOf(token);
      if (marker < 0) break;
      if (!attempt.fenced) emit(speechSurface(attempt.raw.slice(0, marker), false));
      attempt.raw = attempt.raw.slice(marker + 3);
      attempt.fenced = attempt.fenced ? '' : token;
    }
    if (attempt.fenced) {
      attempt.raw = final ? '' : attempt.raw.match(/(?:`{1,2}|~{1,2})$/)?.[0] ?? '';
      return;
    }
    let consumed = 0;
    const visible = speechSurface(attempt.raw, !final);
    for (const segment of speechSentences(visible, !final)) {
      emit(segment);
      consumed += segment.length;
    }
    attempt.raw = attempt.raw.slice(consumed);
  }
}
