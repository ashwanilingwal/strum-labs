/**
 * The feedback loop for the chord matcher, on real guitar.
 *
 *   npx tsx scripts/guitarset-tune.ts <GuitarSet dir>            report + sweeps
 *   FORCE=1 npx tsx scripts/guitarset-tune.ts <GuitarSet dir>    re-extract first
 *   VARIANT=lag45 MODE=compare npx tsx scripts/guitarset-tune.ts <dir>   a detector experiment
 *
 * Running the detector over GuitarSet takes minutes; the matching RULE —
 * how a strum's note measurements are compressed, what a chord's template
 * looks like, how a mismatch is punished — takes microseconds. So this
 * extracts once (every detected strum of 4+ notes: its true notes and the
 * raw note amplitudes the detector measured, cached beside the dataset) and
 * then scores any setting of the rule against all of them in well under a
 * second.
 *
 * Players 00–03 are for TUNING. Players 04–05 are HELD OUT: a setting is
 * chosen on the first group and only then looked at on the second. A gain
 * that does not carry over to guitarists the search never saw is not a gain.
 *
 * The question asked of every strum is the app's: the true fingering against
 * every library chord and every one-finger-wrong version of itself.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OnsetDetector, decideChord, type Onset } from "../src/lib/listen/detector";
import { NOTE_BINS, NOTE_HIGH_MIDI, NOTE_LOW_MIDI } from "../src/lib/listen/dsp";
import { CHORDS, chordMidiNotes, chordVoicings } from "../src/lib/music/chords";
import { CHORD_ACCUSE_CONFIDENCE, CHORD_CONFIRM_CONFIDENCE } from "../src/lib/listen/scoring";
import { readWav, resample } from "./wav";

const SR = 44100;
const CHUNK = 512;
const CLUSTER_S = 0.07;
const MATCH_S = 0.06;
const MIN_STRUM_NOTES = 4;
const HELD_OUT_PLAYERS = new Set(["04", "05"]);

interface Strum {
  file: string; player: string; style: string; tempo: number;
  truth: number[]; post: number[]; pre: number[] | null;
  /** Seconds until the next detected onset — how much window the strum got. */
  gapS: number;
}

// ---------------------------------------------------------------- extraction

function extract(dir: string): Strum[] {
  const files = readdirSync(join(dir, "annotation")).filter((f) => f.endsWith("_comp.jams")).sort();
  const strums: Strum[] = [];
  for (const file of files) {
    const title = file.replace(/\.jams$/, "");
    const wavPath = join(dir, "audio_mono-mic", `${title}_mic.wav`);
    if (!existsSync(wavPath)) continue;
    const [player, rest] = [title.slice(0, 2), title.slice(3)];
    const style = /^[A-Za-z]+/.exec(rest)?.[0] ?? "?";
    const tempo = Number(/-(\d+)-/.exec(rest)?.[1] ?? 0);

    const jams = JSON.parse(readFileSync(join(dir, "annotation", file), "utf8")) as {
      annotations: { namespace: string; data: { time: number; value: number }[] }[];
    };
    const notes = jams.annotations
      .filter((a) => a.namespace === "note_midi")
      .flatMap((a) => a.data.map((d) => ({ time: d.time, midi: Math.round(d.value) })))
      .sort((a, b) => a.time - b.time);
    const clusters: { time: number; midis: number[] }[] = [];
    for (const note of notes) {
      const last = clusters[clusters.length - 1];
      if (last && note.time - last.time <= CLUSTER_S) {
        if (!last.midis.includes(note.midi)) last.midis.push(note.midi);
      } else {
        clusters.push({ time: note.time, midis: [note.midi] });
      }
    }

    const wav = readWav(wavPath);
    const audio = resample(wav.samples, wav.sampleRate, SR);
    const onsets: Onset[] = [];
    const detector = new OnsetDetector(SR, (o) => onsets.push(o));
    for (let i = 0; i + CHUNK <= audio.length; i += CHUNK) detector.push(i / SR, audio.subarray(i, i + CHUNK));
    const silence = new Float32Array(CHUNK);
    const end = Math.floor(audio.length / CHUNK) * CHUNK;
    for (let i = 0; i < SR; i += CHUNK) detector.push((end + i) / SR, silence);

    for (const c of clusters) {
      if (c.midis.length < MIN_STRUM_NOTES || c.midis.some((m) => m < NOTE_LOW_MIDI || m > NOTE_HIGH_MIDI)) continue;
      const idx = onsets.findIndex((o) => Math.abs(o.time - c.time) <= MATCH_S);
      if (idx < 0) continue;
      const o = onsets[idx];
      const round = (v: Float32Array) => Array.from(v, (x) => Number(x.toPrecision(5)));
      strums.push({
        file: title, player, style, tempo,
        truth: [...c.midis].sort((a, b) => a - b),
        post: round(o.notePost), pre: o.notePre ? round(o.notePre) : null,
        gapS: idx + 1 < onsets.length ? onsets[idx + 1].time - o.time : 9,
      });
    }
    if (strums.length % 500 < 30) process.stderr.write(`extracting… ${strums.length} strums so far\n`);
  }
  process.stderr.write("\n");
  return strums;
}

// ------------------------------------------------------------- the rule

/** Semitone positions of harmonics 1–8 (detector.ts NOTE_HARMONICS). */
const STEPS = [0, 12, 19, 24, 28, 31, 34, 36];

export interface Rule {
  /** Compression exponent on note amplitudes (detector: sqrt = 0.5). */
  power: number;
  /** Share of the pre-attack ring subtracted (RING_SUBTRACT). */
  ring: number;
  /** Punishment for template mass the signal lacks (UNSUPPORTED_PENALTY). */
  penalty: number;
  /** Extra weight on the lowest note of the fingering. */
  bassWeight: number;
  /** Harmonic h has weight h^-decay. */
  decay: number;
  /** Factor on the FUNDAMENTAL of notes below E3 — a mic that loses the low end. */
  lowFundamental: number;
  /** Explicit harmonic weights; overrides `decay` when given. */
  weights?: number[];
  /**
   * Subtract ring only from notes that did NOT get louder at the attack: a
   * note at least `full` times its pre-attack level counts as struck again
   * and is kept whole; one no louder than `from` times is ring.
   */
  restruck?: { from: number; full: number };
  /** log(1 + gamma·x) on the max-normalised amplitudes instead of a power (Müller's CLP). */
  logGamma?: number;
  /** Divide each note by the mean of its neighbours within `half` semitones, to the power `beta`. */
  whiten?: { half: number; beta: number };
  /**
   * Learned note shapes, one per register (see REGISTER): what one struck
   * note looks like to this pipeline at semitone offsets PATTERN_LOW..36,
   * fitted to real strums instead of assumed. Replaces the harmonic series.
   */
  patterns?: number[][];
}

/** Offsets a learned note shape covers: two semitones below the note (window spill) to three octaves above. */
const PATTERN_LOW = -2;
const PATTERN_HIGH = 36;
const PATTERN_SIZE = PATTERN_HIGH - PATTERN_LOW + 1;
/** Low strings, middle, top: a wound low E and a plain high E do not have the same overtones. */
const REGISTER = (midi: number) => (midi < 52 ? 0 : midi < 64 ? 1 : 2);

/** What the app ships today. The consistency check below holds this to guitarset-eval's numbers. */
export const SHIPPED: Rule = {
  power: 0.5, ring: 0, penalty: 1.05, bassWeight: 1.6, decay: 1, lowFundamental: 1,
  logGamma: 50, whiten: { half: 12, beta: 1 },
};
const SHIPPED_WEIGHTS = [1, 0.5, 0.33, 0.25, 0.2, 0.16, 0.14, 0.12];

function template(midis: readonly number[], rule: Rule): Float32Array {
  const t = new Float32Array(NOTE_BINS);
  midis.forEach((midi, i) => {
    const voice = i === 0 ? rule.bassWeight : 1;
    if (rule.patterns) {
      const shape = rule.patterns[REGISTER(midi)];
      for (let o = PATTERN_LOW; o <= PATTERN_HIGH; o++) {
        const m = midi + o;
        if (m >= NOTE_LOW_MIDI && m <= NOTE_HIGH_MIDI) t[m - NOTE_LOW_MIDI] += voice * shape[o - PATTERN_LOW];
      }
      return;
    }
    for (let h = 0; h < STEPS.length; h++) {
      const m = midi + STEPS[h];
      if (m < NOTE_LOW_MIDI || m > NOTE_HIGH_MIDI) continue;
      let w = rule.weights ? rule.weights[h] : rule.decay === 1 ? SHIPPED_WEIGHTS[h] : Math.pow(h + 1, -rule.decay);
      if (h === 0 && midi < 52) w *= rule.lowFundamental;
      t[m - NOTE_LOW_MIDI] += voice * w;
    }
  });
  let norm = 0;
  for (const v of t) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < NOTE_BINS; i++) t[i] /= norm;
  return t;
}

function profile(s: Strum, rule: Rule): Float32Array {
  const e = new Float32Array(NOTE_BINS);
  for (let i = 0; i < NOTE_BINS; i++) {
    let sub = s.pre ? rule.ring * s.pre[i] : 0;
    if (sub > 0 && rule.restruck) {
      const rise = s.post[i] / Math.max(s.pre![i], 1e-12);
      const struck = Math.max(0, Math.min(1, (rise - rule.restruck.from) / (rule.restruck.full - rule.restruck.from)));
      sub *= 1 - struck;
    }
    e[i] = Math.max(0, s.post[i] - sub);
  }
  if (rule.whiten) {
    const { half, beta } = rule.whiten;
    const flat = new Float32Array(NOTE_BINS);
    let total = 0;
    for (const v of e) total += v;
    const floor = (0.05 * total) / NOTE_BINS;
    for (let i = 0; i < NOTE_BINS; i++) {
      let sum = 0;
      let count = 0;
      for (let j = Math.max(0, i - half); j <= Math.min(NOTE_BINS - 1, i + half); j++) {
        sum += e[j];
        count += 1;
      }
      flat[i] = e[i] / Math.pow(sum / count + floor, beta);
    }
    e.set(flat);
  }
  const p = new Float32Array(NOTE_BINS);
  let peak = 0;
  for (const v of e) peak = Math.max(peak, v);
  let norm = 0;
  for (let i = 0; i < NOTE_BINS; i++) {
    p[i] = rule.logGamma ? Math.log1p((rule.logGamma * e[i]) / (peak || 1)) : Math.pow(e[i], rule.power);
    norm += p[i] * p[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < NOTE_BINS; i++) p[i] /= norm;
  return p;
}

/**
 * Fit the note shapes: non-negative least squares for "the compressed
 * profile of a strum is the sum of its true notes' shapes". 3 registers ×
 * 39 offsets = 117 numbers against tens of thousands of equations — the
 * same move as Klapuri (2006), who found his harmonic weights "by
 * optimization using generated training material" rather than assuming them.
 */
function learnPatterns(train: Strum[], rule: Rule): number[][] {
  const dim = 3 * PATTERN_SIZE;
  const ata = new Float64Array(dim * dim);
  const aty = new Float64Array(dim);
  const feat = new Float64Array(dim);
  for (const s of train) {
    const y = profile(s, { ...rule, patterns: undefined });
    for (let k = 0; k < NOTE_BINS; k++) {
      feat.fill(0);
      const used: number[] = [];
      for (const midi of s.truth) {
        const o = NOTE_LOW_MIDI + k - midi;
        if (o < PATTERN_LOW || o > PATTERN_HIGH) continue;
        const idx = REGISTER(midi) * PATTERN_SIZE + (o - PATTERN_LOW);
        if (feat[idx] === 0) used.push(idx);
        feat[idx] += 1;
      }
      for (const i of used) {
        aty[i] += feat[i] * y[k];
        for (const j of used) ata[i * dim + j] += feat[i] * feat[j];
      }
    }
  }
  const x = new Float64Array(dim).fill(0.05);
  for (let i = 0; i < dim; i++) ata[i * dim + i] += 1e-3;
  for (let sweepNo = 0; sweepNo < 400; sweepNo++) {
    for (let i = 0; i < dim; i++) {
      let r = aty[i];
      for (let j = 0; j < dim; j++) if (j !== i) r -= ata[i * dim + j] * x[j];
      x[i] = Math.max(0, r / ata[i * dim + i]);
    }
  }
  return [0, 1, 2].map((reg) => Array.from(x.subarray(reg * PATTERN_SIZE, (reg + 1) * PATTERN_SIZE)));
}

function score(observed: Float32Array, t: Float32Array, penalty: number): number {
  let dot = 0;
  let unsupported = 0;
  for (let i = 0; i < NOTE_BINS; i++) {
    dot += observed[i] * t[i];
    if (t[i] > observed[i]) unsupported += t[i] - observed[i];
  }
  return dot - penalty * unsupported;
}

const LIBRARY: number[][] = CHORDS.flatMap((c) => chordVoicings(c).map((frets) => chordMidiNotes(c, frets)));
const keyOf = (midis: readonly number[]) => midis.join(",");

interface Outcome { top1: boolean; confidence: number; winner: "truth" | "library" | "near" }
type Ranking = { id: string; score: number }[];

/** Rivals carry their own notes in the id ("library:40,47,…") so rankings of the same fingering can be pooled. */
const winnerOf = (id: string | undefined) => (id ?? "truth").split(":")[0] as Outcome["winner"];

function rank(s: Strum, rule: Rule, libraryTemplates: { key: string; t: Float32Array }[]): Ranking {
  const p = profile(s, rule);
  const truthKey = keyOf(s.truth);
  const ranking = [{ id: "truth", score: score(p, template(s.truth, rule), rule.penalty) }];
  const seen = new Set([truthKey]);
  for (const lib of libraryTemplates) {
    if (seen.has(lib.key)) continue;
    seen.add(lib.key);
    ranking.push({ id: `library:${lib.key}`, score: score(p, lib.t, rule.penalty) });
  }
  s.truth.forEach((_, i) => {
    for (const d of [-1, 1]) {
      const moved = s.truth.map((m, j) => (j === i ? m + d : m));
      if (new Set(moved).size !== moved.length) continue;
      const sorted = [...moved].sort((a, b) => a - b);
      const k = keyOf(sorted);
      if (seen.has(k)) continue;
      seen.add(k);
      ranking.push({ id: `near:${k}`, score: score(p, template(sorted, rule), rule.penalty) });
    }
  });
  return ranking.sort((a, b) => b.score - a.score);
}

function decide(ranking: Ranking): Outcome {
  const { best, confidence } = decideChord(ranking);
  return { top1: best?.id === "truth", confidence, winner: winnerOf(best?.id) };
}

function judge(s: Strum, rule: Rule, libraryTemplates: { key: string; t: Float32Array }[]): Outcome {
  return decide(rank(s, rule, libraryTemplates));
}

/** Rankings of the same fingering, averaged with the given weights (first = newest). */
function pool(rankings: Ranking[], weights: number[]): Ranking {
  const total = weights.slice(0, rankings.length).reduce((a, b) => a + b, 0);
  const sums = new Map<string, number>();
  rankings.forEach((r, i) => {
    for (const { id, score: sc } of r) sums.set(id, (sums.get(id) ?? 0) + (weights[i] / total) * sc);
  });
  return [...sums].map(([id, sc]) => ({ id, score: sc })).sort((a, b) => b.score - a.score);
}

interface Result { n: number; top1: number; tick: number; cross: number; lostToNear: number; lostToLibrary: number }

function evaluate(strums: Strum[], rule: Rule): Result {
  const lib = LIBRARY.map((m) => ({ key: keyOf(m), t: template(m, rule) }));
  const r: Result = { n: strums.length, top1: 0, tick: 0, cross: 0, lostToNear: 0, lostToLibrary: 0 };
  for (const s of strums) {
    const o = judge(s, rule, lib);
    if (o.top1) {
      r.top1 += 1;
      if (o.confidence >= CHORD_CONFIRM_CONFIDENCE) r.tick += 1;
    } else {
      if (o.confidence >= CHORD_ACCUSE_CONFIDENCE) r.cross += 1;
      if (o.winner === "near") r.lostToNear += 1;
      else r.lostToLibrary += 1;
    }
  }
  return r;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");
const line = (r: Result) =>
  `first ${pct(r.top1, r.n).padStart(6)}  tick ${pct(r.tick, r.n).padStart(6)}  false cross ${pct(r.cross, r.n).padStart(5)}  (n=${r.n})`;

// ------------------------------------------------------------------ main

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "annotation"))) {
  console.error("usage: npx tsx scripts/guitarset-tune.ts <dir containing annotation/ and audio_mono-mic/>");
  process.exit(1);
}
// VARIANT=<name> extracts with a detector experiment switched on (see the
// hooks in detector.ts) into its own cache, so its strums can be compared
// with the shipped detector's under the same rule.
const variant = process.env.VARIANT ?? "";
(globalThis as { __CHORD_VARIANT?: string }).__CHORD_VARIANT = variant || undefined;
const cachePath = join(dir, "cache", `strums-v4${variant ? `-${variant}` : ""}.json`);
let strums: Strum[];
if (existsSync(cachePath) && !process.env.FORCE) {
  strums = JSON.parse(readFileSync(cachePath, "utf8"));
} else {
  strums = extract(dir);
  mkdirSync(join(dir, "cache"), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(strums));
}
// SUBSET=change keeps only strums whose notes differ from the previous strum
// in the same take by two or more (a chord change, where the old chord is
// still ringing); SUBSET=same keeps the rest.
if (process.env.SUBSET) {
  const changed = strums.map((s, i) => {
    const prev = strums[i - 1];
    if (!prev || prev.file !== s.file) return true;
    const before = new Set(prev.truth);
    return s.truth.filter((m) => !before.has(m)).length >= 2;
  });
  strums = strums.filter((_, i) => changed[i] === (process.env.SUBSET === "change"));
}
const tune = strums.filter((s) => !HELD_OUT_PLAYERS.has(s.player));
const held = strums.filter((s) => HELD_OUT_PLAYERS.has(s.player));

console.log(`\n== ${strums.length} strums of ${MIN_STRUM_NOTES}+ notes: ${tune.length} to tune on (players 00–03), ${held.length} held out (04–05) ==`);
console.log(`\nSHIPPED RULE\n  all       ${line(evaluate(strums, SHIPPED))}\n  tune      ${line(evaluate(tune, SHIPPED))}\n  held out  ${line(evaluate(held, SHIPPED))}`);

const mode = process.env.MODE ?? "diagnose";

if (mode === "diagnose") {
  const base = evaluate(tune, SHIPPED);
  console.log(`\nWHERE THE TRUE FINGERING LOSES (tuning players)`);
  console.log(`  lost to a one-finger-wrong version: ${pct(base.lostToNear, base.n)}; lost to a library chord: ${pct(base.lostToLibrary, base.n)}`);
  const by = (label: string, key: (s: Strum) => string) => {
    const groups = new Map<string, Strum[]>();
    for (const s of tune) groups.set(key(s), [...(groups.get(key(s)) ?? []), s]);
    console.log(`  by ${label}:`);
    for (const [k, g] of [...groups].sort()) console.log(`    ${k.padEnd(14)} ${line(evaluate(g, SHIPPED))}`);
  };
  by("style", (s) => s.style.replace(/\d+$/, ""));
  by("time until the next attack", (s) => (s.gapS < 0.15 ? "a <150 ms" : s.gapS < 0.25 ? "b 150–250 ms" : s.gapS < 0.5 ? "c 250–500 ms" : "d >500 ms"));
  by("notes struck", (s) => `${Math.min(6, s.truth.length)} notes`);
  by("lowest note", (s) => (s.truth[0] < 46 ? "a below A#2" : s.truth[0] < 52 ? "b A#2–D#3" : "c E3 and up"));
  by("ring before it", (s) => (s.pre ? "yes" : "no (silence)"));

  console.log(`\nONE SETTING AT A TIME (tuning players; shipped value marked *)`);
  const sweep = (name: keyof Rule, values: number[]) => {
    console.log(`  ${name}`);
    for (const v of values) {
      const r = evaluate(tune, { ...SHIPPED, [name]: v });
      console.log(`    ${String(v).padEnd(5)}${v === SHIPPED[name] ? "*" : " "} ${line(r)}`);
    }
  };
  sweep("power", [0.3, 0.4, 0.5, 0.6, 0.75, 1]);
  sweep("ring", [0, 0.3, 0.5, 0.8, 1, 1.3]);
  sweep("penalty", [0, 0.2, 0.4, 0.65, 0.9, 1.2]);
  sweep("bassWeight", [0.6, 1, 1.3, 1.6, 2, 2.5]);
  sweep("decay", [0.5, 0.75, 1, 1.5, 2, 3]);
  sweep("lowFundamental", [0.2, 0.4, 0.6, 0.8, 1, 1.3]);
}

if (mode === "compare") {
  // RULES='{"name":{...partial rule}, ...}' — each merged over SHIPPED.
  const rules = JSON.parse(process.env.RULES ?? "{}") as Record<string, Partial<Rule>>;
  console.log(`\n${"rule".padEnd(26)} ${"TUNE".padEnd(62)} HELD OUT`);
  for (const [name, patch] of Object.entries({ shipped: {}, ...rules })) {
    const rule = { ...SHIPPED, ...patch };
    console.log(`${name.padEnd(26)} ${line(evaluate(tune, rule)).padEnd(62)} ${line(evaluate(held, rule))}`);
  }
}

if (mode === "learn") {
  // Fit on the tuning players only; the held-out players judge the result.
  const bases = JSON.parse(process.env.RULES ?? '{"sqrt":{}}') as Record<string, Partial<Rule>>;
  console.log(`\n${"rule".padEnd(34)} ${"TUNE".padEnd(62)} HELD OUT`);
  for (const [name, patch] of Object.entries(bases)) {
    const base = { ...SHIPPED, ...patch };
    console.log(`${`${name} / assumed overtones`.padEnd(34)} ${line(evaluate(tune, base)).padEnd(62)} ${line(evaluate(held, base))}`);
    const patterns = learnPatterns(tune, base);
    for (const bassWeight of [1, 1.3, 1.6]) {
      const rule = { ...base, patterns, bassWeight };
      console.log(`${`${name} / LEARNED, bass ${bassWeight}`.padEnd(34)} ${line(evaluate(tune, rule)).padEnd(62)} ${line(evaluate(held, rule))}`);
    }
    if (process.env.SHOW) {
      const peak = Math.max(...patterns.flat());
      patterns.forEach((shape, reg) => {
        console.log(`  register ${reg}: ` + shape.map((v, i) => (v / peak >= 0.03 ? `${i + PATTERN_LOW}:${(v / peak).toFixed(2)}` : "")).filter(Boolean).join(" "));
      });
    }
    writeFileSync(join(dir, "cache", `patterns-${name.replace(/\W+/g, "_")}.json`), JSON.stringify(patterns));
  }
}

if (mode === "pool") {
  // One strum at a time against several strums of the same fingering pooled.
  // A "run" is consecutive detected strums in a take with identical true
  // notes — the nearest thing here to a bar that asks for one chord.
  const BAR_STRUMS = 8;
  const lib = LIBRARY.map((m) => ({ key: keyOf(m), t: template(m, SHIPPED) }));
  const tally = () => ({ n: 0, top1: 0, tick: 0, cross: 0 });
  const add = (t: ReturnType<typeof tally>, o: Outcome) => {
    t.n += 1;
    if (o.top1) {
      t.top1 += 1;
      if (o.confidence >= CHORD_CONFIRM_CONFIDENCE) t.tick += 1;
    } else if (o.confidence >= CHORD_ACCUSE_CONFIDENCE) t.cross += 1;
  };
  const show = (t: ReturnType<typeof tally>) =>
    `first ${pct(t.top1, t.n).padStart(6)}  tick ${pct(t.tick, t.n).padStart(6)}  false cross ${pct(t.cross, t.n).padStart(5)}  (n=${t.n})`;

  console.log(`\nPOOLING STRUMS OF THE SAME FINGERING (shipped rule; a bar is up to ${BAR_STRUMS} such strums)`);
  for (const [name, group] of [["all", strums], ["tune", tune], ["held out", held]] as const) {
    const single = tally();
    const last3 = tally();
    const barSoFar = tally();
    const perBar = tally();
    const perBarSingle = tally();
    const perBarBoth = tally();
    const repeats = { single: tally(), last3: tally(), barSoFar: tally() };
    let run: Ranking[] = [];
    let runKey = "";
    const closeBar = () => {
      if (run.length >= 2) {
        const pooled = decide(pool(run, run.map(() => 1)));
        add(perBar, pooled);
        // The same bars judged by a majority of their per-strum verdicts — what the lane does today
        // (each strum already pooled with the two before it, as the scorer does).
        const votes = run.map((_, i) => decide(pool(run.slice(Math.max(0, i - 2), i + 1).reverse(), [0.5, 0.3, 0.2])));
        const right = votes.filter((o) => o.top1 && o.confidence >= CHORD_CONFIRM_CONFIDENCE).length;
        const wrong = votes.filter((o) => !o.top1 && o.confidence >= CHORD_ACCUSE_CONFIDENCE).length;
        perBarSingle.n += 1;
        if (wrong > right) perBarSingle.cross += 1;
        else if (right > 0) perBarSingle.tick += 1;
        // Both: the pooled scores decide WHICH chord; a tick needs either the pool's own confidence or
        // one strum that was sure; a cross needs the pool's confidence.
        perBarBoth.n += 1;
        if (pooled.top1) {
          if (pooled.confidence >= CHORD_CONFIRM_CONFIDENCE || right > 0) perBarBoth.tick += 1;
        } else if (pooled.confidence >= CHORD_ACCUSE_CONFIDENCE) perBarBoth.cross += 1;
      }
      run = [];
    };
    for (const s of group) {
      const key = `${s.file}|${keyOf(s.truth)}`;
      if (key !== runKey || run.length >= BAR_STRUMS) closeBar();
      runKey = key;
      const r = rank(s, SHIPPED, lib);
      run.push(r);
      const newestFirst = [...run].reverse();
      const outcomes = {
        single: decide(r),
        last3: decide(pool(newestFirst.slice(0, 3), [0.5, 0.3, 0.2])),
        barSoFar: decide(pool(newestFirst, newestFirst.map(() => 1))),
      };
      add(single, outcomes.single);
      add(last3, outcomes.last3);
      add(barSoFar, outcomes.barSoFar);
      if (run.length >= 2) {
        add(repeats.single, outcomes.single);
        add(repeats.last3, outcomes.last3);
        add(repeats.barSoFar, outcomes.barSoFar);
      }
    }
    closeBar();
    console.log(`  ${name}`);
    console.log(`    every strum      one strum alone        ${show(single)}`);
    console.log(`                     last 3 (shipped)       ${show(last3)}`);
    console.log(`                     whole bar so far       ${show(barSoFar)}`);
    console.log(`    repeats only     one strum alone        ${show(repeats.single)}`);
    console.log(`    (2nd strum on)   last 3 (shipped)       ${show(repeats.last3)}`);
    console.log(`                     whole bar so far       ${show(repeats.barSoFar)}`);
    console.log(`    one verdict      vote of strum verdicts tick ${pct(perBarSingle.tick, perBarSingle.n).padStart(6)}  false cross ${pct(perBarSingle.cross, perBarSingle.n).padStart(5)}  (n=${perBarSingle.n} bars)`);
    console.log(`    per bar          scores pooled          ${show(perBar)}`);
    console.log(`                     pooled + a sure strum  tick ${pct(perBarBoth.tick, perBarBoth.n).padStart(6)}  false cross ${pct(perBarBoth.cross, perBarBoth.n).padStart(5)}  (n=${perBarBoth.n} bars)`);
  }
}
