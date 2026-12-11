/**
 * Inflated chrome lettering — the signature of the whole design.
 *
 * Two stacked copies of the same text: a blurred solid behind for the puffy
 * bloom, and a gradient-clipped face on top. It has to be two elements because
 * `background-clip: text` cannot also carry a glow — the clip discards
 * everything outside the glyphs, blur included.
 *
 * The duplicate is aria-hidden so screen readers hear the word once.
 *
 * The box contains its own ink, so whatever follows can sit right under it
 * without being drawn over. Text with a tail needs a deeper box; that is
 * worked out from the text, measured against the display face.
 *
 * `tail` forces the deeper box. Use it where the text changes in place (the
 * chord on the play screen): "C" and "Cmaj7" must be the same height, or
 * everything below jumps on the bar line.
 */

/** Glyphs whose ink drops below the baseline in the display face. */
const TAILED = /[gjpqyQ,;()/♯]/;

export function ChromeText({
  children, className = "", tail,
}: {
  children: string;
  className?: string;
  tail?: boolean;
}) {
  const tailed = tail ?? TAILED.test(children);
  return (
    <span className={`chrome-wrap ${tailed ? "chrome-tail " : ""}${className}`}>
      <span className="chrome-glow" aria-hidden="true">{children}</span>
      <span className="chrome-face">{children}</span>
    </span>
  );
}
