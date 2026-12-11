/**
 * Matching a GROUP of strums to the slots that asked for them, and describing
 * the group as a whole.
 *
 * The scorer's instant rule judges one strum the moment it is heard. That is
 * the least that can be known about it: one timestamp, uncertain by tens of
 * milliseconds, against a slot whose own position depends on a latency figure
 * that may be a guess. A bar holds several strums, and together they say
 * things no single one can — where the player sits against the beat as a
 * group, how evenly, and whether they are speeding up.
 *
 * Pure functions over plain numbers: no Web Audio, no React, no scorer state,
 * so scripts can run them on recorded material (scripts/bar-eval.ts).
 */

export interface GroupMatch {
  /** For each slot, the index of the onset credited to it, or -1. */
  onsetOf: number[];
  /** Indices of onsets credited to no slot. */
  extras: number[];
}

/**
 * The scorer's instant rule, restated without state: each onset, in the order
 * it arrives, takes the nearest still-free slot within that slot's tolerance.
 * Kept here so the two passes can be compared on identical input.
 */
export function matchInstant(
  onsets: readonly number[], slots: readonly number[], tol: readonly number[],
): GroupMatch {
  const onsetOf = slots.map(() => -1);
  const extras: number[] = [];
  onsets.forEach((t, i) => {
    let best = -1;
    let bestErr = Infinity;
    slots.forEach((s, j) => {
      const err = Math.abs(t - s);
      if (onsetOf[j] < 0 && err <= tol[j] && err < bestErr) {
        best = j;
        bestErr = err;
      }
    });
    if (best < 0) extras.push(i);
    else onsetOf[best] = i;
  });
  return { onsetOf, extras };
}

/**
 * The second opinion, taken once the whole group has been heard. Every
 * onset–slot pair inside tolerance is a candidate; the closest pairs are
 * settled first, so a stray sound near a slot cannot take it from the strum
 * that fits better. `lagS` moves every window later by that much — the
 * group's own position against the beat — so a player who is steadily late
 * is matched as steadily late rather than as a string of misses and extras.
 */
export function matchGroup(
  onsets: readonly number[], slots: readonly number[], tol: readonly number[], lagS = 0,
): GroupMatch {
  const pairs: { i: number; j: number; d: number }[] = [];
  onsets.forEach((t, i) => {
    slots.forEach((s, j) => {
      const d = Math.abs(t - (s + lagS));
      if (d <= tol[j]) pairs.push({ i, j, d });
    });
  });
  pairs.sort((a, b) => a.d - b.d);
  const onsetOf = slots.map(() => -1);
  const used = new Set<number>();
  for (const p of pairs) {
    if (onsetOf[p.j] >= 0 || used.has(p.i)) continue;
    onsetOf[p.j] = p.i;
    used.add(p.i);
  }
  return { onsetOf, extras: onsets.map((_, i) => i).filter((i) => !used.has(i)) };
}

/**
 * The lag at which the onsets best line up with the slots: the shift, within
 * ±maxLagS, that puts an onset near the most slots. Ties go to the smaller
 * shift, so nothing moves without evidence. `kernelS` is how near counts.
 *
 * A regular pattern looks the same shifted by a whole slot, so the caller
 * must keep maxLagS under half the shortest gap between slots.
 */
export function estimateLag(
  onsets: readonly number[], slots: readonly number[], maxLagS: number, kernelS = 0.04,
): { lagS: number; matched: number } {
  const candidates = [0];
  for (const t of onsets) {
    for (const s of slots) {
      if (Math.abs(t - s) <= maxLagS) candidates.push(t - s);
    }
  }
  let best = { lagS: 0, matched: -1, diffs: [] as number[] };
  for (const lag of candidates) {
    const diffs: number[] = [];
    for (const s of slots) {
      let nearest = Infinity;
      for (const t of onsets) {
        const d = t - s;
        if (Math.abs(d - lag) < Math.abs(nearest - lag)) nearest = d;
      }
      if (Math.abs(nearest - lag) <= kernelS) diffs.push(nearest);
    }
    if (diffs.length > best.matched || (diffs.length === best.matched && Math.abs(lag) < Math.abs(best.lagS))) {
      best = { lagS: lag, matched: diffs.length, diffs };
    }
  }
  return { lagS: best.diffs.length ? median(best.diffs) : 0, matched: Math.max(0, best.matched) };
}

export interface GroupStats {
  /** Strums the figures are drawn from. */
  n: number;
  /** Where the group sits against the beat: the median signed error, ms. Positive = late. */
  biasMs: number;
  /**
   * How evenly: the spread of the middle half of the strums, ms, scaled to
   * read like a standard deviation (interquartile range / 1.349).
   */
  spreadMs: number;
  /**
   * Speeding up or slowing down: the fitted change in error from the group's
   * first strum to its last, ms. Negative = each strum earlier than the one
   * before, i.e. rushing. Zero when there are too few strums to fit a line.
   */
  driftMs: number;
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** A quantile with linear interpolation between the two nearest values. */
export function quantile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const at = p * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}

/** Fewest strums a line is fitted through. Three points always "trend". */
export const DRIFT_MIN_STRUMS = 4;

/**
 * Bias, spread and drift of a group. Robust throughout: one mis-stamped
 * strum in a bar of eight must not move the bar. The drift is a Theil–Sen
 * slope (the median of the slopes between every pair of strums) for the same
 * reason — a least-squares line is dragged by a single outlier at either end.
 *
 * The spread is the interquartile range, not the median absolute deviation.
 * MAD is blind to exactly the bar it is wanted for: five strums 70 ms early
 * and three 70 ms late have a median of −70 and a MAD of ZERO, so the bar
 * read as "steadily early" (scripts/timing-eval.ts, the downs-early ups-late
 * case). The quartiles straddle the two groups and see it.
 */
export function groupStats(errorsMs: readonly number[], timesS: readonly number[]): GroupStats {
  const n = errorsMs.length;
  const biasMs = median(errorsMs);
  const spreadMs = (quantile(errorsMs, 0.75) - quantile(errorsMs, 0.25)) / 1.349;
  let driftMs = 0;
  if (n >= DRIFT_MIN_STRUMS) {
    const slopes: number[] = [];
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const dt = timesS[b] - timesS[a];
        if (dt > 1e-6) slopes.push((errorsMs[b] - errorsMs[a]) / dt);
      }
    }
    driftMs = median(slopes) * (Math.max(...timesS) - Math.min(...timesS));
  }
  return { n, biasMs, spreadMs, driftMs };
}
