/** WAV reading shared by the harnesses that run recordings through the detector. */
import { readFileSync } from "node:fs";

export function readWav(path: string): { sampleRate: number; samples: Float32Array } {
  const buf = readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${path}: not a RIFF/WAVE file`);
  }
  let pos = 12;
  let format = 1;
  let channels = 1;
  let sampleRate = 44100;
  let bits = 16;
  let data: Buffer | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      // WAVE_FORMAT_EXTENSIBLE carries the real format in its sub-format GUID.
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24);
    } else if (id === "data") {
      data = buf.subarray(body, body + size);
    }
    pos = body + size + (size % 2);
  }
  if (!data) throw new Error(`${path}: no data chunk`);
  const bytes = bits / 8;
  const frames = Math.floor(data.length / (bytes * channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const at = (i * channels + c) * bytes;
      let v: number;
      if (format === 3 && bits === 32) v = data.readFloatLE(at);
      else if (bits === 16) v = data.readInt16LE(at) / 32768;
      else if (bits === 24) v = ((data[at] | (data[at + 1] << 8) | (data[at + 2] << 16)) << 8 >> 8) / 8388608;
      else if (bits === 32) v = data.readInt32LE(at) / 2147483648;
      else if (bits === 8) v = (data[at] - 128) / 128;
      else throw new Error(`${path}: unsupported ${bits}-bit format ${format}`);
      sum += v;
    }
    mono[i] = sum / channels;
  }
  return { sampleRate, samples: mono };
}

export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const out = new Float32Array(Math.floor((samples.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const src = (i * from) / to;
    const k = Math.floor(src);
    const frac = src - k;
    out[i] = samples[k] * (1 - frac) + (samples[Math.min(k + 1, samples.length - 1)] ?? 0) * frac;
  }
  return out;
}
