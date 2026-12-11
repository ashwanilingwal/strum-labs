/**
 * THE LAB — the listening logic on real guitar, heard the way the app hears it.
 *
 *   npx tsx scripts/lab.ts <GuitarSet dir>                 report, all three rooms
 *   ROOMS=quiet,click npx tsx scripts/lab.ts <dir>          a subset
 *   FORCE=1 npx tsx scripts/lab.ts <dir>                    re-run the detector first
 *
 * Every earlier chord test kept only strums of four or more notes on clean
 * studio audio. That is not what the app is asked to judge. A player strumming
 * a pattern plays as many UP-strums as downs, an up-strum catches two or three
 * strings, and the whole time the app's own click and drums are coming out of
 * the speakers into the same microphone. So here:
 *
 *  - EVERY annotated attack counts, whatever its size.
 *  - The wanted chord is what the app would have asked for: the shape the
 *    player's hand actually held in that bar (per string, the note played
 *    most in the measure). Each strum of the bar is asked "is this that
 *    shape?" — against the whole chord library, exactly as the app does.
 *  - The wrong-chord test is the beginner's real mistake: still holding the
 *    shape of a neighbouring bar when the app has moved on.
 *  - Three rooms: quiet; the app's CLICK on every annotated beat; click plus
 *    the DRUM KIT. GuitarSet's players comped to a beat, so the annotated
 *    beats are where the app's sounds would really fall.
 *
 * What it still is not: a beginner, an acoustic guitar, a laptop microphone.
 * Players 00–03 are for tuning; 04–05 are held out.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OnsetDetector, profileScore, templateForNotes } from "../src/lib/listen/detector";
import { NOTE_HIGH_MIDI, NOTE_LOW_MIDI } from "../src/lib/listen/dsp";
import { CHORDS, chordMidiNotes, chordVoicings } from "../src/lib/music/chords";
import { CHORD_ACCUSE_CONFIDENCE, CHORD_CONFIRM_CONFIDENCE } from "../src/lib/listen/scoring";
import { makeRand, renderClick, renderDrum } from "./app-sounds";
import { readWav, resample } from "./wav";

const SR = 44100;
const CHUNK = 512;
const CLUSTER_S = 0.07;
const MATCH_S = 0.06;
const HELD_OUT_PLAYERS = new Set(["04", "05"]);
/** The scorer's own rejection of the app's sounds (scoring.ts). */
const CLICK_WINDOW_S = 0.05;
const CLICK_BODY_RISE = 1.12;
const DRUM_SUSTAIN = 0.7;

export type Room = "quiet" | "click" | "kit";
const ROOMS = (process.env.ROOMS?.split(",") ?? ["quiet", "click", "kit"]) as Room[];
/** OWN=subtract: the detector learns the app's own sounds and takes them out (detector.learnOwnSound). */
const OWN = process.env.OWN ?? "";
/** REJECT=none: the scorer's after-the-fact "that was the app" test is switched off. */
const REJECT = process.env.REJECT ?? "shipped";

// ----------------------------------------------------------------- the truth

export interface Attack { t: number; midis: number[]; measure: number }
export interface Measure { t0: number; t1: number; shape: number[]; stable: number }
export interface Truth {
  file: string; player: string; style: string; tempo: number;
  beats: { t: number; position: number }[];
  measures: Measure[]; attacks: Attack[];
}

function readTruth(dir: string, file: string): Truth {
  const title = file.replace(/\.jams$/, "");
  const jams = JSON.parse(readFileSync(join(dir, "annotation", file), "utf8")) as {
    annotations: { namespace: string; data: { time: number; duration: number; value: unknown }[] }[];
  };
  const notes = jams.annotations
    .filter((a) => a.namespace === "note_midi")
    .flatMap((a, string) => a.data.map((d) => ({ t: d.time, midi: Math.round(d.value as number), string })))
    .sort((a, b) => a.t - b.t);
  const beats = jams.annotations
    .find((a) => a.namespace === "beat_position")!
    .data.map((d) => ({ t: d.time, position: (d.value as { position: number }).position }));
  const tempo = jams.annotations.find((a) => a.namespace === "tempo")!.data[0].value as number;

  const starts = beats.filter((b) => b.position === 1).map((b) => b.t);
  const end = notes.length ? notes[notes.length - 1].t + 1 : 0;
  const measures: Measure[] = starts.map((t0, k) => {
    const t1 = starts[k + 1] ?? end;
    const inside = notes.filter((n) => n.t >= t0 && n.t < t1);
    // Per string, the note played most: the shape the hand held this bar.
    const shape: number[] = [];
    let agreeing = 0;
    for (let s = 0; s < 6; s++) {
      const counts = new Map<number, number>();
      for (const n of inside) if (n.string === s) counts.set(n.midi, (counts.get(n.midi) ?? 0) + 1);
      if (!counts.size) continue;
      const [midi, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
      shape.push(midi);
      agreeing += count;
    }
    return { t0, t1, shape: [...new Set(shape)].sort((a, b) => a - b), stable: inside.length ? agreeing / inside.length : 0 };
  });

  const attacks: Attack[] = [];
  for (const n of notes) {
    const last = attacks[attacks.length - 1];
    if (last && n.t - last.t <= CLUSTER_S) {
      if (!last.midis.includes(n.midi)) last.midis.push(n.midi);
    } else {
      attacks.push({ t: n.t, midis: [n.midi], measure: measures.findIndex((m) => n.t >= m.t0 && n.t < m.t1) });
    }
  }
  const [player, rest] = [title.slice(0, 2), title.slice(3)];
  return { file: title, player, style: /^[A-Za-z]+/.exec(rest)?.[0] ?? "?", tempo, beats, measures, attacks };
}

// ------------------------------------------------------------- the listening

export interface Heard {
  t: number; profile: number[]; post: number[];
  /** Note amplitudes just BEFORE the attack — what was already ringing. null if nothing was. */
  pre: number[] | null;
  body: number; sustain: number; level: number;
}
export interface TakeAudio { onsets: Heard[]; clicks: number[]; drums: number[] }

function listen(dir: string, truth: Truth, room: Room): TakeAudio {
  const wav = readWav(join(dir, "audio_mono-mic", `${truth.file}_mic.wav`));
  const audio = resample(wav.samples, wav.sampleRate, SR);
  let peak = 0;
  for (const v of audio) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < audio.length; i++) audio[i] *= 0.5 / (peak || 1);

  const clicks: number[] = [];
  const drums: number[] = [];
  const own: { t: number; kind: string }[] = [];
  if (room !== "quiet") {
    const rand = makeRand(7);
    const beat = 60 / truth.tempo;
    for (const b of truth.beats) {
      // The levels timing-eval uses for the app's sounds against a strum at 0.5.
      renderClick(audio, b.t, b.position === 1, 0.18);
      clicks.push(b.t);
      own.push({ t: b.t, kind: b.position === 1 ? "click-accent" : "click" });
      if (room === "kit") {
        renderDrum(audio, b.t, b.position % 2 === 1 ? "kick" : "snare", rand);
        renderDrum(audio, b.t, "hat", rand);
        renderDrum(audio, b.t + beat / 2, "hat", rand);
        drums.push(b.t, b.t + beat / 2);
        own.push({ t: b.t, kind: b.position % 2 === 1 ? "kick" : "snare" }, { t: b.t, kind: "hat" }, { t: b.t + beat / 2, kind: "hat" });
      }
    }
  }

  const onsets: Heard[] = [];
  const round = (v: Float32Array) => Array.from(v, (x) => Number(x.toPrecision(4)));
  const detector = new OnsetDetector(SR, (o) => {
    onsets.push({
      t: o.time, profile: round(o.noteProfile), post: round(o.notePost), pre: o.notePre ? round(o.notePre) : null,
      body: o.bodyRise, sustain: o.sustain, level: o.levelDb,
    });
  });
  // As useStrumEngine sets them for a pattern of eighths at this tempo.
  const slotS = 60 / truth.tempo / 2;
  detector.maxStrumSpreadS = Math.min(0.11, Math.max(0.07, slotS * 0.5));
  detector.minStrumGapS = slotS;
  if (OWN && own.length) {
    
    if (OWN.includes("mean")) detector.ownKeepLoudest = false;
    const strength = /\d+/.exec(OWN)?.[0];
    if (strength) detector.ownMask = Number(strength);
    // What the app would do while it measures the room: play each of its
    // sounds and learn what arrives. Four hearings each, because a snare or
    // a hat is noise and never the same twice.
    const learnRand = makeRand(99);
    const LEAD = 2048;
    for (const kind of ["click", "click-accent", "kick", "snare", "hat"]) {
      for (let k = 0; k < 4; k++) {
        const buf = new Float32Array(LEAD + Math.ceil(SR * 0.3));
        if (kind.startsWith("click")) renderClick(buf, LEAD / SR, kind === "click-accent", 0.18);
        else renderDrum(buf, LEAD / SR, kind as "kick" | "snare" | "hat", learnRand);
        detector.learnOwnSound(kind, buf, LEAD);
      }
    }
    for (const s of own) detector.expectOwnSound(s.t, s.kind);
  }
  for (let i = 0; i + CHUNK <= audio.length; i += CHUNK) detector.push(i / SR, audio.subarray(i, i + CHUNK));
  const silence = new Float32Array(CHUNK);
  const end = Math.floor(audio.length / CHUNK) * CHUNK;
  for (let i = 0; i < SR; i += CHUNK) detector.push((end + i) / SR, silence);
  return { onsets, clicks, drums };
}

/** Is this onset the app hearing itself? Given the onset and the times of the app's own sounds. */
export type RejectRule = (o: Heard, a: TakeAudio) => boolean;

/** The scorer's two tests for "this is the app hearing itself", as shipped. */
export const shippedReject: RejectRule = (o, a) => {
  if (o.body < CLICK_BODY_RISE && a.clicks.some((c) => Math.abs(o.t - c) <= CLICK_WINDOW_S)) return true;
  if (!(o.sustain >= DRUM_SUSTAIN && o.body >= CLICK_BODY_RISE) && a.drums.some((d) => Math.abs(o.t - d) <= CLICK_WINDOW_S)) return true;
  return false;
};

// ------------------------------------------------------------ the chord rule

const pcsOf = (midis: readonly number[]) => [...new Set(midis.map((m) => ((m % 12) + 12) % 12))].sort((a, b) => a - b);
const subset = (inner: number[], outer: number[]) => inner.every((p) => outer.includes(p));
const LIBRARY = CHORDS.map((c) => ({
  id: c.id,
  pcs: pcsOf(chordMidiNotes(c)),
  templates: chordVoicings(c).map((frets) => templateForNotes(chordMidiNotes(c, frets))),
}));

export interface Judgement { agrees: boolean; confidence: number }
/** A chord rule: given what was heard and the shape the app wanted, does it agree, and how sure is it? */
export type ChordRule = (heard: Float32Array[], want: number[]) => Judgement;

/**
 * The shipped rule, as the scorer applies it: the wanted shape against every
 * library chord, best first; confidence is the margin over the nearest real
 * rival (decideChord); a winner whose notes all belong to the wanted chord
 * counts as the wanted chord. Several strums are judged on their mean score.
 */
export const shipped: ChordRule = (heard, want) => {
  const wantPcs = pcsOf(want);
  const wantT = templateForNotes(want);
  const mean = (t: Float32Array) => heard.reduce((sum, h) => sum + profileScore(h, t), 0) / heard.length;
  const ranking = [{ id: "__want__", pcs: wantPcs, score: mean(wantT) }];
  for (const c of LIBRARY) {
    if (subset(c.pcs, wantPcs) && subset(wantPcs, c.pcs)) continue; // the same chord under its library name
    ranking.push({ id: c.id, pcs: c.pcs, score: Math.max(...c.templates.map(mean)) });
  }
  ranking.sort((a, b) => b.score - a.score);
  const best = ranking[0];
  const rival = ranking.find((r, i) => i > 0 && !(r.pcs.length === 2 && subset(r.pcs, best.pcs)) && !(subset(r.pcs, best.pcs) && subset(best.pcs, r.pcs)));
  const margin = best.score - (rival?.score ?? 0);
  return {
    agrees: best.id === "__want__" || subset(best.pcs, wantPcs),
    confidence: Math.max(0, Math.min(1, (margin - 0.06) / 0.18)),
  };
};

type Verdict = "tick" | "cross" | "silent";
const verdictOf = (j: Judgement): Verdict =>
  j.agrees ? (j.confidence >= CHORD_CONFIRM_CONFIDENCE ? "tick" : "silent")
    : (j.confidence >= CHORD_ACCUSE_CONFIDENCE ? "cross" : "silent");

// -------------------------------------------------------------------- report

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—").padStart(6);
const usable = (m: Measure | undefined) =>
  !!m && m.shape.length >= 3 && m.stable >= 0.85 && m.shape.every((x) => x >= NOTE_LOW_MIDI && x <= NOTE_HIGH_MIDI);
const sizeOf = (a: Attack) => (a.midis.length >= 4 ? "full (4+ strings)" : a.midis.length >= 2 ? "partial (2–3)" : "single note");
const SIZES = ["full (4+ strings)", "partial (2–3)", "single note"];

interface Tally { n: number; tick: number; cross: number }
const tally = (): Tally => ({ n: 0, tick: 0, cross: 0 });
const count = (t: Tally, v: Verdict) => {
  t.n += 1;
  if (v === "tick") t.tick += 1;
  if (v === "cross") t.cross += 1;
};

export function loadTruths(dir: string): Truth[] {
  const files = readdirSync(join(dir, "annotation")).filter((f) => f.endsWith("_comp.jams")).sort();
  return files.map((f) => readTruth(dir, f)).filter((t) => existsSync(join(dir, "audio_mono-mic", `${t.file}_mic.wav`)));
}

/** What the detector heard in every take in one room — cached beside the dataset. */
export function loadRoom(dir: string, truths: Truth[], room: Room): Record<string, TakeAudio> {
  mkdirSync(join(dir, "cache"), { recursive: true });
  const cachePath = join(dir, "cache", `lab-v2-${room}${OWN && room !== "quiet" ? `-${OWN}` : ""}.json`);
  if (existsSync(cachePath) && !process.env.FORCE) return JSON.parse(readFileSync(cachePath, "utf8"));
  const heardAll: Record<string, TakeAudio> = {};
  truths.forEach((t, i) => {
    heardAll[t.file] = listen(dir, t, room);
    if (i % 45 === 44) process.stderr.write(`listening (${room})… ${i + 1} of ${truths.length}\n`);
  });
  writeFileSync(cachePath, JSON.stringify(heardAll));
  return heardAll;
}

export function report(dir: string, rule: ChordRule, name: string, isAppSound: RejectRule = shippedReject) {
  const truths = loadTruths(dir);

  for (const room of ROOMS) {
    const heardAll = loadRoom(dir, truths, room);

    console.log(`\n================ ROOM: ${room === "quiet" ? "quiet (guitar only)" : room === "click" ? "the app's CLICK on every beat" : "CLICK + DRUM KIT"} — rule: ${name} ================`);
    for (const [group, keep] of [
      ["all players", () => true],
      ["held out (04–05)", (t: Truth) => HELD_OUT_PLAYERS.has(t.player)],
    ] as [string, (t: Truth) => boolean][]) {
      const strum = new Map(SIZES.map((s) => [s, { n: 0, heard: 0 }]));
      const stamp: number[] = [];
      let believed = 0;
      let extras = 0;
      let onAppSound = 0;
      let dropped = 0;
      let droppedReal = 0;
      const right = new Map(SIZES.map((s) => [s, tally()]));
      const wrong = new Map(SIZES.map((s) => [s, tally()]));
      const barRight = tally();
      const barWrong = tally();

      for (const t of truths.filter(keep)) {
        const a = heardAll[t.file];
        const real = (o: Heard) => t.attacks.some((x) => Math.abs(o.t - x.t) <= MATCH_S);
        const kept = a.onsets.filter((o) => {
          if (!isAppSound(o, a)) return true;
          dropped += 1;
          if (real(o)) droppedReal += 1;
          return false;
        });
        believed += kept.length;
        const claimed = new Set<number>();
        const heardFor = new Map<Attack, Heard>();
        for (const x of t.attacks) {
          let best = -1;
          kept.forEach((o, i) => {
            if (claimed.has(i) || Math.abs(o.t - x.t) > MATCH_S) return;
            if (best < 0 || Math.abs(o.t - x.t) < Math.abs(kept[best].t - x.t)) best = i;
          });
          const s = strum.get(sizeOf(x))!;
          s.n += 1;
          if (best >= 0) {
            claimed.add(best);
            s.heard += 1;
            stamp.push((kept[best].t - x.t) * 1000);
            heardFor.set(x, kept[best]);
          }
        }
        kept.forEach((o, i) => {
          if (claimed.has(i)) return;
          extras += 1;
          if ([...a.clicks, ...a.drums].some((c) => Math.abs(o.t - c) <= CLICK_WINDOW_S)) onAppSound += 1;
        });

        // Chords: bar by bar, the shape the hand held against each strum of the bar.
        t.measures.forEach((m, k) => {
          if (!usable(m)) return;
          const mine = t.attacks.filter((x) => x.measure === k && heardFor.has(x) && x.midis.every((n) => m.shape.includes(n)));
          if (!mine.length) return;
          // The wrong-chord case: the app has moved on to a neighbouring bar's
          // chord and the player is still holding this one.
          const mPcs = pcsOf(m.shape);
          let other: Measure | undefined;
          for (let d = 1; d < t.measures.length && !other; d++) {
            for (const c of [t.measures[k + d], t.measures[k - d]]) {
              if (!usable(c)) continue;
              const cPcs = pcsOf(c!.shape);
              if (!subset(cPcs, mPcs) && !subset(mPcs, cPcs)) {
                other = c;
                break;
              }
            }
          }
          const profiles = mine.map((x) => Float32Array.from(heardFor.get(x)!.profile));
          mine.forEach((x, i) => {
            count(right.get(sizeOf(x))!, verdictOf(rule([profiles[i]], m.shape)));
            if (other) count(wrong.get(sizeOf(x))!, verdictOf(rule([profiles[i]], other.shape)));
          });
          if (mine.length >= 2) {
            // One verdict for the bar, as the scorer gives it: pooled scores,
            // and a tick also if any one strum was sure by itself.
            const bar = (want: number[]): Verdict => {
              const pooled = rule(profiles, want);
              if (pooled.agrees) {
                return pooled.confidence >= CHORD_CONFIRM_CONFIDENCE || profiles.some((p) => verdictOf(rule([p], want)) === "tick") ? "tick" : "silent";
              }
              return pooled.confidence >= CHORD_ACCUSE_CONFIDENCE ? "cross" : "silent";
            };
            count(barRight, bar(m.shape));
            if (other) count(barWrong, bar(other.shape));
          }
        });
      }

      const sorted = [...stamp].sort((x, y) => x - y);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN;
      const attacks = [...strum.values()].reduce((n, s) => n + s.n, 0);
      console.log(`\n${group}`);
      console.log("  STRUMS — was each real attack heard?");
      for (const s of SIZES) console.log(`    ${s.padEnd(18)} heard ${pct(strum.get(s)!.heard, strum.get(s)!.n)}   (n=${strum.get(s)!.n})`);
      console.log(
        `    strums the app would count that nobody played: ${pct(extras, believed)} of everything it counts` +
        `${room === "quiet" ? "" : `; of those, sitting on one of its own sounds: ${onAppSound}`}`,
      );
      if (room !== "quiet") console.log(`    onsets thrown out as the app's own sound: ${dropped}, of which really a strum: ${droppedReal} (${pct(droppedReal, attacks).trim()} of all attacks)`);
      console.log(`    timestamp: middle 80% from ${q(0.1).toFixed(0)} to ${q(0.9).toFixed(0)} ms, median ${q(0.5).toFixed(0)} ms`);
      console.log("  CHORD, per strum — player holds the RIGHT shape         | player still holds the PREVIOUS bar's shape");
      for (const s of SIZES.slice(0, 2)) {
        const r = right.get(s)!;
        const w = wrong.get(s)!;
        console.log(
          `    ${s.padEnd(18)} tick ${pct(r.tick, r.n)}  false cross ${pct(r.cross, r.n)} (n=${String(r.n).padStart(4)}) | caught ${pct(w.cross, w.n)}  FALSE TICK ${pct(w.tick, w.n)} (n=${w.n})`,
        );
      }
      console.log(
        `  CHORD, per bar     tick ${pct(barRight.tick, barRight.n)}  false cross ${pct(barRight.cross, barRight.n)} (n=${String(barRight.n).padStart(4)}) | caught ${pct(barWrong.cross, barWrong.n)}  FALSE TICK ${pct(barWrong.tick, barWrong.n)} (n=${barWrong.n})`,
      );
    }
  }
}

export { pcsOf, subset, usable, sizeOf, verdictOf, MATCH_S, HELD_OUT_PLAYERS, CLICK_WINDOW_S };

if (process.argv[1]?.endsWith("lab.ts")) {
  const dir = process.argv[2];
  if (!dir || !existsSync(join(dir, "annotation")) || !existsSync(join(dir, "audio_mono-mic"))) {
    console.error("usage: npx tsx scripts/lab.ts <dir containing annotation/ and audio_mono-mic/>");
    process.exit(1);
  }
  report(dir, shipped, `shipped chord rule${OWN ? `, own sounds: ${OWN}` : ""}, after-the-fact rejection: ${REJECT}`, REJECT === "none" ? () => false : shippedReject);
}
