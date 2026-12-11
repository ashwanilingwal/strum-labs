/**
 * Guitar, or the app hearing itself? — the evidence for the scorer's
 * rejection rule, on real strums with the app's sounds mixed in.
 *
 *   npx tsx scripts/lab-reject.ts <GuitarSet dir>
 *
 * Every onset that lands on one of the app's own sounds is either a real
 * strum that happened to be on the beat (most of them — that is what playing
 * in time means) or the app's sound alone. This prints how each measurement
 * separates the two, then what candidate rules would cost: real strums thrown
 * away, and phantom strums let through.
 */
import {
  CLICK_WINDOW_S, HELD_OUT_PLAYERS, MATCH_S, loadRoom, loadTruths, shippedReject,
  type Heard, type RejectRule, type Room, type TakeAudio, type Truth,
} from "./lab";

const dir = process.argv[2];
const truths = loadTruths(dir);
const sum = (v: number[] | null) => (v ? v.reduce((a, b) => a + b, 0) : 0);
const FEATURES: Record<string, (o: Heard) => number> = {
  bodyRise: (o) => o.body,
  sustain: (o) => o.sustain,
  "pitched rise (after ÷ before)": (o) => sum(o.post) / (sum(o.pre) + 1e-6),
  "share of pitched energy that is new": (o) => {
    if (!o.pre) return 1;
    let fresh = 0;
    o.post.forEach((p, i) => { fresh += Math.max(0, p - o.pre![i]); });
    return fresh / (sum(o.post) + 1e-9);
  },
  "pitched level after (dB)": (o) => 20 * Math.log10(sum(o.post) + 1e-9),
  "level (dB)": (o) => o.level,
};

function auc(pos: number[], neg: number[]): number {
  const all = [...pos.map((v) => ({ v, p: 1 })), ...neg.map((v) => ({ v, p: 0 }))].sort((a, b) => a.v - b.v);
  let rank = 0;
  all.forEach((x, i) => { if (x.p) rank += i + 1; });
  return (rank - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length || 1);
}
const q = (v: number[], p: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
};

function split(room: Room, keep: (t: Truth) => boolean, drumsFrom?: Record<string, TakeAudio>) {
  const heard = loadRoom(dir, truths, room);
  const real: Heard[] = [];
  const own: Heard[] = [];
  for (const t of truths.filter(keep)) {
    const a = heard[t.file];
    const times = drumsFrom ? [...drumsFrom[t.file].clicks, ...drumsFrom[t.file].drums] : [...a.clicks, ...a.drums];
    for (const o of a.onsets) {
      if (!times.some((c) => Math.abs(o.t - c) <= CLICK_WINDOW_S)) continue;
      (t.attacks.some((x) => Math.abs(o.t - x.t) <= MATCH_S) ? real : own).push(o);
    }
  }
  return { real, own };
}

const tune = (t: Truth) => !HELD_OUT_PLAYERS.has(t.player);
for (const room of ["click", "kit"] as Room[]) {
  const { real, own } = split(room, tune);
  console.log(`\n== ${room === "click" ? "CLICK" : "CLICK + DRUMS"} room, tuning players: onsets landing on an app sound — ${real.length} real strums, ${own.length} with no annotated strum ==`);
  console.log("   (some of the second group ARE strums: muted scratches are not annotated)");
  for (const [name, f] of Object.entries(FEATURES)) {
    const r = real.map(f);
    const o = own.map(f);
    console.log(
      `  ${name.padEnd(38)} separation ${auc(r, o).toFixed(3)}   real strums: 10% ${q(r, 0.1).toFixed(2)}, median ${q(r, 0.5).toFixed(2)}` +
      `   | app-only: median ${q(o, 0.5).toFixed(2)}, 90% ${q(o, 0.9).toFixed(2)}`,
    );
  }
}

// ---- candidate rules: what each costs
const pitchedRise = FEATURES["pitched rise (after ÷ before)"];
const onApp = (o: Heard, a: TakeAudio) => [...a.clicks, ...a.drums].some((c) => Math.abs(o.t - c) <= CLICK_WINDOW_S);
const byRise = (min: number): RejectRule => (o, a) => onApp(o, a) && pitchedRise(o) < min;
export const CANDIDATES: Record<string, RejectRule> = {
  "shipped (bodyRise + sustain)": shippedReject,
  "reject nothing": () => false,
  "pitched rise < 1.05": byRise(1.05),
  "pitched rise < 1.15": byRise(1.15),
  "pitched rise < 1.3": byRise(1.3),
  "pitched rise < 1.5": byRise(1.5),
};

if (process.argv[1]?.endsWith("lab-reject.ts")) {
  const quiet = loadRoom(dir, truths, "quiet");
  const kit = loadRoom(dir, truths, "kit");
  const click = loadRoom(dir, truths, "click");
  console.log("\n== WHAT EACH RULE COSTS (real strums thrown away as % of ALL real attacks; phantoms = counted strums that sit on an app sound with no strum annotated) ==");
  console.log(`${"rule".padEnd(30)} ${"group".padEnd(9)} | click room: lost / phantoms | kit room: lost / phantoms | HEADPHONES (no sound in the room, kit playing): lost`);
  for (const [name, rule] of Object.entries(CANDIDATES)) {
    for (const [group, keep] of [["tuning", tune], ["held out", (t: Truth) => !tune(t)]] as [string, (t: Truth) => boolean][]) {
      const cost = (heard: Record<string, TakeAudio>, timesFrom: Record<string, TakeAudio>) => {
        let attacks = 0;
        let lost = 0;
        let phantoms = 0;
        for (const t of truths.filter(keep)) {
          const a = { ...heard[t.file], clicks: timesFrom[t.file].clicks, drums: timesFrom[t.file].drums };
          attacks += t.attacks.length;
          for (const o of a.onsets) {
            const real = t.attacks.some((x) => Math.abs(o.t - x.t) <= MATCH_S);
            const rejected = rule(o, a);
            if (real && rejected) lost += 1;
            if (!real && !rejected && onApp(o, a)) phantoms += 1;
          }
        }
        return { lost: `${((100 * lost) / attacks).toFixed(1)}%`, phantoms };
      };
      const c = cost(click, click);
      const k = cost(kit, kit);
      const h = cost(quiet, kit);
      console.log(
        `${name.padEnd(30)} ${group.padEnd(9)} | ${c.lost.padStart(6)} / ${String(c.phantoms).padStart(4)}            | ${k.lost.padStart(6)} / ${String(k.phantoms).padStart(4)}           | ${h.lost.padStart(6)}`,
      );
    }
  }
}
