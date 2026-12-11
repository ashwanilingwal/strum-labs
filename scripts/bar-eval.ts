/**
 * A verdict per STRUM against a verdict per BAR, on real guitar.
 *
 *   npx tsx scripts/bar-eval.ts <GuitarSet dir>
 *   FORCE=1 npx tsx scripts/bar-eval.ts <GuitarSet dir>     re-run the detector first
 *
 * GuitarSet has no click, but it has the next best thing: the true time of
 * every attack. So the annotated attacks stand in for the slots the app
 * "asked for", and the true timing error of every strum is zero by
 * construction. Moving the slots by a known amount then makes a player who is
 * late, early, or speeding up BY A KNOWN AMOUNT, heard through the real
 * detector with its real misses, extras and timestamp noise — and each kind
 * of verdict can be marked right or wrong.
 *
 * What it cannot say: how beginners actually play to a metronome. These are
 * skilled players comping, and a "bar" here is eight consecutive attacks, not
 * a musical bar. It measures the app's hearing and matching, not the player.
 *
 * Players 00–03 are for choosing thresholds; 04–05 are held out.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OnsetDetector } from "../src/lib/listen/detector";
import { estimateLag, groupStats, matchGroup, matchInstant, median, type GroupMatch } from "../src/lib/listen/align";
import { CLOSE_MS, TIGHT_MS } from "../src/lib/listen/scoring";
import { readWav, resample } from "./wav";

const SR = 44100;
const CHUNK = 512;
const CLUSTER_S = 0.07;
const BAR = 8;
const MIN_BAR_HITS = 4;
const SLOW_GAP_S = 0.2;
const HELD_OUT_PLAYERS = new Set(["04", "05"]);

interface Take { file: string; player: string; slots: number[]; onsets: number[] }

function extract(dir: string): Take[] {
  const files = readdirSync(join(dir, "annotation")).filter((f) => f.endsWith("_comp.jams")).sort();
  const takes: Take[] = [];
  files.forEach((file, n) => {
    const title = file.replace(/\.jams$/, "");
    const wavPath = join(dir, "audio_mono-mic", `${title}_mic.wav`);
    if (!existsSync(wavPath)) return;
    const jams = JSON.parse(readFileSync(join(dir, "annotation", file), "utf8")) as {
      annotations: { namespace: string; data: { time: number }[] }[];
    };
    const notes = jams.annotations
      .filter((a) => a.namespace === "note_midi")
      .flatMap((a) => a.data.map((d) => d.time))
      .sort((a, b) => a - b);
    const slots: number[] = [];
    for (const t of notes) {
      if (!slots.length || t - slots[slots.length - 1] > CLUSTER_S) slots.push(t);
    }
    const wav = readWav(wavPath);
    const audio = resample(wav.samples, wav.sampleRate, SR);
    const onsets: number[] = [];
    const detector = new OnsetDetector(SR, (o) => onsets.push(o.time));
    for (let i = 0; i + CHUNK <= audio.length; i += CHUNK) detector.push(i / SR, audio.subarray(i, i + CHUNK));
    const silence = new Float32Array(CHUNK);
    const end = Math.floor(audio.length / CHUNK) * CHUNK;
    for (let i = 0; i < SR; i += CHUNK) detector.push((end + i) / SR, silence);
    takes.push({ file: title, player: title.slice(0, 2), slots, onsets: onsets.sort((a, b) => a - b) });
    if (n % 30 === 29) process.stderr.write(`detecting… ${n + 1} of ${files.length} takes\n`);
  });
  return takes;
}

/** The scorer's own rule: never more than 140 ms, never more than 47.5% of the gap to a neighbour. */
function tolerances(slots: readonly number[]): number[] {
  return slots.map((s, j) => {
    const gap = Math.min(j > 0 ? s - slots[j - 1] : Infinity, j + 1 < slots.length ? slots[j + 1] - s : Infinity);
    return Math.min(0.14, gap * 0.475);
  });
}
const gapOf = (slots: readonly number[], j: number) =>
  Math.min(j > 0 ? slots[j] - slots[j - 1] : Infinity, j + 1 < slots.length ? slots[j + 1] - slots[j] : Infinity);

type Label = "early" | "onTime" | "late";
const label = (ms: number): Label => (ms < -TIGHT_MS ? "early" : ms > TIGHT_MS ? "late" : "onTime");
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");
const quantile = (v: number[], p: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN;
};

/** Bars: runs of BAR consecutive slots; a short tail is kept if it can still be judged. */
function bars(count: number): [number, number][] {
  const out: [number, number][] = [];
  for (let a = 0; a < count; a += BAR) {
    const b = Math.min(count, a + BAR);
    if (b - a >= MIN_BAR_HITS) out.push([a, b]);
  }
  return out;
}

interface Heard { errMs: (number | null)[]; extras: number }
function errors(m: GroupMatch, onsets: readonly number[], slots: readonly number[]): Heard {
  return { errMs: m.onsetOf.map((i, j) => (i < 0 ? null : (onsets[i] - slots[j]) * 1000)), extras: m.extras.length };
}

// ------------------------------------------------------------------ main

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "annotation")) || !existsSync(join(dir, "audio_mono-mic"))) {
  console.error("usage: npx tsx scripts/bar-eval.ts <dir containing annotation/ and audio_mono-mic/>");
  process.exit(1);
}
const cachePath = join(dir, "cache", "onsets-v1.json");
let takes: Take[];
if (existsSync(cachePath) && !process.env.FORCE) {
  takes = JSON.parse(readFileSync(cachePath, "utf8"));
} else {
  takes = extract(dir);
  mkdirSync(join(dir, "cache"), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(takes));
}

const GROUPS: [string, (t: Take) => boolean][] = [
  ["all players", () => true],
  ["tuning (00–03)", (t) => !HELD_OUT_PLAYERS.has(t.player)],
  ["held out (04–05)", (t) => HELD_OUT_PLAYERS.has(t.player)],
];

// A. With nothing moved: how good is one strum's reading, and a bar's?
console.log(`\n== ${takes.length} takes, ${takes.reduce((n, t) => n + t.slots.length, 0)} annotated attacks, bars of ${BAR} ==`);
console.log("\nA. NOTHING MOVED — every strum is truly on time. What does the app report?");
for (const [name, keep] of GROUPS) {
  for (const slowOnly of [false, true]) {
    const strum = { n: 0, onTime: 0, nearly: 0, out: 0, missed: 0, extras: 0, abs: [] as number[] };
    const bar = { n: 0, judged: 0, onTime: 0, abs: [] as number[], spread: [] as number[] };
    for (const t of takes.filter(keep)) {
      const h = errors(matchInstant(t.onsets, t.slots, tolerances(t.slots)), t.onsets, t.slots);
      h.errMs.forEach((e, j) => {
        if (slowOnly && gapOf(t.slots, j) < SLOW_GAP_S) return;
        strum.n += 1;
        if (e === null) strum.missed += 1;
        else {
          strum.abs.push(Math.abs(e));
          if (Math.abs(e) <= TIGHT_MS) strum.onTime += 1;
          else if (Math.abs(e) <= CLOSE_MS) strum.nearly += 1;
          else strum.out += 1;
        }
      });
      strum.extras += h.extras;
      for (const [a, b] of bars(t.slots.length)) {
        if (slowOnly && t.slots.slice(a, b).some((_, k) => gapOf(t.slots, a + k) < SLOW_GAP_S)) continue;
        bar.n += 1;
        const hits = h.errMs.slice(a, b).filter((e): e is number => e !== null);
        if (hits.length < MIN_BAR_HITS) continue;
        bar.judged += 1;
        const bias = median(hits);
        bar.abs.push(Math.abs(bias));
        bar.spread.push(groupStats(hits, hits.map((_, k) => k)).spreadMs);
        if (Math.abs(bias) <= TIGHT_MS) bar.onTime += 1;
      }
    }
    console.log(
      `  ${name}${slowOnly ? `, gaps of ${SLOW_GAP_S * 1000} ms or more` : ""}\n` +
      `    per strum (n=${strum.n}): on time ${pct(strum.onTime, strum.n)}, nearly ${pct(strum.nearly, strum.n)}, out ${pct(strum.out, strum.n)}, MISSED ${pct(strum.missed, strum.n)}` +
      `${slowOnly ? "" : `; extras ${pct(strum.extras, strum.n)} of strums`}` +
      `; reading off by a median ${quantile(strum.abs, 0.5).toFixed(0)} ms, 90th pct ${quantile(strum.abs, 0.9).toFixed(0)} ms\n` +
      `    per bar   (n=${bar.n}): on time ${pct(bar.onTime, bar.n)}, too few strums heard to judge ${pct(bar.n - bar.judged, bar.n)}` +
      `; reading off by a median ${quantile(bar.abs, 0.5).toFixed(0)} ms, 90th pct ${quantile(bar.abs, 0.9).toFixed(0)} ms` +
      `; spread inside a bar: median ${quantile(bar.spread, 0.5).toFixed(0)} ms, 90th pct ${quantile(bar.spread, 0.9).toFixed(0)} ms, 95th ${quantile(bar.spread, 0.95).toFixed(0)} ms` +
      `; steady bars called uneven at 45 / 55 / 65 ms: ${[45, 55, 65].map((x) => pct(bar.spread.filter((v) => v > x).length, bar.spread.length)).join(" / ")}`,
    );
  }
}

// B. The player made late or early by a known amount.
console.log("\nB. PLAYER MOVED BY A KNOWN AMOUNT — is the early / on time / late label right?");
console.log("   (per strum: a missed strum counts as wrong. per bar: a bar with too few strums heard counts as wrong.)");
const SHIFTS = [-120, -70, -30, 0, 30, 70, 120];
for (const [name, keep] of GROUPS) {
  console.log(`  ${name}`);
  console.log("    moved by   per strum   per bar    per bar, re-matched   strums matched: instant → re-matched");
  const total = { strum: [0, 0], bar: [0, 0], rebar: [0, 0] };
  for (const s of SHIFTS) {
    const truth = label(s);
    const c = { strum: [0, 0], bar: [0, 0], rebar: [0, 0], hits: [0, 0] };
    for (const t of takes.filter(keep)) {
      // The player is s ms late: the slots sit s ms before the true attacks.
      const slots = t.slots.map((x) => x - s / 1000);
      const tol = tolerances(slots);
      const h = errors(matchInstant(t.onsets, slots, tol), t.onsets, slots);
      h.errMs.forEach((e) => {
        c.strum[1] += 1;
        if (e !== null) {
          c.hits[0] += 1;
          if (label(e) === truth) c.strum[0] += 1;
        }
      });
      for (const [a, b] of bars(slots.length)) {
        c.bar[1] += 1;
        c.rebar[1] += 1;
        const hits = h.errMs.slice(a, b).filter((e): e is number => e !== null);
        if (hits.length >= MIN_BAR_HITS && label(median(hits)) === truth) c.bar[0] += 1;

        // Re-matched: find where this bar sits, then match around that.
        const barSlots = slots.slice(a, b);
        const barTol = tol.slice(a, b);
        const near = t.onsets.filter((o) => o > barSlots[0] - 0.4 && o < barSlots[barSlots.length - 1] + 0.4);
        const minGap = Math.min(...barSlots.map((_, k) => gapOf(slots, a + k)));
        const lag = estimateLag(near, barSlots, Math.min(0.2, minGap * 0.45)).lagS;
        const r = errors(matchGroup(near, barSlots, barTol, lag), near, barSlots);
        const rehits = r.errMs.filter((e): e is number => e !== null);
        c.hits[1] += rehits.length;
        if (rehits.length >= MIN_BAR_HITS && label(median(rehits)) === truth) c.rebar[0] += 1;
      }
    }
    for (const k of ["strum", "bar", "rebar"] as const) {
      total[k][0] += c[k][0];
      total[k][1] += c[k][1];
    }
    console.log(
      `    ${`${s > 0 ? "+" : ""}${s} ms`.padEnd(9)}  ${pct(c.strum[0], c.strum[1]).padStart(7)}     ${pct(c.bar[0], c.bar[1]).padStart(7)}    ${pct(c.rebar[0], c.rebar[1]).padStart(7)}` +
      `               ${pct(c.hits[0], c.strum[1])} → ${pct(c.hits[1], c.strum[1])}`,
    );
  }
  console.log(
    `    overall    ${pct(total.strum[0], total.strum[1]).padStart(7)}     ${pct(total.bar[0], total.bar[1]).padStart(7)}    ${pct(total.rebar[0], total.rebar[1]).padStart(7)}`,
  );
}

// C. The player speeding up or slowing down through each bar.
console.log("\nC. SPEEDING UP / SLOWING DOWN through a bar by a known amount — can a bar tell?");
console.log("   (drift = fitted change in error from the bar's first strum to its last; a single strum cannot show this at all)");
const DRIFTS = [0, 60, -60, 100, -100];
const driftRuns = new Map<string, Map<number, number[]>>();
for (const [name, keep] of GROUPS) {
  const byDrift = new Map<number, number[]>();
  for (const d of DRIFTS) {
    const found: number[] = [];
    for (const t of takes.filter(keep)) {
      const slots = [...t.slots];
      for (const [a, b] of bars(slots.length)) {
        const span = t.slots[b - 1] - t.slots[a];
        for (let k = a; k < b; k++) slots[k] = t.slots[k] - (d / 1000) * ((t.slots[k] - t.slots[a]) / (span || 1) - 0.5);
      }
      const tol = tolerances(slots);
      const m = matchInstant(t.onsets, slots, tol);
      for (const [a, b] of bars(slots.length)) {
        const e: number[] = [];
        const at: number[] = [];
        for (let k = a; k < b; k++) {
          if (m.onsetOf[k] >= 0) {
            e.push((t.onsets[m.onsetOf[k]] - slots[k]) * 1000);
            at.push(slots[k]);
          }
        }
        if (e.length >= 6) found.push(groupStats(e, at).driftMs);
      }
    }
    byDrift.set(d, found);
  }
  driftRuns.set(name, byDrift);
}
const tuneNoise = driftRuns.get("tuning (00–03)")!.get(0)!.map(Math.abs);
console.log(`  with no drift, the fitted drift on the tuning players is under ${quantile(tuneNoise, 0.9).toFixed(0)} ms in 90% of bars and under ${quantile(tuneNoise, 0.95).toFixed(0)} ms in 95%`);
for (const threshold of [40, 50, 60]) {
  console.log(`  calling it at ${threshold} ms:`);
  for (const [name] of GROUPS) {
    const by = driftRuns.get(name)!;
    const none = by.get(0)!;
    const falseAlarm = none.filter((v) => Math.abs(v) >= threshold).length;
    const caught = (d: number) => {
      const v = by.get(d)!;
      return pct(v.filter((x) => Math.sign(x) === Math.sign(d) && Math.abs(x) >= threshold).length, v.length);
    };
    console.log(
      `    ${name.padEnd(17)} false alarm ${pct(falseAlarm, none.length).padStart(6)} of steady bars | caught: ±60 ms ${caught(60)} / ${caught(-60)}, ±100 ms ${caught(100)} / ${caught(-100)}`,
    );
  }
}

// D. The sound delay is wrong by 150 ms and nobody knows.
console.log("\nD. SOUND DELAY WRONG BY 150 ms (the headphones case) — how many strums still get matched?");
for (const [name, keep] of GROUPS) {
  for (const slowOnly of [false, true]) {
    const c = { n: 0, instant: 0, perBar: 0, running: 0, lagErr: [] as number[] };
    for (const t of takes.filter(keep)) {
      const onsets = t.onsets.map((o) => o + 0.15);
      const tol = tolerances(t.slots);
      const inst = matchInstant(onsets, t.slots, tol);
      const recent: number[] = [];
      for (const [a, b] of bars(t.slots.length)) {
        const minGap = Math.min(...t.slots.slice(a, b).map((_, k) => gapOf(t.slots, a + k)));
        if (slowOnly && minGap < 0.32) continue;
        const barSlots = t.slots.slice(a, b);
        const barTol = tol.slice(a, b);
        const near = onsets.filter((o) => o > barSlots[0] - 0.4 && o < barSlots[barSlots.length - 1] + 0.4);
        c.n += b - a;
        c.instant += inst.onsetOf.slice(a, b).filter((i) => i >= 0).length;
        const lag = estimateLag(near, barSlots, Math.min(0.25, minGap * 0.45)).lagS;
        c.lagErr.push(Math.abs(lag - 0.15) * 1000);
        c.perBar += matchGroup(near, barSlots, barTol, lag).onsetOf.filter((i) => i >= 0).length;
        // The app's version: the delay does not change bar to bar, so pool the last few bars' estimates.
        recent.push(lag);
        if (recent.length > 4) recent.shift();
        c.running += matchGroup(near, barSlots, barTol, median(recent)).onsetOf.filter((i) => i >= 0).length;
      }
    }
    console.log(
      `  ${name}${slowOnly ? ", gaps of 320 ms or more (slow enough to tell a 150 ms delay from the next slot)" : ""}\n` +
      `    matched now ${pct(c.instant, c.n)} | delay found per bar ${pct(c.perBar, c.n)} | delay pooled over 4 bars ${pct(c.running, c.n)}` +
      ` | per-bar delay estimate off by a median ${quantile(c.lagErr, 0.5).toFixed(0)} ms (90th pct ${quantile(c.lagErr, 0.9).toFixed(0)} ms)`,
    );
  }
}
