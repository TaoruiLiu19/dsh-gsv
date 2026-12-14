const FULL_SCALE = 32768;
const TARGET_LEVEL = FULL_SCALE * 10 ** (-21 / 20);
const PEAK_CEILING = FULL_SCALE * 0.94;
const MAX_BOOST = 10 ** (8 / 20);
const MAX_CLEAN_BOOST = 10 ** (20 / 20);
const TARGET_NOISE_FLOOR = FULL_SCALE * 10 ** (-41 / 20);
const PHASES = 128;
const RADIUS = 12;
export const MAX_NARRATION_PCM_BYTES = 16 * 1024 * 1024;

/** Reject silence including a few bits of dither. This is deliberately not a speech/noise classifier. */
export function hasNarrationSignal(data: Buffer): boolean {
  for (let offset = 0; offset + 1 < data.length; offset += 2) {
    if (Math.abs(data.readInt16LE(offset)) >= 8) return true;
  }
  return false;
}

/** GSV can leave a long, nearly silent gap between inference chunks. Inspect
 * the finished line, never the assembled chapter with its explicit pauses. */
export function shortenGsvPauses(data: Buffer, sampleRate: number, text: string): Buffer {
  // No phoneme timing is available. Allow a longer hold throughout a line
  // containing an ellipsis or a dramatic dash rather than guessing its position.
  const hold = /…|\.{3}|——/u.test(text) ? 0.88 : 0.52;
  const threshold = Math.round(hold * sampleRate);
  const frames = data.length / 2;
  if (frames <= threshold || !Number.isInteger(frames) || !Number.isFinite(sampleRate) || sampleRate < 8000) return data;
  const step = Math.round(sampleRate * 0.01);
  const pieces: Buffer[] = [];
  let start = 0;
  let copied = 0;
  for (let i = 0; i < frames; i += step) {
    const end = Math.min(i + step, frames);
    // Both the 10 ms energy and instantaneous peak must be low. Do not
    // bridge a breath or a quiet consonant just because its average is low.
    const limit = 32 ** 2 * (end - i);
    let power = 0;
    for (let j = i; j < end; j++) {
      const sample = data.readInt16LE(j * 2);
      power += sample * sample;
      if (Math.abs(sample) > 160 || power > limit) { power = Infinity; break; }
    }
    if (power <= limit) continue;
    const gap = i - start;
    if (start > 0 && gap > threshold) {
      // Keep some variation in the pauses, with at least 250 ms on either
      // side. Blend only inside the quiet centre to avoid a discontinuity.
      const keep = threshold + Math.round(Math.min((gap - threshold) / 4, sampleRate * 0.1));
      const left = start + Math.floor((keep - step) / 2);
      const right = left + gap - keep;
      const blend = Buffer.allocUnsafe(step * 2);
      for (let j = 0; j < step; j++) {
        const mix = (1 - Math.cos(Math.PI * j / (step - 1))) / 2;
        const before = data.readInt16LE((left + j) * 2);
        const after = data.readInt16LE((right + j) * 2);
        blend.writeInt16LE(Math.round(before + mix * (after - before)), j * 2);
      }
      pieces.push(data.subarray(copied * 2, left * 2), blend);
      copied = right + step;
    }
    start = end;
  }
  if (!pieces.length) return data;
  pieces.push(data.subarray(copied * 2));
  return Buffer.concat(pieces);
}

/** A single plosive shouldn't turn down the whole line. Bound both ends of
 * each 5 ms interval, so interpolating between them cannot clip any sample. */
function limitPeaks(data: Buffer, from: number, to: number, step: number, gain: number) {
  const envelope = new Float64Array(Math.ceil((to - from) / step) + 1).fill(gain);
  for (let i = 0; i < envelope.length - 1; i++) {
    const start = from + i * step;
    const stop = Math.min(to, start + step);
    let peak = 0;
    for (let frame = start; frame < stop; frame++) {
      peak = Math.max(peak, Math.abs(data.readInt16LE(frame * 2)));
    }
    if (peak * gain <= PEAK_CEILING) continue;
    const safe = PEAK_CEILING / peak;
    envelope[i] = Math.min(envelope[i], safe);
    envelope[i + 1] = Math.min(envelope[i + 1], safe);
  }
  // Anticipate a peak quickly, then recover over a longer interval (~50 ms time constant).
  for (let i = envelope.length - 2; i >= 0; i--) {
    envelope[i] = Math.min(envelope[i], gain + (envelope[i + 1] - gain) * 0.4);
  }
  for (let i = 1; i < envelope.length; i++) {
    envelope[i] = Math.min(envelope[i], gain + (envelope[i - 1] - gain) * 0.9);
  }
  return envelope;
}

function resample(data: Buffer, sourceRate: number, targetRate: number) {
  if (sourceRate === targetRate) return data;
  const ratio = sourceRate / targetRate;
  const frames = data.length / 2;
  const outputBytes = Math.max(1, Math.round(frames / ratio)) * 2;
  if (outputBytes > MAX_NARRATION_PCM_BYTES) throw new Error('该段音频过长，请拆成更短的台词');
  const output = Buffer.allocUnsafe(outputBytes);
  // Windowed sinc with a low-pass cutoff when downsampling to suppress aliasing.
  const cutoff = Math.min(1, 1 / ratio) * 0.94;
  const weights = Array.from({ length: PHASES }, (_, phase) => {
    const taps = new Float64Array(RADIUS * 2);
    let sum = 0;
    for (let tap = 0; tap < taps.length; tap++) {
      const offset = tap - RADIUS + 1 - phase / PHASES;
      const angle = Math.PI * offset * cutoff;
      const window = 0.5 + 0.5 * Math.cos(Math.PI * offset / RADIUS);
      taps[tap] = window * (angle === 0 ? 1 : Math.sin(angle) / angle);
      sum += taps[tap];
    }
    return taps.map(value => value / sum);
  });
  for (let index = 0; index < output.length / 2; index++) {
    const position = index * ratio;
    const center = Math.floor(position);
    const taps = weights[Math.floor((position - center) * PHASES)];
    const start = center - RADIUS + 1;
    let sample = 0;
    for (let tap = 0; tap < taps.length; tap++) {
      const frame = Math.min(frames - 1, Math.max(0, start + tap));
      sample += data.readInt16LE(frame * 2) * taps[tap];
    }
    output.writeInt16LE(Math.max(-FULL_SCALE, Math.min(FULL_SCALE - 1, Math.round(sample))), index * 2);
  }
  return output;
}

/** A light pass for finished clips. Preserve speech dynamics and trim only quiet edges. */
export function masterNarrationPcm(input: Buffer, sourceRate: number, sampleRate = sourceRate): Buffer {
  if (![sourceRate, sampleRate].every(rate => Number.isInteger(rate) && rate >= 8000 && rate <= 192000)
    || !input.length || input.length % 2 || input.length > MAX_NARRATION_PCM_BYTES) {
    throw new Error('该段音频采样率不受支持，或已超过单段大小上限');
  }
  const data = resample(input, sourceRate, sampleRate);
  const frames = data.length / 2;
  // A clip shorter than the two ramps has no steady region. Preserve its samples.
  if (frames <= 2 * Math.ceil(sampleRate * 0.003)) return data;
  if (frames < sampleRate * 0.15) {
    // Too short to measure loudness reliably. Ramp the edges over at most
    // 3 ms starting from the preceding sample of silence, without padding.
    const fade = Math.min(Math.floor(frames / 2), Math.ceil(sampleRate * 0.003));
    const output = Buffer.from(data);
    for (let i = 0; i < fade; i++) {
      const scale = (i + 1) / (fade + 1);
      const end = (frames - i - 1) * 2;
      output.writeInt16LE(Math.round(data.readInt16LE(i * 2) * scale), i * 2);
      output.writeInt16LE(Math.round(data.readInt16LE(end) * scale), end);
    }
    return output;
  }
  const window = Math.round(sampleRate * 0.02);
  const powers: number[] = [];
  let loudest = 0;
  let peak = 0;
  for (let from = 0; from < frames; from += window) {
    const to = Math.min(frames, from + window);
    let squares = 0;
    for (let frame = from; frame < to; frame++) {
      const sample = data.readInt16LE(frame * 2);
      peak = Math.max(peak, Math.abs(sample));
      squares += sample ** 2;
    }
    const power = squares / (to - from);
    powers.push(power);
    loudest = Math.max(loudest, power);
  }
  if (loudest < 32 ** 2) return data;
  // A brief outlier or a partial last window must not gate out the rest of the voice.
  const audible = powers.filter(power => power >= 32 ** 2);
  if (audible.length >= 10) {
    audible.sort((a, b) => b - a);
    // Ignore at most two windows (40 ms), never whole words.
    const reference = audible[Math.min(2, Math.floor(audible.length / 10))];
    loudest = Math.min(loudest, reference * 4);
  }
  const levelGate = Math.max(32 ** 2, loudest * 0.01);
  const activity = Math.max(16 ** 2, Math.min(66 ** 2, loudest * 0.001));
  let first = 0;
  let last = 0;
  let voicedPower = 0;
  let voicedCount = 0;
  for (const [index, power] of powers.entries()) {
    if (power >= activity) {
      if (!last) first = index * window;
      last = (index + 1) * window;
    }
    if (power >= levelGate) {
      voicedPower += Math.min(power, loudest);
      voicedCount++;
    }
  }
  const from = Math.max(0, first - Math.round(sampleRate * 0.12));
  const to = Math.min(frames, last + Math.round(sampleRate * 0.18));
  const rms = Math.sqrt(voicedPower / voicedCount);
  let maxBoost = MAX_BOOST;
  if (TARGET_LEVEL / rms > MAX_BOOST) {
    // Use the quieter windows to estimate the floor without treating quiet syllables as noise.
    const quietPowers = powers.filter(power => power < levelGate).sort((a, b) => a - b);
    if (quietPowers.length >= 4) {
      const noiseFloor = Math.sqrt(quietPowers[Math.floor(quietPowers.length / 4)]);
      const noiseSafeBoost = TARGET_NOISE_FLOOR / Math.max(1, noiseFloor);
      maxBoost = Math.max(MAX_BOOST, Math.min(MAX_CLEAN_BOOST, noiseSafeBoost));
    }
  }
  const gain = Math.min(TARGET_LEVEL / rms, maxBoost);
  const fade = Math.ceil(sampleRate * 0.005);
  const envelope = peak * gain > PEAK_CEILING ? limitPeaks(data, from, to, fade, gain) : undefined;
  const output = Buffer.allocUnsafe((to - from) * 2);
  for (let frame = from; frame < to; frame++) {
    const fadeIn = (frame - from) / fade;
    const fadeOut = (to - 1 - frame) / fade;
    const i = Math.floor(fadeIn);
    const level = envelope ? envelope[i] + (envelope[i + 1] - envelope[i]) * (fadeIn - i) : gain;
    const amplitude = level * Math.min(1, fadeIn, fadeOut);
    output.writeInt16LE(Math.round(data.readInt16LE(frame * 2) * amplitude), (frame - from) * 2);
  }
  return output;
}
