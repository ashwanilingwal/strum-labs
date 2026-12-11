/**
 * Turning detected onsets into a verdict per slot.
 *
 * The scorer holds the expectations for the current loop and matches each
 * incoming onset to the nearest one. Two details do most of the work:
 *
 * - **Latency.** An onset's timestamp is when the sound reached the worklet,
 *   which is after the microphone, the driver and the browser have each taken
 *   their cut. The metronome click has its own output latency going the other
 *   way. Both are constant, so they are one number: `offsetMs`. It is seeded
 *   from the AudioContext's reported latencies and can be nudged, and the
 *   scorer reports the *mean* error separately so a consistent bias is visible
 *   rather than being blamed on the player.
 *
 * - **Missing beats count.** Only scoring what you did hear flatters everyone.
 *   Slots whose window has closed with nothing matched are recorded as misses.
 *
 * - **Two levels.** Each strum gets an instant verdict; each bar, once its last
 *   slot has expired, gets a verdict of its own (`BarVerdict`). The bar is the
 *   more trustworthy of the two by a wide margin. On GuitarSet, with every
 *   strum truly on time, the instant verdict said "on time" for 73% of strums
 *   and wrongly "missed" for 17%; the bar said "on time" for 96% of bars, and
 *   its timing reading was within 19 ms nine times in ten against 50 ms for a
 *   single strum (scripts/bar-eval.ts, 2026-12-01). So the screens let one
 *   strum claim only what one strum can prove, and the bar does the coaching.
 */

import { chordById, chordIsSubset } from "../music/chords";
import { barOfSlot, chordAtSlot, isAudible, slotSeconds, type Pattern } from "../music/pattern";
import { estimateLag, groupStats, matchGroup, median } from "./align";
import { decideChord, type Onset } from "./detector";

export type Grade = "tight" | "close" | "loose" | "missed" | "extra";

/**
 * Widened 30/70 → 45/100 (2026-08-27). ±30 ms is session-drummer territory
 * and read as "way stricter" than it should for the beginners this app is
 * for; ±45 ms is still audibly together, and "close" now reaches 100 ms
 * before a strum is called properly out.
 */
export const TIGHT_MS = 45;
export const CLOSE_MS = 100;

/**
 * How long an expectation stays open past its match window. Onsets reach the
 * scorer ~180 ms after the attack — the detector holds each one until every
 * string of the strum is sounding before describing it (FINGERPRINT_LAG) —
 * so closing a slot at the window's edge would call the hit "missed" and the
 * late-arriving onset "extra". The only cost is missed-verdicts appearing a
 * beat later.
 */
const MATCH_GRACE_S = 0.22;

/**
 * How near a click an onset must land to be judged against it, and how much
 * body it must then have to be believed.
 *
 * The metronome plays through the speakers while the mic judges, lands
 * exactly on the beat, and therefore scores as PERFECT timing whenever it
 * gets through — the worst possible failure, because it rewards not playing.
 * The detector's spectral gate rejects most clicks, but the margin measured
 * against a synthetic click was thin (its low-band share reached 0.07
 * against a 0.08 gate), and a real speaker in a real room is not obliged to
 * stay on the safe side of that.
 *
 * So the app stops guessing about a sound it played itself: every click is
 * logged with its exact audio time, and an onset landing on one has to clear
 * a much higher bar for body than the general gate asks. A genuine strum on
 * the beat sails through — a strum's low-band share is several times this —
 * while the click cannot, no matter how it is coloured on the way back in.
 * The window is generous because the latency offset is only ever approximate.
 */
const CLICK_WINDOW_S = 0.05;
const CLICK_BODY_RISE = 1.12;
/**
 * The DRUMS used to get the same treatment — any onset on a logged drum hit
 * that lacked sustain or body was dropped as the kit. It is gone (2026-12-08).
 * On real strums it threw away 38–46% of them whenever the kit was on, on
 * speakers and on headphones alike, because a strum re-struck over its own
 * ring adds little body and a strum sharing its onset with a hi-hat has
 * little sustain (scripts/lab-own.ts). Synthetic strums in silence passed it
 * 12/12, which is why it looked fine. The kit is now kept out where it can
 * be: in the detector, before there is an onset to argue about
 * (OnsetDetector.learnOwnSound).
 */

/** How close to the app's own note an onset must be to be suspected bleed. */
const BLEED_WINDOW_S = 0.022;
/** How far above the quiet floor an onset must sit to be believed. */
const BLEED_MARGIN_DB = 5;
/** Onset levels kept for estimating that floor. */
const LEVEL_HISTORY = 24;

export interface SlotVerdict {
  slot: number;
  cycle: number;
  grade: Grade;
  /** Positive = late. Milliseconds. */
  errorMs: number;
  /** Did the direction match what the pattern asked for? null = not confident. */
  strokeOk: boolean | null;
  /** Did the chord match the bar's chord? null = not confident. */
  chordOk: boolean | null;
  heardChord: string | null;
  /**
   * Set when this replaces an earlier verdict for the same slot — the bar was
   * re-matched once the sound delay had been learned (see OffsetSource). The
   * screen corrects the mark in place and does not flash it as a new strum.
   */
  revised?: boolean;
}

export interface Expectation {
  slot: number;
  cycle: number;
  time: number;
  wantStroke: "down" | "up" | "mute";
  wantChord: string;
  matched: boolean;
  /** Its window closed with nothing heard. */
  missed: boolean;
  /** The strum credited to it, and what was made of that strum. */
  onset: Onset | null;
  errorMs: number | null;
  chordOk: boolean | null;
  strokeOk: boolean | null;
}

/**
 * Where the latency figure came from, because it decides what may be claimed.
 *
 * "measured" (the calibration clicks came back through the mic) and "manual"
 * (the player set or zeroed it) are trusted: early and late mean early and
 * late against the click. "guessed" is the device's own estimate — what is
 * left when the clicks never reach the mic, i.e. headphones — and Bluetooth
 * alone can be 150 ms out. Then early/late against the click is not knowable,
 * so the scorer LEARNS the delay from the playing itself (the lag at which
 * each bar's strums best fit its slots, pooled over the last four bars),
 * judges every strum against that, and the bar verdicts speak only of
 * steadiness. On GuitarSet with the delay wrong by 150 ms, passages with room
 * to tell (320 ms or more between strums) went from 70% of strums matched to
 * 95%, the delay found to within 11 ms (scripts/bar-eval.ts).
 */
export type OffsetSource = "measured" | "manual" | "guessed";

export type BarKind =
  | "locked" | "ahead" | "behind" | "speeding-up" | "slowing-down" | "uneven"
  | "missed-strums" | "dropped-ups" | "dropped-downs" | "quiet";

/** One bar, described as a whole once its last slot has expired. */
export interface BarVerdict {
  bar: number;
  cycle: number;
  expected: number;
  hits: number;
  missed: number;
  extra: number;
  /** Where the bar sat against the beat: median signed error, ms. Positive = late. */
  biasMs: number;
  /** How evenly it was played: robust spread, ms. */
  spreadMs: number;
  /** Change in error from first strum to last, ms. Negative = speeding up. */
  driftMs: number;
  kind: BarKind;
  /** The bar's chord on all its strums' evidence. null = not sure either way. */
  chordOk: boolean | null;
  heardChord: string | null;
  /** True when the delay was learned, not measured: steadiness only, no early/late. */
  relative: boolean;
}

/**
 * Thresholds for the bar verdict, read off GuitarSet (scripts/bar-eval.ts,
 * 2026-12-01) as the level steady playing rarely reaches by measurement noise
 * alone.
 *
 * Drift: with none injected, the fitted drift exceeded 60 ms in 3.3% of bars,
 * while a real 100 ms drift across a bar was caught 85% of the time. At 40 ms
 * it catches more (92%) but cries wolf on 7% of steady bars, and coaching
 * that is wrong one bar in fourteen is worse than coaching that is quiet.
 * Only fitted through six or more strums — that is what was measured.
 *
 * Unevenness: the spread inside a truly steady bar exceeded 55 ms in 1.3% of
 * bars (2.6% in slow passages, 2.1% on the held-out players); at 45 ms it
 * was 2.6% / 4.8%. So 55 ms is the player, not the microphone.
 */
export const BAR_DRIFT_MS = 60;
export const BAR_DRIFT_MIN_HITS = 6;
export const BAR_UNEVEN_MS = 55;
/** Strums a spread is worth computing from. */
const BAR_SPREAD_MIN_HITS = 4;

/**
 * How far a whole bar may sit from the beat and still be "on" it: the
 * on-time band, but never more than a quarter of a slot — at fast sixteenths
 * 45 ms is nearly half the distance to the next slot. A bar's median is
 * precise enough to hold to that (within 19 ms nine times in ten); a single
 * strum's reading is not, which is why the per-strum bands stay as they are.
 */
export function barBiasBandMs(slotS: number): number {
  return Math.min(TIGHT_MS, slotS * 250);
}

/** The furthest a learned delay may sit from the guess, seconds. */
const MAX_LEARN_LAG_S = 0.25;
/** Bars whose delay estimates are pooled. */
const LAG_MEMORY_BARS = 4;

export interface SlotTotals {
  hits: number;
  missed: number;
  /** Sum of signed errors over the hits, ms — divide by hits for the slot's lean. */
  sumErrorMs: number;
}

export interface SessionStats {
  hits: number;
  missed: number;
  extra: number;
  tight: number;
  /** Hits that landed ahead of the beat, past TIGHT_MS. */
  early: number;
  /** Hits that landed behind the beat, past TIGHT_MS. */
  late: number;
  /** Mean signed error in ms across matched hits. A steady bias shows up here. */
  meanErrorMs: number;
  /** Spread of the errors. This is the number that actually improves. */
  spreadMs: number;
  accuracy: number;
  chordChecked: number;
  chordRight: number;
  strokeChecked: number;
  strokeRight: number;
  /** Totals per slot of the pattern, across every loop — which slot is the weak one. */
  slots: Record<number, SlotTotals>;
  /** How many bars got each verdict. */
  bars: Partial<Record<BarKind, number>>;
}

export function estimateOffsetMs(ctx: AudioContext | null): number {
  if (!ctx) return 0;
  const base = (ctx.baseLatency ?? 0) * 1000;
  const out = ((ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0) * 1000;
  return Math.round(base + out);
}

/**
 * The two chord gates. Saying "wrong chord" needs far more evidence than
 * saying "right chord", because the two verdicts start from different odds:
 * the player is TRYING to play the wanted chord, so a guess that agrees with
 * it is corroborated by the pattern before the audio says anything, while a
 * guess that disagrees contradicts it and has only the audio to stand on.
 *
 * Accuse at 0.55: on the synthetic sets no clean-strum misidentification
 * clears it (scripts/chord-match-eval.ts). Confirm at 0.3: on the hard set
 * (uneven strings through a laptop mic) that turns 10–15 more points of
 * correctly played chords from silence into a tick, and the recorded E minor
 * (confidence 0.32, scripts/wav-eval.ts) gets its tick too. The cost is a
 * near-miss fingering — Cmaj7 for C — occasionally being passed, which for a
 * practice game is the right way round to be wrong.
 *
 * An accusation also waits for the tuning estimate to settle (Onset.
 * tuningSettled): the first strums of a session can be read on the wrong
 * grid, and a chord read a third of a semitone off is a confident wrong one.
 */
export const CHORD_ACCUSE_CONFIDENCE = 0.55;
export const CHORD_CONFIRM_CONFIDENCE = 0.3;

function heardWithin(heard: string | null, wanted: string): boolean {
  const h = heard ? chordById(heard) : undefined;
  const w = chordById(wanted);
  return !!h && !!w && chordIsSubset(h, w);
}

/**
 * How much each of the last strums counts, newest first. The newest has half
 * the say, so one wrong strum in a run of right ones is not ticked on the
 * strength of its neighbours — it just goes unjudged.
 */
const POOL_WEIGHTS = [0.5, 0.3, 0.2];

/**
 * Evidence pooled across consecutive strums that wanted the same chord.
 *
 * One strum is a 130 ms look at six strings whose partials interfere
 * differently every time: the same correctly held G scored a margin of 0.15,
 * 0.03, 0.15 and 0.05 on four successive strums. A pattern asks for the same
 * chord several times running, so the scores of the last few such strums are
 * averaged before deciding. On the hard set that ticks about three more
 * correctly played chords in a hundred and removes the last false "wrong
 * chord" (scripts/chord-match-eval.ts). The pool empties whenever the wanted
 * chord changes, so a change is always judged on its own strums.
 */
/** Chord scores averaged over several strums. `weights` pairs with `rankings`, in order. */
export function poolRankings(
  rankings: readonly Onset["chordRanking"][], weights: readonly number[],
): Onset["chordRanking"] {
  const total = weights.slice(0, rankings.length).reduce((a, b) => a + b, 0) || 1;
  const sums = new Map<string, number>();
  rankings.forEach((r, i) => {
    const w = weights[i] / total;
    for (const { id, score } of r) sums.set(id, (sums.get(id) ?? 0) + w * score);
  });
  return [...sums].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}

export class ChordPool {
  private want: string | null = null;
  private recent: Onset["chordRanking"][] = [];

  reset() {
    this.want = null;
    this.recent = [];
  }

  add(want: string, ranking: Onset["chordRanking"]): { guess: string | null; confidence: number } {
    if (want !== this.want) {
      this.want = want;
      this.recent = [];
    }
    this.recent.unshift(ranking);
    if (this.recent.length > POOL_WEIGHTS.length) this.recent.pop();

    const { best, confidence } = decideChord(poolRankings(this.recent, POOL_WEIGHTS));
    return { guess: best?.id ?? null, confidence };
  }
}

interface OpenBar {
  bar: number;
  cycle: number;
  wantChord: string;
  /** Audio time of the bar's first grid slot, and of the slot after its last. */
  start: number;
  end: number;
  /** When its last possible slot has expired and the bar can be described. */
  closeAt: number;
  entries: Expectation[];
  /** Strums heard inside the bar that no slot asked for. */
  extras: number;
}

function cloneStats(s: SessionStats): SessionStats {
  const slots: Record<number, SlotTotals> = {};
  for (const k of Object.keys(s.slots)) slots[Number(k)] = { ...s.slots[Number(k)] };
  return { ...s, slots, bars: { ...s.bars } };
}

/** Add one settled slot to a running total. A slot still waiting adds nothing. */
function tally(s: SessionStats, errors: number[], e: Expectation) {
  const slot = (s.slots[e.slot] ??= { hits: 0, missed: 0, sumErrorMs: 0 });
  if (e.errorMs === null) {
    if (e.missed) {
      s.missed += 1;
      slot.missed += 1;
    }
    return;
  }
  s.hits += 1;
  slot.hits += 1;
  slot.sumErrorMs += e.errorMs;
  errors.push(e.errorMs);
  if (Math.abs(e.errorMs) <= TIGHT_MS) s.tight += 1;
  else if (e.errorMs < 0) s.early += 1;
  else s.late += 1;
  if (e.chordOk !== null) {
    s.chordChecked += 1;
    if (e.chordOk) s.chordRight += 1;
  }
  if (e.strokeOk !== null) {
    s.strokeChecked += 1;
    if (e.strokeOk) s.strokeRight += 1;
  }
}

function gradeOf(errorMs: number): Grade {
  const abs = Math.abs(errorMs);
  return abs <= TIGHT_MS ? "tight" : abs <= CLOSE_MS ? "close" : "loose";
}

export class Scorer {
  private expectations: Expectation[] = [];
  private verdicts: SlotVerdict[] = [];
  private stats: SessionStats = emptyStats();
  private chordPool = new ChordPool();

  /**
   * Bars still being played. The session totals are the closed bars' totals
   * plus whatever these hold so far, rebuilt on every verdict — so a bar that
   * is re-matched at its close (see `relearn`) replaces its own first count
   * instead of being added to it.
   */
  private open: OpenBar[] = [];
  private closed: SessionStats = emptyStats();
  private closedErrors: number[] = [];
  private extraCount = 0;

  /** Believed onsets of the last few seconds, by time less `offsetMs` only. */
  private recentOnsets: { t: number; onset: Onset }[] = [];
  /** See OffsetSource. */
  public offsetSource: OffsetSource = "measured";
  /** The delay learned from the playing, on top of `offsetMs`. Zero unless guessed. */
  private learnedMs = 0;
  private lagHistory: number[] = [];

  /** Recent onset levels, used to estimate what the bleed floor sounds like. */
  private levels: number[] = [];
  /** Set by the caller: is the app's own guitar actually audible right now? */
  public guitarAudible = false;
  public duckMode: "mute" | "subtract" | "off" = "mute";
  /**
   * Audio times of clicks the app has played, newest last. Injected as a
   * plain array rather than an engine reference so this module stays free of
   * Web Audio and testable with synthetic input.
   */
  public clickTimes: readonly number[] = [];
  /**
   * Set when the app's sounds cannot be mistaken for strums any more: the
   * detector has learned them and masks them out, or they never reach the
   * microphone at all (headphones). The click test below is then skipped —
   * it costs 3–6% of real strums and there is nothing left for it to catch.
   */
  public ownSoundsHandled = false;

  constructor(
    private pattern: Pattern,
    private bpm: number,
    /** Milliseconds to subtract from every onset before comparing. */
    public offsetMs: number,
    private onVerdict: (v: SlotVerdict, stats: SessionStats) => void,
    private onBar?: (b: BarVerdict, stats: SessionStats) => void,
  ) {}

  /** Set the latency figure and say where it came from. Forgets anything learned on top of the old one. */
  setOffset(ms: number, source: OffsetSource) {
    this.offsetMs = ms;
    this.offsetSource = source;
    this.learnedMs = 0;
    this.lagHistory = [];
  }

  /** Steadiness only — the delay is learned, not measured. */
  get relative(): boolean {
    return this.offsetSource === "guessed";
  }

  /** What the scorer is subtracting in all, ms: the figure it was given plus what it learned. */
  get effectiveOffsetMs(): number {
    return this.offsetMs + this.learnedMs;
  }

  /**
   * Is this onset probably the app hearing its own playback?
   *
   * Only asked in "subtract" mode. Two conditions must both hold: the onset
   * lands almost exactly where the app played a note, and it is no louder than
   * the quiet end of what we have been hearing. Bleed through a speaker is
   * consistent and quiet; a guitar in the room is markedly louder.
   *
   * This cannot be perfect. A quiet, perfectly-timed strum looks exactly like
   * bleed, and will occasionally be dropped — which is why muting is the
   * default and this is opt-in.
   */
  private looksLikeBleed(onset: Onset, t: number): boolean {
    if (this.duckMode !== "subtract" || !this.guitarAudible) return false;

    const coincides = this.expectations.some((e) => Math.abs(t - e.time) <= BLEED_WINDOW_S);
    if (!coincides) return false;

    this.levels.push(onset.levelDb);
    if (this.levels.length > LEVEL_HISTORY) this.levels.shift();
    if (this.levels.length < 6) return false;

    // The 25th percentile approximates "the quiet ones", i.e. the bleed.
    const sorted = [...this.levels].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.25)];
    return onset.levelDb < floor + BLEED_MARGIN_DB;
  }

  get tolerance(): number {
    // Never let the match window exceed half a slot, or a strum can be
    // credited to the wrong slot entirely at fast tempos.
    return Math.min(0.14, (slotSeconds(this.pattern, this.bpm) / 2) * 0.95);
  }

  update(pattern: Pattern, bpm: number) {
    this.pattern = pattern;
    this.bpm = bpm;
  }

  /** A new run. The learned delay is kept: it belongs to the device, not the take. */
  reset() {
    this.chordPool.reset();
    this.expectations = [];
    this.levels = [];
    this.verdicts = [];
    this.open = [];
    this.closed = emptyStats();
    this.closedErrors = [];
    this.extraCount = 0;
    this.recentOnsets = [];
    this.stats = emptyStats();
  }

  get results(): SlotVerdict[] {
    return this.verdicts;
  }

  get summary(): SessionStats {
    return this.stats;
  }

  /** Called by the transport for every slot it schedules. */
  expect(slot: number, cycle: number, time: number) {
    const stroke = this.pattern.strokes[slot];
    if (!isAudible(stroke)) return;
    const e: Expectation = {
      slot,
      cycle,
      time,
      wantStroke: stroke === "X" ? "mute" : stroke === "D" ? "down" : "up",
      wantChord: chordAtSlot(this.pattern, slot),
      matched: false,
      missed: false,
      onset: null,
      errorMs: null,
      chordOk: null,
      strokeOk: null,
    };
    this.expectations.push(e);

    const bar = barOfSlot(this.pattern, slot);
    const slotS = slotSeconds(this.pattern, this.bpm);
    const start = time - (slot - bar * this.pattern.slotsPerBar) * slotS;
    const end = start + this.pattern.slotsPerBar * slotS;
    let b = this.open.find((o) => o.bar === bar && o.cycle === cycle);
    if (!b) {
      b = { bar, cycle, wantChord: e.wantChord, start, end, closeAt: 0, entries: [], extras: 0 };
      this.open.push(b);
    }
    // A learned delay can put the last strum of the bar a long way past its
    // slot the first time round; wait for it.
    const wait = this.tolerance + MATCH_GRACE_S + (this.relative ? MAX_LEARN_LAG_S : 0);
    b.closeAt = Math.max(b.closeAt, end - slotS + wait);
    b.entries.push(e);
  }

  /**
   * Is this onset the app's own metronome coming back through the mic?
   * See CLICK_WINDOW_S — a click we scheduled, and no guitar body in it.
   */
  private looksLikeClick(onset: Onset, t: number): boolean {
    if (this.ownSoundsHandled || onset.bodyRise >= CLICK_BODY_RISE) return false;
    for (const c of this.clickTimes) {
      if (Math.abs(t - c) <= CLICK_WINDOW_S) return true;
    }
    return false;
  }

  /** The open bar whose stretch of time holds t — for crediting an extra to a bar. */
  private barAt(t: number): OpenBar | undefined {
    const half = slotSeconds(this.pattern, this.bpm) / 2;
    return this.open.find((b) => t >= b.start - half && t < b.end - half);
  }

  private strokeCheck(e: Expectation, onset: Onset): boolean | null {
    return e.wantStroke === "mute" || onset.strokeConfidence < 0.4 ? null : onset.stroke === e.wantStroke;
  }

  /** Called for every detected attack. */
  hear(onset: Onset) {
    const raw = onset.time - this.offsetMs / 1000;
    const t = raw - this.learnedMs / 1000;

    // Dropped silently: it is neither a hit nor an extra, because we do not
    // believe the player made it. The slot stays open and can still be missed.
    if (this.looksLikeBleed(onset, t)) return;
    if (this.looksLikeClick(onset, t)) return;

    this.recentOnsets.push({ t: raw, onset });
    while (this.recentOnsets.length && this.recentOnsets[0].t < raw - 12) this.recentOnsets.shift();

    let best: Expectation | null = null;
    let bestErr = Infinity;
    for (const e of this.expectations) {
      if (e.matched) continue;
      const err = t - e.time;
      if (Math.abs(err) < Math.abs(bestErr) && Math.abs(err) <= this.tolerance) {
        best = e;
        bestErr = err;
      }
    }

    if (!best) {
      this.extraCount += 1;
      const b = this.barAt(t);
      if (b) b.extras += 1;
      this.recompute();
      this.emit({
        slot: -1, cycle: -1, grade: "extra", errorMs: 0,
        strokeOk: null, chordOk: null, heardChord: onset.chordGuess,
      });
      return;
    }

    const errorMs = bestErr * 1000;

    // A muted chuck has no pitch worth matching, and direction on a chuck is
    // not meaningful either — so those checks are skipped rather than failed.
    // A heard chord whose notes all belong to the wanted one (D5 for D, G5
    // for G) is the wanted chord with a weak or muted third, not a wrong
    // chord — that is what a real strum with a soft third reads as.
    // Judged on the pooled evidence of this strum and the last couple that
    // wanted the same chord — see ChordPool.
    const heard = best.wantStroke === "mute"
      ? { guess: onset.chordGuess, confidence: 0 }
      : this.chordPool.add(best.wantChord, onset.chordRanking);
    const agrees = heard.guess === best.wantChord || heardWithin(heard.guess, best.wantChord);

    best.matched = true;
    best.onset = onset;
    best.errorMs = errorMs;
    best.chordOk =
      best.wantStroke === "mute"
        ? null
        : agrees
          ? (heard.confidence >= CHORD_CONFIRM_CONFIDENCE ? true : null)
          : (heard.confidence >= CHORD_ACCUSE_CONFIDENCE && onset.tuningSettled ? false : null);
    best.strokeOk = this.strokeCheck(best, onset);
    this.recompute();

    this.emit({
      slot: best.slot, cycle: best.cycle, grade: gradeOf(errorMs), errorMs,
      strokeOk: best.strokeOk, chordOk: best.chordOk, heardChord: heard.guess,
    });
  }

  /**
   * Close out expectations whose window has passed, then any bar whose last
   * slot has. Driven from the ui loop with the current audio time.
   */
  sweep(now: number) {
    const cutoff = now - this.tolerance - MATCH_GRACE_S;
    const remaining: Expectation[] = [];
    for (const e of this.expectations) {
      if (e.time >= cutoff) {
        remaining.push(e);
        continue;
      }
      if (!e.matched) {
        e.missed = true;
        this.recompute();
        this.emit({
          slot: e.slot, cycle: e.cycle, grade: "missed", errorMs: 0,
          strokeOk: null, chordOk: null, heardChord: null,
        });
      }
    }
    this.expectations = remaining;

    const due = this.open.filter((b) => now > b.closeAt && b.entries.every((e) => e.matched || e.missed));
    if (!due.length) return;
    this.open = this.open.filter((b) => !due.includes(b));
    for (const b of due) this.closeBar(b);
  }

  private closeBar(b: OpenBar) {
    if (this.relative) this.relearn(b);
    const verdict = this.describe(b);
    for (const e of b.entries) tally(this.closed, this.closedErrors, e);
    this.closed.bars[verdict.kind] = (this.closed.bars[verdict.kind] ?? 0) + 1;
    this.recompute();
    this.onBar?.(verdict, this.stats);
  }

  /**
   * The delay is a guess (see OffsetSource): find where this bar's strums
   * actually sit, pool that with the last few bars, and re-match the bar
   * against the result. Everything is recomputed from the raw onset times, so
   * it does not matter which delay each strum was first judged with.
   */
  private relearn(b: OpenBar) {
    const slots = b.entries.map((e) => e.time);
    if (slots.length < 2) return;
    let minGap = Infinity;
    for (let j = 1; j < slots.length; j++) minGap = Math.min(minGap, slots[j] - slots[j - 1]);
    // Under half the shortest gap: a regular pattern looks the same one slot along.
    const maxLag = Math.min(MAX_LEARN_LAG_S, minGap * 0.45);
    const tol = this.tolerance;
    const half = slotSeconds(this.pattern, this.bpm) / 2;
    const before = this.learnedMs / 1000;
    const near = this.recentOnsets.filter(
      (o) => o.t - before >= b.start - half - maxLag && o.t - before < b.end + maxLag,
    );

    const found = estimateLag(near.map((o) => o.t - before), slots, maxLag);
    if (found.matched >= Math.max(2, Math.ceil(slots.length / 2))) {
      this.lagHistory.push(this.learnedMs + found.lagS * 1000);
      if (this.lagHistory.length > LAG_MEMORY_BARS) this.lagHistory.shift();
      this.learnedMs = median(this.lagHistory);
    }

    const times = near.map((o) => o.t - this.learnedMs / 1000);
    const m = matchGroup(times, slots, slots.map(() => tol));
    b.entries.forEach((e, j) => {
      const i = m.onsetOf[j];
      const onset = i < 0 ? null : near[i].onset;
      const errorMs = i < 0 ? null : (times[i] - e.time) * 1000;
      const same = onset === e.onset && (errorMs === null || e.errorMs === null || Math.abs(errorMs - e.errorMs) <= 1);
      if (same) return;
      if (onset !== e.onset) {
        // A different strum: its direction can be read afresh, its chord was
        // never put to the pool, so it goes unjudged rather than guessed.
        e.chordOk = null;
        e.strokeOk = onset ? this.strokeCheck(e, onset) : null;
      }
      e.onset = onset;
      e.errorMs = errorMs;
      e.matched = onset !== null;
      e.missed = onset === null;
      this.emit({
        slot: e.slot, cycle: e.cycle, grade: errorMs === null ? "missed" : gradeOf(errorMs),
        errorMs: errorMs ?? 0, strokeOk: e.strokeOk, chordOk: e.chordOk,
        heardChord: onset?.chordGuess ?? null, revised: true,
      });
    });
    const extras = m.extras.filter((i) => times[i] >= b.start - half && times[i] < b.end - half).length;
    this.extraCount = Math.max(0, this.extraCount + extras - b.extras);
    b.extras = extras;
  }

  /** One bar as a whole. See BarVerdict and the thresholds above it. */
  private describe(b: OpenBar): BarVerdict {
    const hits = b.entries.filter((e) => e.errorMs !== null);
    const g = groupStats(hits.map((e) => e.errorMs!), hits.map((e) => e.time));
    const expected = b.entries.length;
    const missed = expected - hits.length;

    const of = (want: "up" | "down") => {
      const asked = b.entries.filter((e) => e.wantStroke === want);
      return { asked: asked.length, heard: asked.filter((e) => e.errorMs !== null).length };
    };
    const ups = of("up");
    const downs = of("down");
    // One kind of stroke all but absent while the other mostly landed.
    const dropped = (gone: typeof ups, kept: typeof ups) =>
      gone.asked >= 2 && gone.heard <= Math.floor(gone.asked * 0.25) &&
      kept.asked >= 1 && kept.heard >= kept.asked * 0.75;

    const band = barBiasBandMs(slotSeconds(this.pattern, this.bpm));
    let kind: BarKind;
    if (!hits.length) kind = "quiet";
    else if (dropped(ups, downs)) kind = "dropped-ups";
    else if (dropped(downs, ups)) kind = "dropped-downs";
    else if (missed >= Math.max(2, Math.ceil(expected * 0.4))) kind = "missed-strums";
    else if (hits.length >= BAR_DRIFT_MIN_HITS && Math.abs(g.driftMs) >= BAR_DRIFT_MS) {
      kind = g.driftMs < 0 ? "speeding-up" : "slowing-down";
    } else if (hits.length >= BAR_SPREAD_MIN_HITS && g.spreadMs > BAR_UNEVEN_MS) {
      // Before the bias: "the whole bar sat early" is false of a bar that is
      // half early and half late, whatever its median says.
      kind = "uneven";
    } else if (!this.relative && Math.abs(g.biasMs) > band) kind = g.biasMs < 0 ? "ahead" : "behind";
    else if (hits.length < BAR_SPREAD_MIN_HITS && hits.some((e) => Math.abs(e.errorMs! - g.biasMs) > CLOSE_MS)) {
      kind = "uneven";
    } else kind = "locked";

    // The chord, on every strum of the bar at once. The pooled scores decide
    // WHICH chord was heard; a tick needs either the pool's own confidence or
    // one strum that was sure by itself, a cross needs the pool's. Against a
    // majority vote of the strum verdicts (what the lane used to do), on
    // GuitarSet that ticked as many correct bars (69.5% against 70.4%) and
    // crossed a third as many wrongly (0.7% against 2.3%; held-out players
    // 0.0% against 1.4%) — scripts/guitarset-tune.ts, MODE=pool.
    const pitched = hits.filter((e) => e.wantStroke !== "mute" && e.onset);
    let chordOk: boolean | null = null;
    let heardChord: string | null = null;
    if (pitched.length) {
      const rankings = pitched.map((e) => e.onset!.chordRanking);
      const { best, confidence } = decideChord(poolRankings(rankings, rankings.map(() => 1)));
      heardChord = best?.id ?? null;
      const agrees = heardChord === b.wantChord || heardWithin(heardChord, b.wantChord);
      const settled = pitched[pitched.length - 1].onset!.tuningSettled;
      chordOk = agrees
        ? (confidence >= CHORD_CONFIRM_CONFIDENCE || pitched.some((e) => e.chordOk === true) ? true : null)
        : (confidence >= CHORD_ACCUSE_CONFIDENCE && settled ? false : null);
    }

    return {
      bar: b.bar, cycle: b.cycle, expected, hits: hits.length, missed, extra: b.extras,
      biasMs: g.biasMs, spreadMs: g.spreadMs, driftMs: g.driftMs,
      kind, chordOk, heardChord, relative: this.relative,
    };
  }

  /** Closed bars plus the bars in play. A fresh object each time, safe to hand out. */
  private recompute() {
    const s = cloneStats(this.closed);
    const errors = [...this.closedErrors];
    for (const b of this.open) {
      for (const e of b.entries) tally(s, errors, e);
    }
    s.extra = this.extraCount;
    const n = errors.length;
    const mean = n ? errors.reduce((a, b) => a + b, 0) / n : 0;
    const variance = n ? errors.reduce((a, b) => a + (b - mean) ** 2, 0) / n : 0;
    s.meanErrorMs = mean;
    s.spreadMs = Math.sqrt(variance);
    const attempted = s.hits + s.missed;
    s.accuracy = attempted ? s.tight / attempted : 0;
    this.stats = s;
  }

  private emit(v: SlotVerdict) {
    this.verdicts.push(v);
    if (this.verdicts.length > 256) this.verdicts.shift();
    this.onVerdict(v, this.stats);
  }
}

export function emptyStats(): SessionStats {
  return {
    hits: 0, missed: 0, extra: 0, tight: 0, early: 0, late: 0,
    meanErrorMs: 0, spreadMs: 0, accuracy: 0,
    chordChecked: 0, chordRight: 0, strokeChecked: 0, strokeRight: 0,
    slots: {}, bars: {},
  };
}

export function gradeLabel(g: Grade): string {
  return { tight: "Tight", close: "Close", loose: "Loose", missed: "Missed", extra: "Extra" }[g];
}
