/**
 * The app's own sounds: how many drum hits get counted as strums, and how
 * many real strums are lost keeping them out — measured as a PAIR.
 *
 *   npx tsx scripts/lab-own.ts <GuitarSet dir> [cache-name ...]
 *     cache-name: a lab cache for the same takes with the kit mixed in,
 *     e.g. kit-subtract (made by `OWN=subtract ROOMS=kit npx tsx scripts/lab.ts <dir>`)
 *
 * Counting onsets at drum times where no strum is annotated does not work:
 * 35% of those moments have an onset even with NO drums playing (muted
 * scratches and ghost strokes are real sounds the annotation leaves out). So
 * each take is compared with itself: the same recording heard in a quiet
 * room. An onset that appears only when the kit is mixed in was caused by
 * the kit; a strum heard in the quiet room and gone with the kit was lost
 * to it. Nothing else differs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLICK_WINDOW_S, HELD_OUT_PLAYERS, MATCH_S, loadTruths, shippedReject, type TakeAudio, type Truth } from "./lab";

const dir = process.argv[2];
const truths = loadTruths(dir);
const load = (name: string) => JSON.parse(readFileSync(join(dir, "cache", `lab-v2-${name}.json`), "utf8")) as Record<string, TakeAudio>;
const quiet = load("quiet");
const kit = load("kit");
const rows: [string, Record<string, TakeAudio>, boolean][] = [
  ["kit in the room, after-the-fact test (shipped)", kit, true],
  ["kit in the room, no protection at all", kit, false],
  ["HEADPHONES (kit silent in the room), shipped test", quiet, true],
  ...process.argv.slice(3).map((n) => [`kit in the room, ${n}`, load(n), false] as [string, Record<string, TakeAudio>, boolean]),
];
console.log(`${"".padEnd(52)}        real strums LOST to the kit        drum hits COUNTED as strums`);
console.log(`${"".padEnd(52)}        full (4+)   up-strums (2–3)        per 100 of the app's sounds`);
for (const [name, heard, reject] of rows) {
  for (const [group, keep] of [["tuning", (t: Truth) => !HELD_OUT_PLAYERS.has(t.player)], ["held out", (t: Truth) => HELD_OUT_PLAYERS.has(t.player)]] as [string, (t: Truth) => boolean][]) {
    const n = [0, 0];
    const lost = [0, 0];
    let sounds = 0;
    let induced = 0;
    for (const t of truths.filter(keep)) {
      const a = { ...heard[t.file], clicks: kit[t.file].clicks, drums: kit[t.file].drums };
      const kept = a.onsets.filter((o) => !(reject && shippedReject(o, a)));
      const base = quiet[t.file].onsets;
      for (const x of t.attacks) {
        if (x.midis.length < 2 || !base.some((h) => Math.abs(h.t - x.t) <= MATCH_S)) continue;
        const k = x.midis.length >= 4 ? 0 : 1;
        n[k] += 1;
        if (!kept.some((h) => Math.abs(h.t - x.t) <= MATCH_S)) lost[k] += 1;
      }
      const times = [...new Set([...a.clicks, ...a.drums])];
      sounds += times.length;
      for (const o of kept) {
        if (!times.some((c) => Math.abs(o.t - c) <= CLICK_WINDOW_S)) continue;
        if (!base.some((h) => Math.abs(h.t - o.t) <= MATCH_S)) induced += 1;
      }
    }
    const p = (i: number) => `${((100 * lost[i]) / n[i]).toFixed(1)}%`.padStart(6);
    console.log(`${name.padEnd(52)} ${group.padEnd(8)} ${p(0)}      ${p(1)}                ${((100 * induced) / sounds).toFixed(1).padStart(5)}`);
  }
}
