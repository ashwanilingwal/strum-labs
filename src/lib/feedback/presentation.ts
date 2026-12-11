/**
 * How a scoring result should look on screen.
 *
 * This is the single seam between "what the microphone decided" and "what the
 * player sees". Colours, glyphs and wording for every verdict live here and
 * nowhere else, so restyling the feedback — or translating it, or swapping the
 * glyph set — never means touching the detector, the scorer or the lane.
 *
 * Pure data and pure functions: no React, no CSS imports.
 */

import {
  CLOSE_MS, TIGHT_MS,
  type BarKind, type BarVerdict, type Grade, type SessionStats, type SlotVerdict,
} from "../listen/scoring";
import { countLabels, type Pattern } from "../music/pattern";

export interface GradeVisual {
  label: string;
  /** Single character shown on the slot itself. */
  glyph: string;
  /** A CSS custom property reference, usable directly in inline styles. */
  color: string;
  /** Class from globals.css that draws the slot's ring and glow. */
  className: string;
  /** One short line explaining what the player should do about it. */
  coaching: string;
}

/**
 * Base labels, used where no single timing error applies — aggregate stats and
 * legends. Per-strum feedback uses `verdictVisual`, which knows the direction.
 */
export const GRADE_VISUALS: Record<Grade, GradeVisual> = {
  tight: {
    label: "On time", glyph: "\u2713", color: "var(--tight)", className: "verdict-tight",
    coaching: "Right on the beat.",
  },
  close: {
    label: "Nearly", glyph: "\u2022", color: "var(--close)", className: "verdict-close",
    coaching: "You're a little off \u2014 ease onto the click.",
  },
  loose: {
    label: "Out", glyph: "!", color: "var(--loose)", className: "verdict-loose",
    coaching: "Well off the beat \u2014 drop the tempo and groove with the click.",
  },
  missed: {
    label: "Missed", glyph: "\u2715", color: "var(--fg-dim)", className: "verdict-missed",
    coaching: "Nothing heard there. Keep the hand moving through it.",
  },
  extra: {
    label: "Extra", glyph: "+", color: "var(--extra)", className: "verdict-extra",
    coaching: "A strum the pattern didn't ask for.",
  },
};

/**
 * Per-strum feedback, in plain words.
 *
 * The grade alone cannot say which way to correct — direction lives in the
 * sign of the error — so the label is derived from both. The coaching says
 * "go slower / go faster" rather than the trade terms (rushing, dragging):
 * a beginner should not need a glossary to act on a verdict (asked for
 * explicitly, 2026-08-27).
 */
export function verdictVisual(grade: Grade, errorMs: number): GradeVisual {
  const base = GRADE_VISUALS[grade];
  if (grade !== "close" && grade !== "loose") return base;

  const early = errorMs < 0;
  return {
    ...base,
    glyph: early ? "\u00ab" : "\u00bb",
    label: grade === "close"
      ? (early ? "A touch early" : "A touch late")
      : (early ? "Too early" : "Too late"),
    coaching: grade === "close"
      ? (early
          ? "You're a little off — go a touch slower and let the click lead."
          : "You're a little off — go a touch faster to meet the click.")
      : (early
          ? "You're ahead of the beat — go slower and wait for the click."
          : "You're behind the beat — go faster, it has already landed."),
  };
}

export function gradeVisual(grade: Grade): GradeVisual {
  return GRADE_VISUALS[grade];
}

/** A strum that landed inside its window. Says nothing about early or late. */
const HEARD: GradeVisual = {
  label: "Heard", glyph: "\u2713", color: "var(--tight)", className: "verdict-tight",
  coaching: "That one landed. The bar will say how it sat.",
};

/**
 * The visual for ONE strum, chord check included.
 *
 * One strum may claim only what one strum can prove (decided 2026-11-30,
 * measured 2026-12-01): its timestamp is good to about ±50 ms, so it can say
 * "heard", "missed", or "clearly out" (past the nearly band), and nothing
 * finer. On real recordings with every strum truly on time, "on time" was the
 * right word for 73% of strums and "heard" for 81%; early/late on a strum
 * 60 ms out is close to a coin toss. Where the playing sat against the beat
 * is the bar's to say — see `barVisual`.
 *
 * A confidently wrong chord OUTRANKS good timing: a green tick used to mean
 * only "on the beat", and hitting the beat with the wrong chord still read
 * as success (called out explicitly, 2026-08-27). When the chord checker
 * abstains — below its confidence gate, or a muted chuck — the timing grade
 * stands alone, which is honest: silence, not a guess, in both directions.
 */
export function verdictVisualFor(v: SlotVerdict): GradeVisual {
  if (v.chordOk === false && v.grade !== "missed" && v.grade !== "extra") {
    return {
      label: "Wrong chord",
      glyph: "≠",
      color: "var(--extra)",
      className: "verdict-extra",
      coaching: "The timing landed, but that isn't the bar's chord — check your shape.",
    };
  }
  if (v.grade === "tight" || v.grade === "close") return HEARD;
  return verdictVisual(v.grade, v.errorMs);
}

/** Does this strum's own mark claim a direction? Only when clearly out. */
export function strumIsClearlyOut(v: SlotVerdict): boolean {
  return v.grade === "loose";
}

/** "12 ms early" / "bang on" / "40 ms late". */
export function timingPhrase(errorMs: number): string {
  const rounded = Math.round(errorMs);
  if (Math.abs(rounded) <= 8) return "bang on";
  return `${Math.abs(rounded)} ms ${rounded < 0 ? "early" : "late"}`;
}

/** Signed readout for compact displays: "+40", "-12", "0". */
export function signedMs(errorMs: number): string {
  const rounded = Math.round(errorMs);
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

/** Half-width of the timing meter, in ms. Errors beyond this pin to the edge. */
export const METER_RANGE_MS = 120;

/** Map a timing error onto 0..1 across the meter. 0.5 is dead on the beat. */
export function meterPosition(errorMs: number): number {
  const clamped = Math.max(-METER_RANGE_MS, Math.min(METER_RANGE_MS, errorMs));
  return (clamped / METER_RANGE_MS + 1) / 2;
}

/** Where the tight and close bands sit on the meter, as 0..1 fractions. */
export const METER_BANDS = {
  tight: { from: meterPosition(-TIGHT_MS), to: meterPosition(TIGHT_MS) },
  close: { from: meterPosition(-CLOSE_MS), to: meterPosition(CLOSE_MS) },
};

/**
 * The one line said about a single strum, or null when there is nothing one
 * strum can add — it landed in its window, and the bar speaks for the timing.
 * Chord and stroke mistakes are worth more than a timing number when they
 * happen, so they win.
 */
export function verdictHeadline(v: SlotVerdict, wantChord: string | null): string | null {
  if (v.grade === "extra") return "A strum the pattern didn't ask for";
  if (v.grade === "missed") return "Nothing heard there";
  if (v.chordOk === false && v.heardChord && wantChord) return `Heard ${v.heardChord}, wanted ${wantChord}`;
  if (v.strokeOk === false) return "Wrong way — check up vs down";
  return v.grade === "loose" ? timingPhrase(v.errorMs) : null;
}

// ---------------------------------------------------------------- per bar

export interface BarVisual {
  /** Full label, for the coaching line. */
  label: string;
  /** A word or two, for the badge on the bar itself. */
  short: string;
  glyph: string;
  color: string;
  /** What to do about it, in plain words. */
  coaching: string;
}

const BAR_VISUALS: Record<BarKind, BarVisual> = {
  locked: {
    label: "On the beat", short: "On the beat", glyph: "\u2713", color: "var(--tight)",
    coaching: "That bar sat right with the click.",
  },
  ahead: {
    label: "Ahead of the beat", short: "Ahead", glyph: "\u00ab", color: "var(--close)",
    coaching: "The whole bar came a little early — relax and let the click lead.",
  },
  behind: {
    label: "Behind the beat", short: "Behind", glyph: "\u00bb", color: "var(--close)",
    coaching: "The whole bar came a little late — lean in to meet the click.",
  },
  "speeding-up": {
    label: "Speeding up", short: "Speeding up", glyph: "\u23e9", color: "var(--close)",
    coaching: "Each strum came earlier than the one before — hold the same pace to the end of the bar.",
  },
  "slowing-down": {
    label: "Slowing down", short: "Slowing", glyph: "\u23ea", color: "var(--close)",
    coaching: "Each strum came later than the one before — keep the hand moving at one speed.",
  },
  uneven: {
    label: "Uneven", short: "Uneven", glyph: "\u2248", color: "var(--loose)",
    coaching: "Some early, some late — drop the tempo until the strums feel evenly spaced.",
  },
  "missed-strums": {
    label: "Strums missing", short: "Missing", glyph: "\u2715", color: "var(--fg-dim)",
    coaching: "Several strums weren't heard — keep the hand moving through every slot.",
  },
  "dropped-ups": {
    label: "Up-strums missing", short: "No ups", glyph: "\u2191", color: "var(--loose)",
    coaching: "The downs landed but the ups weren't heard — let the hand brush the strings on the way back up.",
  },
  "dropped-downs": {
    label: "Down-strums missing", short: "No downs", glyph: "\u2193", color: "var(--loose)",
    coaching: "The ups landed but the downs weren't heard — dig in on the way down.",
  },
  quiet: {
    label: "Nothing heard", short: "Silent", glyph: "\u00b7", color: "var(--fg-dim)",
    coaching: "No strums heard in that bar.",
  },
};

/**
 * How a bar's verdict looks and what it says. When the sound delay was
 * learned rather than measured (`relative`), a clean bar is "Steady", never
 * "On the beat": the app does not know where the beat was in the room.
 */
export function barVisual(b: BarVerdict): BarVisual {
  const base = BAR_VISUALS[b.kind];
  if (b.kind === "locked" && b.relative) {
    return { ...base, label: "Steady", short: "Steady", coaching: "Evenly spaced all the way through." };
  }
  return base;
}

/** The label for a kind of bar on its own — for the summary's tally. */
export function barKindLabel(kind: BarKind, relative: boolean): string {
  return kind === "locked" && relative ? "Steady" : BAR_VISUALS[kind].label;
}

/** "beat 3", "the & of 2" — with the bar when the pattern has more than one. */
export function slotName(pattern: Pattern, slot: number): string {
  const inBar = slot % pattern.slotsPerBar;
  const per = pattern.slotsPerBar / pattern.beatsPerBar;
  const beat = Math.floor(inBar / per) + 1;
  const sub = countLabels(pattern.slotsPerBar, pattern.beatsPerBar)[inBar];
  const where = inBar % per === 0 ? `beat ${beat}` : `the ${sub} of ${beat}`;
  return pattern.bars > 1 ? `${where} in bar ${Math.floor(slot / pattern.slotsPerBar) + 1}` : where;
}

/** Loops a slot must have been asked for before it is called a habit. */
const WEAK_SLOT_MIN_LOOPS = 3;

/**
 * The one slot of the pattern that went wrong most consistently across the
 * loops, or null when none stands out. A missed slot outranks a late one:
 * not playing it at all is the bigger thing to fix.
 */
export function weakSlot(stats: SessionStats, pattern: Pattern): string | null {
  let missedMost: { slot: number; missed: number; asked: number } | null = null;
  let leanMost: { slot: number; meanMs: number; hits: number } | null = null;
  for (const key of Object.keys(stats.slots)) {
    const slot = Number(key);
    const t = stats.slots[slot];
    const asked = t.hits + t.missed;
    if (asked < WEAK_SLOT_MIN_LOOPS) continue;
    if (t.missed / asked >= 0.5 && (!missedMost || t.missed / asked > missedMost.missed / missedMost.asked)) {
      missedMost = { slot, missed: t.missed, asked };
    }
    const meanMs = t.hits ? t.sumErrorMs / t.hits : 0;
    if (t.hits >= WEAK_SLOT_MIN_LOOPS && Math.abs(meanMs) > TIGHT_MS && (!leanMost || Math.abs(meanMs) > Math.abs(leanMost.meanMs))) {
      leanMost = { slot, meanMs, hits: t.hits };
    }
  }
  // Only worth naming if it is THIS slot and not the whole session.
  const sessionMissRate = stats.missed / Math.max(1, stats.hits + stats.missed);
  if (missedMost && missedMost.missed / missedMost.asked >= sessionMissRate + 0.25) {
    return `${capitalise(slotName(pattern, missedMost.slot))} went unheard in ${missedMost.missed} of ${missedMost.asked} loops.`;
  }
  if (leanMost && Math.abs(leanMost.meanMs - stats.meanErrorMs) > TIGHT_MS) {
    return `${capitalise(slotName(pattern, leanMost.slot))} ran ${leanMost.meanMs < 0 ? "early" : "late"} most loops, about ${Math.abs(Math.round(leanMost.meanMs))} ms.`;
  }
  return null;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
