/**
 * Synthetic check of the chord matcher.
 *
 * Renders a strummed chord for every shape in the library — staggered
 * harmonic-series plucks with pick-transient noise, decay, slight detune and
 * a room-noise floor — runs the real OnsetDetector over the audio, and
 * reports how often the first detected onset names the right chord, plus the
 * confidence distributions the scorer's gate has to separate.
 *
 * Run with: npx tsx scripts/chord-match-eval.ts
 *
 * This is the harness behind every measured number in detector.ts. Re-run it
 * before and after touching the matcher; a change that cannot show itself
 * here is a guess.
 */

import { OnsetDetector, type Onset } from "../src/lib/listen/detector";
import { CHORDS, chordById, chordIsSubset, chordMidiNotes } from "../src/lib/music/chords";
import { CHORD_ACCUSE_CONFIDENCE, CHORD_CONFIRM_CONFIDENCE, ChordPool } from "../src/lib/listen/scoring";
import { midiToFreq } from "../src/lib/music/theory";

const SR = 44100;
const LEAD_SILENCE_S = 0.25;
const CHUNK = 512;

/** Deterministic PRNG so runs are comparable. */
function makeRand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

interface SynthOptions {
  /** Max per-note detune, cents (uniform ±). */
  detuneCents: number;
  /** Seconds between successive strings of the strum. */
  stagger: number;
  seed: number;
  // ---- realism, all off by default so the three original runs are unchanged ----
  /** Whole-guitar tuning offset, cents: a guitar in tune with itself but not with A440. */
  globalCents?: number;
  /** Per-string level spread, ±dB. A real strum never hits six strings equally. */
  gainSpreadDb?: number;
  /** Second-order highpass on the whole signal: a phone or laptop mic has no low end. */
  micHighpassHz?: number;
  /** Seconds rendered after the strum starts. */
  tailS?: number;
  /** Strum the chord this many times, `repeatGapS` apart (default once). */
  repeats?: number;
  repeatGapS?: number;
}

/** RBJ highpass biquad, in place. */
function highpass(x: Float32Array, hz: number) {
  const w0 = (2 * Math.PI * hz) / SR;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0;
  const a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    x[i] = y;
  }
}

/** A strummed chord: staggered plucks, each a decaying harmonic series. */
function synthChord(midis: number[], opts: SynthOptions): Float32Array {
  const rand = makeRand(opts.seed);
  // A second stream for the realism options, so switching one on never shifts
  // the draws the original scenarios were measured with.
  const rand2 = makeRand(opts.seed * 7919 + 13);
  const repeats = opts.repeats ?? 1;
  const gap = opts.repeatGapS ?? 0.5;
  const tail = opts.tailS ?? 1.1;
  const seconds = LEAD_SILENCE_S + (repeats - 1) * gap + tail;
  const n = Math.ceil(SR * seconds);
  const out = new Float32Array(n);

  // The guitar does not retune between strums: one detune and one level per string.
  const strings = midis.map(() => ({
    detune: (rand() * 2 - 1) * opts.detuneCents,
    gain: opts.gainSpreadDb ? Math.pow(10, ((rand2() * 2 - 1) * opts.gainSpreadDb) / 20) : 1,
  }));

  for (let r = 0; r < repeats; r++) {
    midis.forEach((midi, v) => {
      const start = Math.floor((LEAD_SILENCE_S + r * gap + v * opts.stagger) * SR);
      // A re-struck string stops ringing: each strum's notes end where the next begins.
      const end = r < repeats - 1 ? Math.min(n, Math.floor((LEAD_SILENCE_S + (r + 1) * gap + v * opts.stagger) * SR)) : n;
      const f0 = midiToFreq(midi) * Math.pow(2, (strings[v].detune + (opts.globalCents ?? 0)) / 1200);

      // Pick transient: a short broadband scrape before the note speaks.
      const scrape = Math.floor(SR * 0.012);
      for (let i = 0; i < scrape && start + i < n; i++) {
        out[start + i] += (rand() * 2 - 1) * 0.1 * Math.exp(-i / (SR * 0.003));
      }

      for (let h = 1; h <= 8; h++) {
        const fh = f0 * h;
        if (fh > SR * 0.45) break;
        const amp = (0.5 * strings[v].gain) / Math.pow(h, 1.1);
        const tau = 0.9 / Math.sqrt(h);
        const phase = rand() * Math.PI * 2;
        const w = 2 * Math.PI * fh;
        for (let i = start; i < end; i++) {
          const t = (i - start) / SR;
          out[i] += amp * Math.exp(-t / tau) * Math.sin(w * t + phase);
        }
      }
    });
  }

  if (opts.micHighpassHz) highpass(out, opts.micHighpassHz);

  // Room floor at roughly -65 dBFS, plus peak normalisation to -6 dBFS.
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 0.5 / peak : 1;
  for (let i = 0; i < n; i++) out[i] = out[i] * g + (rand() * 2 - 1) * 0.0005;
  return out;
}

function allOnsets(audio: Float32Array): Onset[] {
  const onsets: Onset[] = [];
  const detector = new OnsetDetector(SR, (o) => onsets.push(o));
  for (let i = 0; i + CHUNK <= audio.length; i += CHUNK) {
    detector.push(i / SR, audio.subarray(i, i + CHUNK));
  }
  return onsets;
}

function firstOnset(audio: Float32Array): Onset | null {
  return allOnsets(audio)[0] ?? null;
}

function pct(n: number, d: number): string {
  return d ? `${((n / d) * 100).toFixed(0)}%` : "—";
}

function run(label: string, opts: Omit<SynthOptions, "seed">) {
  let right = 0;
  let none = 0;
  const wrong: string[] = [];
  const confRight: number[] = [];
  const confWrong: number[] = [];
  const scoreRight: number[] = [];
  const scoreWrong: number[] = [];
  const marginRight: number[] = [];
  const marginWrong: number[] = [];

  CHORDS.forEach((chord, i) => {
    const audio = synthChord(chordMidiNotes(chord), { ...opts, seed: 1000 + i });
    const o = firstOnset(audio);
    if (!o) {
      none += 1;
      wrong.push(`${chord.id}: NO ONSET`);
      return;
    }
    if (o.chordGuess === chord.id) {
      right += 1;
      confRight.push(o.chordConfidence);
      scoreRight.push(o.matchScore);
      marginRight.push(o.matchMargin);
    } else {
      confWrong.push(o.chordConfidence);
      scoreWrong.push(o.matchScore);
      marginWrong.push(o.matchMargin);
      wrong.push(`${chord.id}→${o.chordGuess ?? "?"} (conf ${o.chordConfidence.toFixed(2)})`);
    }
  });

  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  console.log(`\n== ${label} ==`);
  const q = (xs: number[], p: number) => {
    if (!xs.length) return NaN;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  };
  console.log(
    `raw score right: p10 ${q(scoreRight, 0.1).toFixed(3)} p50 ${q(scoreRight, 0.5).toFixed(3)}; ` +
    `wrong: p50 ${q(scoreWrong, 0.5).toFixed(3)} p90 ${q(scoreWrong, 0.9).toFixed(3)}`,
  );
  console.log(
    `margin right: p10 ${q(marginRight, 0.1).toFixed(3)} p50 ${q(marginRight, 0.5).toFixed(3)}; ` +
    `wrong: p50 ${q(marginWrong, 0.5).toFixed(3)} p90 ${q(marginWrong, 0.9).toFixed(3)}`,
  );
  console.log(`right ${right}/${CHORDS.length} (${pct(right, CHORDS.length)}), no onset: ${none}`);
  console.log(`confidence: correct mean ${mean(confRight).toFixed(2)}, wrong mean ${mean(confWrong).toFixed(2)}`);
  const gated = (t: number) =>
    `gate ${t}: keeps ${pct(confRight.filter((c) => c >= t).length, confRight.length)} of right, ` +
    `${pct(confWrong.filter((c) => c >= t).length, confWrong.length)} of wrong`;
  console.log(gated(0.45));
  console.log(gated(0.55));
  if (wrong.length) console.log(`misses: ${wrong.join(", ")}`);
}

run("in tune, tidy strum", { detuneCents: 3, stagger: 0.011 });
run("slightly out (±10 cents), tidy strum", { detuneCents: 10, stagger: 0.011 });
run("in tune, lazy strum (25 ms/string)", { detuneCents: 3, stagger: 0.025 });

/**
 * The hard set. The three runs above render every string at the same level,
 * in tune with A440, through a flat microphone — and score 100%, which means
 * they can no longer show whether a change helps. These add what the first
 * real recordings showed (scripts/wav-eval.ts): uneven strings, a mic with no
 * low end, a guitar that is in tune with itself but flat overall.
 *
 * One line each: how often the guess is right, how many right guesses clear
 * the scorer's gate (0.55), and — the number that must stay at zero — how
 * many WRONG guesses clear it, since that is the app telling a player who
 * played the right chord that they played the wrong one.
 */
type Verdict = "tick" | "cross" | "silent";

/** What the scorer would show for this onset when `wanted` was the chord asked for. */
function verdictFor(o: Onset, wanted: (typeof CHORDS)[number]): Verdict {
  const heard = o.chordGuess ? chordById(o.chordGuess) : undefined;
  const agrees = o.chordGuess === wanted.id || (!!heard && chordIsSubset(heard, wanted));
  if (agrees) return o.chordConfidence >= CHORD_CONFIRM_CONFIDENCE ? "tick" : "silent";
  return o.chordConfidence >= CHORD_ACCUSE_CONFIDENCE && o.tuningSettled ? "cross" : "silent";
}

/**
 * The chord a player is most likely to finger by mistake for `played`: the
 * one sharing the most sounding notes with it, among those the scorer would
 * NOT accept in its place. C for Cmaj7, Em7 for Em, G7 for G.
 */
function confusableWith(played: (typeof CHORDS)[number]): (typeof CHORDS)[number] {
  const mine = new Set(chordMidiNotes(played));
  let best = CHORDS[0];
  let bestScore = -1;
  for (const other of CHORDS) {
    if (other.id === played.id || chordIsSubset(played, other)) continue;
    const theirs = chordMidiNotes(other);
    const shared = theirs.filter((m) => mine.has(m)).length;
    const score = shared / (mine.size + theirs.length - shared);
    if (score > bestScore) {
      bestScore = score;
      best = other;
    }
  }
  return best;
}

/** Judge every strum of one trial as the scorer would, pooling included. */
function judge(onsets: Onset[], wanted: (typeof CHORDS)[number]): Verdict[] {
  const pool = new ChordPool();
  return onsets.map((o) => {
    const h = pool.add(wanted.id, o.chordRanking);
    return verdictFor({ ...o, chordGuess: h.guess, chordConfidence: h.confidence }, wanted);
  });
}

const VARIANTS = (process.env.VARIANT ?? "").split(",").filter(Boolean);
const SEEDS = Number(process.env.SEEDS ?? 1);
const variantNames = ["current", ...VARIANTS];

/**
 * Switch the detector to a named experimental variant. To try a change, put
 * it behind a `globalThis.__CHORD_VARIANT` check in the detector and run
 * with VARIANT=<name>: every variant then hears the identical audio and the
 * report pairs them trial by trial. Nothing is registered at the moment.
 */
function setVariant(name: string) {
  (globalThis as { __CHORD_VARIANT?: string }).__CHORD_VARIANT = name === "current" ? undefined : name;
}

interface Tally {
  trials: number;
  /** Right chord played: settled-strum verdicts. */
  tick: number; cross: number;
  /** First strum of the session, right chord played. */
  firstTick: number;
  /** Wrong chord played (the most confusable one wanted instead). */
  caught: number; falseTick: number;
}
const emptyTally = (): Tally => ({ trials: 0, tick: 0, cross: 0, firstTick: 0, caught: 0, falseTick: 0 });
const overall = new Map<string, Tally>(variantNames.map((v) => [v, emptyTally()]));
/** Paired disagreements against "current", per variant: [current ticked and it did not, it ticked and current did not]. */
const paired = new Map<string, [number, number]>(VARIANTS.map((v) => [v, [0, 0]]));

/**
 * One block per condition. Each chord is strummed four times, half a second
 * apart, and judged exactly as the scorer judges (scores pooled over the last
 * three strums, two gates, no accusation until the tuning estimate settles).
 *
 * Two questions per trial, because a matcher can look good on one by being
 * bad at the other:
 *   - the player holds the RIGHT chord: tick, or the false "wrong chord"
 *     that must stay at zero;
 *   - the player holds the most CONFUSABLE WRONG chord: caught, or a false
 *     tick.
 * With VARIANT=<name> every variant hears the identical audio, so the
 * numbers are paired trial by trial (see setVariant).
 */
function runHard(label: string, opts: Omit<SynthOptions, "seed">) {
  const tallies = new Map<string, Tally>(variantNames.map((v) => [v, emptyTally()]));
  for (let k = 0; k < SEEDS; k++) {
    CHORDS.forEach((chord, i) => {
      const audio = synthChord(chordMidiNotes(chord), { ...opts, tailS: 0.5, repeats: 4, seed: 5000 + k * 977 + i });
      const wrongWanted = confusableWith(chord);
      const ticked = new Map<string, boolean>();
      for (const v of variantNames) {
        setVariant(v);
        const onsets = allOnsets(audio);
        const t = tallies.get(v)!;
        t.trials += 1;
        if (!onsets.length) continue;
        const right = judge(onsets, chord);
        const wrong = judge(onsets, wrongWanted);
        if (right[0] === "tick") t.firstTick += 1;
        const last = right[right.length - 1];
        if (last === "tick") t.tick += 1;
        if (last === "cross") t.cross += 1;
        if (wrong[wrong.length - 1] === "cross") t.caught += 1;
        if (wrong[wrong.length - 1] === "tick") t.falseTick += 1;
        ticked.set(v, last === "tick");
        if (process.env.DEBUG_CHORD === chord.id) {
          console.log(`  ${label} [${v}]: ` + onsets.map((o) => `${(o.time - LEAD_SILENCE_S).toFixed(3)}s ${o.chordGuess} c${o.chordConfidence.toFixed(2)} [${o.chordRanking.slice(0, 3).map((r) => `${r.id} ${r.score.toFixed(2)}`).join(", ")}]`).join(" | "));
        }
      }
      for (const v of VARIANTS) {
        const pair = paired.get(v)!;
        if (ticked.get("current") && !ticked.get(v)) pair[0] += 1;
        if (!ticked.get("current") && ticked.get(v)) pair[1] += 1;
      }
    });
  }
  setVariant("current");
  console.log(label);
  for (const v of variantNames) {
    const t = tallies.get(v)!;
    const o = overall.get(v)!;
    (Object.keys(t) as (keyof Tally)[]).forEach((key) => { o[key] += t[key]; });
    console.log(row(v, t));
  }
}

function row(name: string, t: Tally): string {
  return (
    `  ${name.padEnd(8)} right chord: tick ${pct(t.tick, t.trials).padStart(4)}, false cross ${String(t.cross).padStart(2)}` +
    `, first-strum tick ${pct(t.firstTick, t.trials).padStart(4)}` +
    `   | wrong chord: caught ${pct(t.caught, t.trials).padStart(4)}, false tick ${String(t.falseTick).padStart(2)}  (n=${t.trials})`
  );
}

/** Two-sided exact sign test: how surprising is a b-versus-c split if neither variant were better. */
function signTest(b: number, c: number): number {
  const n = b + c;
  if (!n) return 1;
  const lo = Math.min(b, c);
  let tail = 0;
  let coef = 1;
  for (let i = 0; i <= lo; i++) {
    if (i > 0) coef = (coef * (n - i + 1)) / i;
    tail += coef;
  }
  return Math.min(1, (2 * tail) / Math.pow(2, n));
}

console.log(`\n== hard set: each chord strummed 4 times, judged as the scorer judges (${SEEDS} seed${SEEDS > 1 ? "s" : ""}) ==`);
const tidy = { detuneCents: 5, stagger: 0.011 };
runHard("uneven strings (±6 dB)", { ...tidy, gainSpreadDb: 6 });
runHard("laptop mic (highpass 200 Hz)", { ...tidy, micHighpassHz: 200 });
runHard("uneven + laptop mic", { ...tidy, gainSpreadDb: 6, micHighpassHz: 200 });
runHard("guitar 15 cents flat", { ...tidy, globalCents: -15 });
runHard("guitar 25 cents flat", { ...tidy, globalCents: -25 });
runHard("guitar 35 cents flat", { ...tidy, globalCents: -35 });
runHard("guitar 25 cents sharp", { ...tidy, globalCents: 25 });
runHard("everything: uneven, mic, 20 flat, lazy", { detuneCents: 8, stagger: 0.025, gainSpreadDb: 6, micHighpassHz: 200, globalCents: -20 });

console.log("\nALL CONDITIONS");
for (const v of variantNames) console.log(row(v, overall.get(v)!));
for (const v of VARIANTS) {
  const [b, c] = paired.get(v)!;
  console.log(
    `  paired, right-chord ticks: current ticked where ${v} did not ${b} times, ${v} ticked where current did not ${c} times` +
    ` — sign test p = ${signTest(b, c).toFixed(3)}`,
  );
}
