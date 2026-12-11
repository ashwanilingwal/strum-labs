"use client";

import type { BarVerdict, SlotVerdict } from "@/lib/listen/scoring";
import type { RecentHit } from "@/hooks/useStrumEngine";
import {
  barVisual, gradeVisual, METER_BANDS, meterPosition, verdictHeadline, verdictVisualFor,
} from "@/lib/feedback/presentation";

/**
 * The live "did that land?" readout.
 *
 * Three things are shown at once because they answer different questions:
 *
 *  - The big glyph answers "did that one land?", and flashes on every strum so
 *    it reads from across the room while you are looking at your hands. It
 *    says heard, missed or clearly out — nothing finer; one strum cannot.
 *  - The line under it answers "how did that bar go?", once per bar: on the
 *    beat, ahead, behind, speeding up, uneven. This is the coaching.
 *  - The meter answers "am I drifting?", by keeping the last dozen strums on
 *    screen as a scatter. A single number cannot show that you are consistently
 *    rushing; a cluster sitting left of centre can.
 *
 * The mean marker is drawn separately from the scatter on purpose: a tight
 * cluster in the wrong place is a latency setting to fix, while a wide spread
 * around the centre is actually a playing problem.
 */

export function LiveFeedback({
  lastVerdict, lastBar, relative = false, verdictSeq, recent, wantChord, meanErrorMs, hits,
}: {
  lastVerdict: SlotVerdict | null;
  /** The bar that most recently finished. */
  lastBar: BarVerdict | null;
  /** The sound delay was learned, not measured: the meter shows evenness only. */
  relative?: boolean;
  verdictSeq: number;
  recent: RecentHit[];
  wantChord: string | null;
  meanErrorMs: number;
  hits: number;
}) {
  const visual = lastVerdict ? verdictVisualFor(lastVerdict) : null;
  const bar = lastBar && lastBar.kind !== "quiet" ? barVisual(lastBar) : null;
  const hasNeedle =
    lastVerdict !== null && lastVerdict.grade !== "missed" && lastVerdict.grade !== "extra";

  return (
    <div className="panel flex items-center gap-3 p-3">
      <div
        // Re-keying on the counter restarts the CSS animation for every strum,
        // including two identical verdicts in a row.
        key={verdictSeq}
        className={`verdict-orb ${lastVerdict ? "verdict-orb-flash" : ""}`}
        style={{
          color: visual?.color ?? "var(--fg-dim)",
          borderColor: visual?.color ?? "rgba(255,255,255,.18)",
        }}
        aria-live="polite"
        aria-label={visual ? visual.label : "Waiting for a strum"}
      >
        {visual?.glyph ?? "·"}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span
            className="font-display text-sm font-black uppercase tracking-[0.18em]"
            style={{ color: visual?.color ?? "var(--fg-dim)" }}
          >
            {visual?.label ?? "Listening"}
          </span>
          <span className="truncate text-xs text-fg-muted">
            {lastVerdict ? verdictHeadline(lastVerdict, wantChord) : "Play something"}
          </span>
        </div>

        {/* Holds two lines whether or not there is a bar to describe, so the
            meter below never jumps when the first verdict arrives. */}
        <p className="mt-1 min-h-[2.25rem] text-xs leading-snug text-fg-muted" aria-live="polite">
          {bar ? (
            <>
              <span key={`${lastBar!.cycle}-${lastBar!.bar}`} className="font-bold" style={{ color: bar.color }}>
                Bar {lastBar!.bar + 1}: {bar.label}.
              </span>{" "}
              {bar.coaching}
            </>
          ) : (
            "The first full bar gets a verdict of its own."
          )}
        </p>

        <div className="mt-2">
          <div className="timing-meter">
            <div
              className="timing-band"
              style={{
                left: `${METER_BANDS.close.from * 100}%`,
                right: `${(1 - METER_BANDS.close.to) * 100}%`,
                background: "rgba(255,181,69,.22)",
              }}
            />
            <div
              className="timing-band"
              style={{
                left: `${METER_BANDS.tight.from * 100}%`,
                right: `${(1 - METER_BANDS.tight.to) * 100}%`,
                background: "rgba(198,255,74,.28)",
              }}
            />
            <div className="timing-centre" />

            {recent.map((hit, i) => {
              const age = recent.length - i;
              return (
                <span
                  key={`${i}-${hit.errorMs.toFixed(1)}`}
                  className="timing-dot"
                  style={{
                    left: `${meterPosition(hit.errorMs) * 100}%`,
                    background: gradeVisual(hit.grade).color,
                    opacity: Math.max(0.18, 1 - age * 0.07),
                  }}
                />
              );
            })}

            {hits >= 4 ? (
              <span
                className="timing-mean"
                style={{ left: `${meterPosition(meanErrorMs) * 100}%` }}
                title="Your average"
              />
            ) : null}

            {hasNeedle ? (
              <span
                className="timing-needle"
                style={{
                  left: `${meterPosition(lastVerdict.errorMs) * 100}%`,
                  background: visual!.color,
                  boxShadow: `0 0 10px ${visual!.color}`,
                }}
              />
            ) : null}
          </div>

          <div className="mt-1 flex justify-between font-lcd text-[9px] uppercase tracking-widest text-fg-dim">
            <span>{relative ? "earlier" : "early"}</span>
            <span>
              {relative
                ? "your own average"
                : hits >= 4 ? `avg ${meanErrorMs > 0 ? "+" : ""}${meanErrorMs.toFixed(0)} ms` : "on the beat"}
            </span>
            <span>{relative ? "later" : "late"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
