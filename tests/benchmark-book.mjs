// Run after building. The supplied book is read locally and never synthesized.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AudioStore } from '../lib/audio-store.js';
import { snapshotConfig } from '../lib/config.js';
import { readNovelStream } from '../lib/narration-import.js';
import { resolveUploadInBatches } from '../lib/narration-plan.js';
import { NarrationTasks } from '../lib/narration-tasks.js';
import { TTSService } from '../lib/tts.service.js';

const file = process.argv[2];
if (!file) throw new Error('Usage: node tests/benchmark-book.mjs <book.epub>');
const { size } = await stat(file);
const signal = AbortSignal.timeout(240000);
const root = await mkdtemp(join(tmpdir(), 'dsh-book-benchmark-'));
const audio = new AudioStore(undefined, 'test', root);
const config = () => snapshotConfig({ provider: 'edge' });
const open = () => new NarrationTasks(config, new TTSService(config, audio), audio);
let tasks = open();
let stamp = performance.now();
let last = stamp;
let gap = 0;
const timer = setInterval(() => {
  const now = performance.now();
  gap = Math.max(now - last, gap);
  last = now;
}, 5);
async function measure(stage) {
  const elapsed = performance.now() - stamp;
  await delay(10);
  console.log(stage, { ms: Math.round(elapsed), maxIntervalMs: Math.round(gap),
    peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) });
  gap = 0;
  stamp = performance.now();
}
try {
  const novel = await readNovelStream(basename(file), () => createReadStream(file), signal, size);
  await measure('parse');
  const chapters = await resolveUploadInBatches(novel.chapters, 1, signal);
  await measure('roles');
  const saved = await tasks.submitBook(chapters, { provider: 'edge', bookTitle: novel.bookTitle, draft: true },
    signal, { fingerprint: novel.fingerprint, chapter: 1, total: novel.chapters.length, automatic: true });
  await measure('write');
  await tasks.dispose();
  tasks = open();
  await tasks.ready();
  const restored = tasks.status(tasks.library()[0].id).chapters.length;
  await measure('reopen');
  assert.equal(saved.chapterCount, chapters.length);
  assert.equal(restored, saved.chapterCount);
  console.log({ total: novel.chapters.length, saved: saved.chapterCount, restored });
} finally {
  clearInterval(timer);
  await tasks.dispose();
  audio.dispose();
  await rm(root, { recursive: true, force: true });
}
