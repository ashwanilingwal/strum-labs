/**
 * The app's own backing sounds as audio, for mixing into test recordings: the
 * metronome click and the drum kit, synthesised the way lib/audio/engine.ts
 * makes them. A microphone in the room hears these along with the guitar, so
 * a test that leaves them out is testing a quieter room than any user has.
 *
 * (scripts/timing-eval.ts carries older private copies of the same functions.)
 */

const SR = 44100;

export function renderClick(out: Float32Array, startS: number, accent: boolean, gain: number) {
  const start = Math.floor(startS * SR);
  const f = accent ? 1650 : 1100;
  const dur = Math.floor(SR * 0.05);
  for (let h = 1; h <= 5; h += 2) {
    const w = 2 * Math.PI * f * h;
    if (f * h > SR * 0.45) break;
    for (let i = 0; i < dur && start + i < out.length; i++) {
      const t = i / SR;
      const env = t < 0.001 ? t / 0.001 : Math.exp(-(t - 0.001) / 0.006);
      out[start + i] += (gain / h) * env * Math.sin(w * t);
    }
  }
}

function biquad(buf: Float32Array, kind: "bandpass" | "highpass", f0: number, q: number) {
  const w0 = (2 * Math.PI * f0) / SR;
  const alpha = Math.sin(w0) / (2 * q);
  const cosw = Math.cos(w0);
  let b0: number, b1: number, b2: number;
  if (kind === "bandpass") {
    b0 = alpha; b1 = 0; b2 = -alpha;
  } else {
    b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
  }
  const a0 = 1 + alpha, a1 = -2 * cosw, a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x0 = buf[i];
    const y0 = (b0 / a0) * x0 + (b1 / a0) * x1 + (b2 / a0) * x2 - (a1 / a0) * y1 - (a2 / a0) * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    buf[i] = y0;
  }
}

/** One hit of the backing kit. `level` scales the whole kit (1 = the engine's own bus level). */
export function renderDrum(
  out: Float32Array, startS: number, kind: "kick" | "snare" | "hat", rand: () => number, level = 1,
) {
  const start = Math.floor(startS * SR);
  const bus = 0.5 * level;
  if (kind === "kick") {
    const n = Math.floor(SR * 0.2);
    let phase = 0;
    for (let i = 0; i < n && start + i < out.length; i++) {
      const t = i / SR;
      const f = 48 + (140 - 48) * Math.exp(-t / 0.035);
      phase += (2 * Math.PI * f) / SR;
      const env = t < 0.004 ? t / 0.004 : Math.exp(-(t - 0.004) / 0.028);
      out[start + i] += bus * 0.85 * env * Math.sin(phase);
    }
    return;
  }
  const n = Math.floor(SR * 0.15);
  const noise = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = rand() * 2 - 1;
  if (kind === "snare") {
    biquad(noise, "bandpass", 1800, 0.8);
    for (let i = 0; i < n && start + i < out.length; i++) {
      const t = i / SR;
      const env = t < 0.002 ? t / 0.002 : Math.exp(-(t - 0.002) / 0.02);
      const tone = t < 0.08 ? 0.35 * Math.exp(-t / 0.014) * (2 / Math.PI) * Math.asin(Math.sin(2 * Math.PI * 190 * t)) : 0;
      out[start + i] += bus * (0.5 * env * noise[i] + tone);
    }
  } else {
    biquad(noise, "highpass", 6500, 0.7);
    for (let i = 0; i < n && start + i < out.length; i++) {
      const t = i / SR;
      const env = t < 0.001 ? t / 0.001 : Math.exp(-(t - 0.001) / 0.007);
      out[start + i] += bus * 0.18 * env * noise[i];
    }
  }
}

export function makeRand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}
