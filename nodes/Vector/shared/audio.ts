/**
 * Vector voice speaks 48 kHz mono 16-bit PCM. WAV files are converted here in plain JavaScript (n8n's Docker image has
 * no ffmpeg); other formats go through the SDK's ffmpeg decoder, which needs ffmpeg installed.
 */
export const RATE = 48_000;

export interface Wav {
  rate: number;
  channels: number;
  /** Interleaved samples in -1..1. */
  samples: Float32Array;
}

export function isWav(b: Buffer): boolean {
  return b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE";
}

export function parseWav(b: Buffer): Wav {
  if (!isWav(b)) throw new Error("Not a WAV file");
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      let format = b.readUInt16LE(body);
      if (format === 0xfffe && size >= 26) format = b.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: b.readUInt16LE(body + 2), rate: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV has no format chunk");
      const end = Math.min(b.length, body + size);
      const bytes = fmt.bits / 8;
      const n = Math.floor((end - body) / bytes);
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = body + i * bytes;
        if (fmt.format === 3 && fmt.bits === 32) s[i] = b.readFloatLE(p);
        else if (fmt.bits === 16) s[i] = b.readInt16LE(p) / 32768;
        else if (fmt.bits === 8) s[i] = (b.readUInt8(p) - 128) / 128;
        else if (fmt.bits === 24) s[i] = b.readIntLE(p, 3) / 8388608;
        else if (fmt.bits === 32) s[i] = b.readInt32LE(p) / 2147483648;
        else throw new Error(`Unsupported WAV: ${fmt.bits}-bit`);
      }
      return { rate: fmt.rate, channels: fmt.channels, samples: s };
    }
    off = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

/** Any WAV → 48 kHz mono s16le. */
export function wavToVoice(b: Buffer): Buffer {
  const w = parseWav(b);
  const frames = Math.floor(w.samples.length / w.channels);
  const mono = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < w.channels; c++) sum += w.samples[f * w.channels + c];
    mono[f] = sum / w.channels;
  }
  const outLen = Math.floor((frames * RATE) / w.rate);
  const out = Buffer.alloc(outLen * 2);
  for (let i = 0; i < outLen; i++) {
    const x = (i * w.rate) / RATE;
    const a = Math.floor(x);
    const t = x - a;
    const v = (mono[a] ?? 0) * (1 - t) + (mono[a + 1] ?? mono[a] ?? 0) * t;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2);
  }
  return out;
}

/** A WAV file → 48 kHz stereo s16le, left and right interleaved (mono is copied to both sides). */
export function wavToStereo(b: Buffer): Buffer {
  const w = parseWav(b);
  const frames = Math.floor(w.samples.length / w.channels);
  const side = (f: number, c: number) => w.samples[f * w.channels + Math.min(c, w.channels - 1)] ?? 0;
  const outLen = Math.floor((frames * RATE) / w.rate);
  const out = Buffer.alloc(outLen * 4);
  for (let i = 0; i < outLen; i++) {
    const x = (i * w.rate) / RATE;
    const a = Math.floor(x);
    const t = x - a;
    for (let c = 0; c < 2; c++) {
      const v = side(a, c) * (1 - t) + side(Math.min(a + 1, frames - 1), c) * t;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 4 + c * 2);
    }
  }
  return out;
}

/** 48 kHz mono s16le → a WAV file. */
export function voiceToWav(pcm: Buffer, rate = RATE, channels = 1): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
