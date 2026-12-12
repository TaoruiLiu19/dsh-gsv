import { randomUUID } from 'node:crypto';
import { link, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildWav16 } from '../../lib/providers/deepseek.js';

export async function seedLongWavBook(archive) {
  await mkdir(archive, { recursive: true });
  const book = randomUUID();
  const sampleRate = 24000;
  const chapterBytes = 16 * 1024 * 1024;
  const chapters = 257;
  const samples = Buffer.alloc(chapterBytes);
  samples.writeInt16LE(1234, 0);
  samples.writeInt16LE(-5678, chapterBytes - 2);
  const template = join(archive, book + '-fixture.wav');
  await writeFile(template, buildWav16(samples, sampleRate));
  const cast = { 旁白: 'voice-reader' };
  for (let chapter = 1; chapter <= chapters; chapter++) {
    const id = chapter === 1 ? book : randomUUID();
    const filename = `novel_${id}.wav`;
    await link(template, join(archive, filename));
    await writeFile(join(archive, id + '.json'), JSON.stringify({
      id, chapter, started: chapter, filename, book, provider: 'custom', format: 'wav', status: 'complete',
      input: { provider: 'custom', cast, bookTitle: '长篇样书', script: '旁白｜章节。' },
      parts: [], plan: { parts: [], cast, title: `第 ${chapter} 章` },
    }));
  }
  return { book, sampleRate, chapterBytes, chapters };
}
