import { MPEGDecoder } from 'mpg123-decoder';
import type { SpeechCue } from './types.js';
import { float32ToInt16 } from './wav-stream.js';

const spoken = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Only regroup audio when each word fits an original segment and the joins lie in actual pauses. */
export function edgeNarrationCuts(lines: readonly string[], cues: readonly SpeechCue[]): number[] | undefined {
  const words = cues.map(cue => ({ ...cue, text: spoken(cue.text) })).filter(cue => cue.text);
  const ranges: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const line of lines) {
    const target = spoken(line);
    const begin = cursor;
    let length = 0;
    while (length < target.length && cursor < words.length) {
      const word = words[cursor];
      if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start
        || (cursor > 0 && word.start < words[cursor - 1].start) || !target.startsWith(word.text, length)) return undefined;
      length += word.text.length;
      cursor++;
    }
    if (begin === cursor || length !== target.length) return undefined;
    ranges.push({ start: words[begin].start, end: words[cursor - 1].end });
  }
  if (cursor !== words.length) return undefined;
  const cuts: number[] = [];
  for (let i = 1; i < ranges.length; i++) {
    const before = ranges[i - 1].end;
    const after = ranges[i].start;
    if (after - before < 0.09) return undefined;
    cuts.push((before + after) / 2);
  }
  return cuts;
}

export async function decodeEdgeNarration(mp3: Buffer, cuts: number[], signal: AbortSignal) {
  if (mp3.length > 2 * 1024 * 1024) throw new Error('Edge 返回的配音分组过大');
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    signal.throwIfAborted();
    const output = decoder.decode(mp3);
    if (output.errors.length || output.sampleRate !== 24000 || !output.channelData.length || !output.samplesDecoded) {
      throw new Error('无法解码 Edge 的 24 kHz 音频');
    }
    // mpg123 returns two identical channels for Edge's mono MP3.
    const channel = output.channelData[0];
    const bounds = [0, ...cuts.map(time => Math.round(time * output.sampleRate)), channel.length];
    if (bounds.some((value, index) => index > 0 && value <= bounds[index - 1])) return undefined;
    // An unlikely alignment error must never cut through audible speech.
    for (const boundary of bounds.slice(1, -1)) {
      const edge = channel.subarray(Math.max(0, boundary - 120), boundary + 120);
      if (edge.some(sample => Math.abs(sample) > 0.045)) return undefined;
    }
    const wave = float32ToInt16(Buffer.from(channel.buffer, channel.byteOffset, channel.byteLength));
    return bounds.slice(1).map((end, index) => wave.subarray(bounds[index] * 2, end * 2));
  } finally { decoder.free(); }
}
