/**
 * The matcher on real guitar audio with ground truth: GuitarSet (Xi et al.,
 * ISMIR 2018, CC BY 4.0) — 180 comping takes by six players, recorded with a
 * microphone, every note annotated per string from a hexaphonic pickup.
 *
 *   npx tsx scripts/guitarset-eval.ts <dir with annotation/ and audio_mono-mic/>
 *   FILES=60 RIVALS=library npx tsx scripts/guitarset-eval.ts <dir>     (a quick subset)
 *   VARIANT=<name> npx tsx scripts/guitarset-eval.ts <dir>              (paired experiment)
 *
 * Three questions, none of which the synthetic harnesses can answer:
 *
 *  1. ONSETS. Does a real attack get detected, and where is it stamped?
 *     Truth = every cluster of annotated note onsets (within 70 ms).
 *  2. NOTES. Of the K notes really sounding at a strum, how many are among
 *     the K strongest entries of the profile the matcher works from?
 *  3. THE MATCHER'S OWN QUESTION. The app knows which fingering it asked
 *     for. Here the fingering asked for is the one actually played (its
 *     true notes), and it competes against every library chord plus every
 *     one-finger-wrong version of itself (each note moved a semitone up or
 *     down). Tick = the true fingering wins with the scorer's confirm
 *     confidence; false cross = something else wins with accuse confidence.
 *
 * The library's own 52 chord NAMES are not scored: GuitarSet is jazz, funk
 * and bossa comping in keys like Eb, voiced all over the neck, and almost
 * none of it is an open-position shape. Question 3 tests the same scoring
 * machinery on whatever was actually fingered.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OnsetDetector, decideChord, profileScore, templateForNotes, type Onset,
} from "../src/lib/listen/detector";
import { NOTE_HIGH_MIDI, NOTE_LOW_MIDI } from "../src/lib/listen/dsp";
import { CHORDS, chordMidiNotes, chordVoicings } from "../src/lib/music/chords";
import { CHORD_ACCUSE_CONFIDENCE, CHORD_CONFIRM_CONFIDENCE } from "../src/lib/listen/scoring";
import { readWav, resample } from "./wav";

const SR = 44100;
const CHUNK = 512;
const CLUSTER_S = 0.07;
const MATCH_S = 0.06;
/** A strum, for the chord questions: at least this many different notes struck together. */
const MIN_STRUM_NOTES = 4;

/** Which rivals the true fingering competes with: "library", "near" (one finger wrong), or both. */
const RIVALS = process.env.RIVALS ?? "both";
const VARIANTS = ["current", ...(process.env.VARIANT ?? "").split(",").filter(Boolean)];
/** See setVariant in chord-match-eval.ts: a named detector experiment, paired on identical audio. */
const setVariant = (v: string) => { (globalThis as { __CHORD_VARIANT?: string }).__CHORD_VARIANT = v === "current" ? undefined : v; };

interface Cluster { time: number; midis: number[] }

function readClusters(jamsPath: string): Cluster[] {
  const jams = JSON.parse(readFileSync(jamsPath, "utf8")) as {
    annotations: { namespace: string; data: { time: number; value: number }[] }[];
  };
  const notes = jams.annotations
    .filter((a) => a.namespace === "note_midi")
    .flatMap((a) => a.data.map((d) => ({ time: d.time, midi: Math.round(d.value) })))
    .sort((a, b) => a.time - b.time);
  const clusters: Cluster[] = [];
  for (const note of notes) {
    const last = clusters[clusters.length - 1];
    if (last && note.time - last.time <= CLUSTER_S) {
      if (!last.midis.includes(note.midi)) last.midis.push(note.midi);
    } else {
      clusters.push({ time: note.time, midis: [note.midi] });
    }
  }
  return clusters;
}

function detect(audio: Float32Array): Onset[] {
  const onsets: Onset[] = [];
  const detector = new OnsetDetector(SR, (o) => onsets.push(o));
  for (let i = 0; i + CHUNK <= audio.length; i += CHUNK) detector.push(i / SR, audio.subarray(i, i + CHUNK));
  const silence = new Float32Array(CHUNK);
  const end = Math.floor(audio.length / CHUNK) * CHUNK;
  for (let i = 0; i < SR; i += CHUNK) detector.push((end + i) / SR, silence);
  return onsets;
}

const LIBRARY: number[][] = CHORDS.flatMap((c) => chordVoicings(c).map((frets) => chordMidiNotes(c, frets)));
const keyOf = (midis: readonly number[]) => [...midis].sort((a, b) => a - b).join(",");

/** The true fingering against the library and its own one-finger-wrong versions. */
function verify(o: Onset, truth: number[]): { top1: boolean; verdict: "tick" | "cross" | "silent" } {
  const seen = new Set([keyOf(truth)]);
  const rivals: number[][] = [];
  const add = (m: number[]) => {
    const k = keyOf(m);
    if (!seen.has(k)) {
      seen.add(k);
      rivals.push(m);
    }
  };
  if (RIVALS !== "near") LIBRARY.forEach(add);
  if (RIVALS !== "library") {
    truth.forEach((note, i) => {
      for (const d of [-1, 1]) {
        const moved = truth.map((m, j) => (j === i ? m + d : m));
        if (new Set(moved).size === truth.length) add(moved);
      }
    });
  }
  const ranking = [
    { id: "__truth__", score: profileScore(o.noteProfile, templateForNotes(truth)) },
    ...rivals.map((m, i) => ({ id: `__rival${i}__`, score: profileScore(o.noteProfile, templateForNotes(m)) })),
  ].sort((a, b) => b.score - a.score);
  const { best, confidence } = decideChord(ranking);
  const top1 = best?.id === "__truth__";
  const verdict = top1
    ? (confidence >= CHORD_CONFIRM_CONFIDENCE ? "tick" : "silent")
    : (confidence >= CHORD_ACCUSE_CONFIDENCE ? "cross" : "silent");
  return { top1, verdict };
}

/** Of the K true notes, how many are among the profile's K strongest. */
function notePrecision(o: Onset, truth: number[]): number {
  const inRange = truth.filter((m) => m >= NOTE_LOW_MIDI && m <= NOTE_HIGH_MIDI);
  if (!inRange.length) return 0;
  const top = [...o.noteProfile]
    .map((v, i) => ({ midi: NOTE_LOW_MIDI + i, v }))
    .sort((a, b) => b.v - a.v)
    .slice(0, inRange.length)
    .map((x) => x.midi);
  return inRange.filter((m) => top.includes(m)).length / inRange.length;
}

function signTest(b: number, c: number): number {
  const n = b + c;
  if (!n) return 1;
  let tail = 0;
  let coef = 1;
  for (let i = 0; i <= Math.min(b, c); i++) {
    if (i > 0) coef = (coef * (n - i + 1)) / i;
    tail += coef;
  }
  return Math.min(1, (2 * tail) / Math.pow(2, n));
}
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "annotation")) || !existsSync(join(dir, "audio_mono-mic"))) {
  console.error("usage: npx tsx scripts/guitarset-eval.ts <dir containing annotation/ and audio_mono-mic/>");
  process.exit(1);
}
const all = readdirSync(join(dir, "annotation")).filter((f) => f.endsWith("_comp.jams")).sort();
const limit = Number(process.env.FILES ?? all.length);
// Spread a subset across players and styles rather than taking the first N.
const files = all.filter((_, i) => Math.floor((i * limit) / all.length) !== Math.floor(((i - 1) * limit) / all.length) || i === 0).slice(0, limit);

const onsetStats = { truth: 0, found: 0, detected: 0, spurious: 0, errors: [] as number[] };
const chord = new Map(VARIANTS.map((v) => [v, { strums: 0, top1: 0, tick: 0, cross: 0, notes: 0 }]));
const paired = new Map(VARIANTS.slice(1).map((v) => [v, { tick: [0, 0], top1: [0, 0] }]));
let missedStrums = 0;
let seconds = 0;

for (const file of files) {
  const title = file.replace(/\.jams$/, "");
  const wavPath = join(dir, "audio_mono-mic", `${title}_mic.wav`);
  if (!existsSync(wavPath)) continue;
  const wav = readWav(wavPath);
  const audio = resample(wav.samples, wav.sampleRate, SR);
  seconds += audio.length / SR;
  const clusters = readClusters(join(dir, "annotation", file));

  const perVariant = new Map<string, Onset[]>();
  for (const v of VARIANTS) {
    setVariant(v);
    perVariant.set(v, detect(audio));
  }
  setVariant("current");

  // 1. Onsets — the detector is the same in every variant.
  const onsets = perVariant.get("current")!;
  onsetStats.truth += clusters.length;
  onsetStats.detected += onsets.length;
  const claimed = new Set<number>();
  for (const c of clusters) {
    let best = -1;
    onsets.forEach((o, i) => {
      if (claimed.has(i) || Math.abs(o.time - c.time) > MATCH_S) return;
      if (best < 0 || Math.abs(o.time - c.time) < Math.abs(onsets[best].time - c.time)) best = i;
    });
    if (best >= 0) {
      claimed.add(best);
      onsetStats.found += 1;
      onsetStats.errors.push((onsets[best].time - c.time) * 1000);
    }
  }
  onsetStats.spurious += onsets.length - claimed.size;

  // 2 and 3. Strums of four or more notes, all in the matcher's range.
  for (const c of clusters) {
    if (c.midis.length < MIN_STRUM_NOTES || c.midis.some((m) => m < NOTE_LOW_MIDI || m > NOTE_HIGH_MIDI)) continue;
    const results = new Map<string, { top1: boolean; tick: boolean }>();
    for (const v of VARIANTS) {
      const o = perVariant.get(v)!.find((x) => Math.abs(x.time - c.time) <= MATCH_S);
      if (!o) continue;
      const r = verify(o, c.midis);
      const t = chord.get(v)!;
      t.strums += 1;
      if (r.top1) t.top1 += 1;
      if (r.verdict === "tick") t.tick += 1;
      if (r.verdict === "cross") t.cross += 1;
      t.notes += notePrecision(o, c.midis);
      results.set(v, { top1: r.top1, tick: r.verdict === "tick" });
    }
    const base = results.get("current");
    if (!base) {
      missedStrums += 1;
      continue;
    }
    for (const v of VARIANTS.slice(1)) {
      const r = results.get(v);
      if (!r) continue;
      const p = paired.get(v)!;
      if (base.tick && !r.tick) p.tick[0] += 1;
      if (!base.tick && r.tick) p.tick[1] += 1;
      if (base.top1 && !r.top1) p.top1[0] += 1;
      if (!base.top1 && r.top1) p.top1[1] += 1;
    }
  }
}

const errs = [...onsetStats.errors].sort((a, b) => a - b);
const q = (p: number) => errs[Math.min(errs.length - 1, Math.floor(p * errs.length))] ?? NaN;
const mean = errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length);
console.log(`\n== GuitarSet, microphone recordings: ${files.length} comping takes, ${(seconds / 60).toFixed(1)} minutes ==`);
console.log("\n1. ONSETS (every annotated attack, single notes included)");
console.log(
  `   annotated ${onsetStats.truth}, detected within ${MATCH_S * 1000} ms: ${onsetStats.found} (${pct(onsetStats.found, onsetStats.truth)})` +
  `; detections with no annotated attack near: ${onsetStats.spurious} of ${onsetStats.detected} (${pct(onsetStats.spurious, onsetStats.detected)})`,
);
console.log(
  `   timestamp error: mean ${mean.toFixed(1)} ms, median ${q(0.5).toFixed(1)} ms, middle 80% from ${q(0.1).toFixed(1)} to ${q(0.9).toFixed(1)} ms` +
  `; within ±45 ms (the "on time" band): ${pct(errs.filter((e) => Math.abs(e) <= 45).length, errs.length)}`,
);
console.log(`\n2 and 3. STRUMS of ${MIN_STRUM_NOTES}+ notes, rivals: ${RIVALS} (${missedStrums} more were not detected at all)`);
for (const v of VARIANTS) {
  const t = chord.get(v)!;
  console.log(
    `   ${v.padEnd(8)} n=${t.strums}  true notes among the K strongest: ${pct(t.notes, t.strums)}` +
    `  | true fingering ranked first: ${pct(t.top1, t.strums)}, tick ${pct(t.tick, t.strums)}, FALSE cross ${pct(t.cross, t.strums)}`,
  );
}
for (const v of VARIANTS.slice(1)) {
  const p = paired.get(v)!;
  console.log(
    `   paired ticks: current only ${p.tick[0]}, ${v} only ${p.tick[1]} (sign test p = ${signTest(p.tick[0], p.tick[1]).toExponential(1)})` +
    `; ranked first: current only ${p.top1[0]}, ${v} only ${p.top1[1]} (p = ${signTest(p.top1[0], p.top1[1]).toExponential(1)})`,
  );
}
