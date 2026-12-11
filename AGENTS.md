<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# StrumLab

A browser guitar trainer: build strumming patterns, drill them against a
metronome that listens back through the microphone, tune, play songs, and run
graded technique games. Everything runs client-side; there is no backend
except optional Supabase sync.

This file is the map. It is written so a fresh session can make a surgical
change without reading the rest of the tree or any prior conversation. If you
change the architecture, change this file in the same commit.

## Routes

| Route | What it is | Component |
| --- | --- | --- |
| `/` | Cover — wordmark, one sentence, one button, legal + privacy links | `app/page.tsx` |
| `/play` | The play screen. Four modes: Levels (the game, default), Chords, Patterns, Exercises | `components/StrumLab.tsx` |
| `/learn` | Chord library + saved patterns as tabs (`?tab=`) | `components/learn/Learn.tsx` |
| `/songs` | Follow-along song player, fingerpick or strum, live pace | `components/SongPlayer.tsx` |
| `/tuner` | Tuner (its own time-domain DSP) | `components/Tuner.tsx` |
| `/legal` | Every licensing position in plain words | `app/legal/page.tsx` |
| `/privacy` | The GDPR/UK-GDPR privacy notice, same format as /legal, with a data-export button | `app/privacy/page.tsx` |
| `/soundcheck` | Hidden: measures the master bus. Run after audio changes | `app/soundcheck/page.tsx` |
| `/auth/callback` | Supabase OAuth landing | `app/auth/callback/route.ts` |
| `/api/account/delete` | POST: right to erasure — deletes the caller's strum_state row and auth user; needs `SUPABASE_SERVICE_ROLE_KEY` (501 without it) | `app/api/account/delete/route.ts` |

Redirects (next.config.ts): `/chords` and `/patterns` → `/learn` tabs;
`/game` → `/play`.

## Layering — what may import what

```
lib/music     pure data + maths (chords, patterns, songs, exercises, tuning, theory)
lib/listen    pure DSP (fft, dsp, pitch, noteGame) + mic capture (mic.ts only file touching Web Audio here)
lib/feedback  how verdicts look/read — pure
lib/storage   localStorage store + revive + supabase sync — no React
lib/audio     Web Audio: engine (synth+graph), sampler, transport, perform, preview
hooks/        React ↔ engines: useStrumEngine, useSongEngine, useTuner, useNoteGame, useAccount
components/   React UI only. No timing decisions, no DSP, no literal colours.
```

Rules: `lib/music`, `lib/listen` (except mic.ts), `lib/feedback` import no
React and no Web Audio — they are testable with synthetic input, and every
detector threshold here was tuned by measuring, not guessing. Only `hooks/`
and `components/` may import React. Data files are the extension points:

| To add… | Edit only | Shows up in |
| --- | --- | --- |
| a chord | `lib/music/chords.ts` (one literal) | picker, library, matcher templates |
| a strum style / progression | `lib/music/library.ts` | practice picker (styles × progressions compose) |
| a pattern preset | `lib/music/pattern.ts` → `PRESET_SOURCE` | patterns tab |
| a song | `lib/music/songs.ts` → `SONGS` | song player (chords are facts; no lyrics, no note-for-note transcriptions — see /legal) |
| a game level | `lib/music/levels.ts` → `GAME_LEVELS` | the Levels map. One chord set + one bar of strokes + bpm + loops; keep the ladder ordered by hand difficulty. Pass rules (`PASS_TIMING` 60% on the beat, `PASS_CHORDS` 30% right chord) and stars live beside it |
| an exercise | `lib/music/exercises.ts` → `EXERCISES` | play screen's Exercises mode. ONE kind only: a listening game (`notes` targets, untimed). `level` is a difficulty TIER (Starter→Advanced), `family` the topic tag (spider, octaves, finger ladder…). Add to its tier; keep the array tier-sorted — Prev/Next walks it in order |
| a tuning | `lib/music/tuning.ts` → `TUNINGS` | tuner |
| a sampled instrument | `scripts/build-samples.py <id> <dir>` + one entry in `lib/audio/samples/index.ts` | tone selects. Licence files must travel with the audio |

## Where to change what

### Sound
| To change | Open | Notes |
| --- | --- | --- |
| What a slot sounds like | `lib/audio/perform.ts` | One function; fingerpicking/drums land here |
| When things happen | `lib/audio/transport.ts` | Lookahead scheduler (0.3 s — a 200 ms main-thread stall booked a slot 63 ms late at 0.12); supports `fromSlot` for mid-song starts. `npx tsx scripts/transport-eval.ts` drives it against a real clock with deliberate stalls and a tempo change: booked times must never drift and no slot may be booked after its time |
| Synth / audio graph / duck | `lib/audio/engine.ts` | Karplus-Strong; `glide()` for all bus levels; limiter is the last node; `output` tap for diagnostics |
| Sampled playback / voice stealing | `lib/audio/sampler.ts` | `trim` per instrument in `samples/index.ts`; keep abs peak < 0.9 at the bus |
| One-shot previews | `lib/audio/preview.ts` | Books everything up front; `previewChord`, `previewPattern`, `previewNotes` (the exercise "Hear it" demo), `stopPreview()` |

### Listening
| To change | Open | Notes |
| --- | --- | --- |
| Mic setup | `lib/listen/mic.ts` | Worklet source inline; browser "enhancements" forced off. `attachTap` reuses the worklet to read any node sample-accurately (the soundcheck's metronome test) |
| Latency the scorer subtracts | `hooks/useStrumEngine.ts` `runProbes` + `detector.endCalibration(probes)` | While the room is measured, three clicks go out and their return through the mic is timed (`RoomProfile.loopbackMs`); manual `listen.offsetMs` > measured loopback > `estimateOffsetMs`. Null on headphones (nothing comes back) — by design, never invented. Verified ±1 ms in timing-eval's loopback scenario |
| Strum onset + chord guess | `lib/listen/detector.ts` | Thresholds are named constants at the top, each with its measured rationale. Chord identity is fingerprinted ~174 ms AFTER the attack (FINGERPRINT_LAG) via per-note Goertzel energies (`noteEnergies` in dsp.ts), SQUARE-ROOT compressed, matched in note space — the FFT chroma cannot resolve the low strings and scored 4% on strums, and linear amplitudes let a real guitar's loud root+fifth swamp its third (a recorded D read as D5, a G as G5). Every chord is templated once per voicing (`Chord.voicings` in chords.ts — G accepts 320033, D the open-A-string shape, C the open-low-E one) and scores as its best voicing; a chord's own power chord is excluded from the confidence margin, and the scorer counts a heard subset of the wanted chord (D5 for D) as right. `npx tsx scripts/wav-eval.ts file.wav …` runs REAL recordings through the same detector and prints each onset's top-3 chords — the only check against real guitars; the four in ~/Downloads (D, Em, G, and a file labelled A that contains a C) are the reference set. Same-strum string arrivals are merged (STRUM_MERGE_S), and the merge CHAINS through slow rakes — each absorbed string extends the window from itself (`chainGapS`), bounded by `rakeMaxS` = the pattern's shortest strum gap minus RAKE_GUARD_S (twice the scorer's CLOSE band, so one late strum followed by one early strum still count as two) and by RAKE_MAX_S; the engine feeds the gap via `detector.minStrumGapS`. The chord window's lifetime must outlast the detection lag (RAKE_TAIL_LAG_HOPS), but the audio fingerprinted ends RAKE_TAIL_HOPS past the last string — a longer lone-strum read over-subtracted ring-over. The scorer holds slots open through MATCH_GRACE_S to absorb the deferred arrival. Onsets are peak-picked from LOG-compressed flux (linear flux is deaf to a chord re-struck over its own ring) and gated on high-band flux share (beat wobbles have no attack transient). The note grid follows the guitar's overall tuning: each strum's offset from A440 is estimated from the power a shifted semitone grid collects (`tuningPowerCurve` in dsp.ts, ±40 cents), the session value is the MEDIAN of the last five estimates with an 8-cent deadband (`trackTuning`), and `Onset.tuningCents` / `tuningSettled` report it — before this a guitar 25 cents flat lost 12 points of accuracy and 35 cents lost 24. The scorer has TWO chord gates (`CHORD_CONFIRM_CONFIDENCE` 0.3 to tick a guess that agrees with the wanted chord, `CHORD_ACCUSE_CONFIDENCE` 0.55 to call one wrong) and never accuses until `tuningSettled`. Verdicts are decided on POOLED scores: `ChordPool` (scoring.ts) averages `Onset.chordRanking` over the last three strums that wanted the same chord, newest weighted 0.5/0.3/0.2, and empties when the wanted chord changes; `decideChord` (detector.ts) is the one rule that turns scores into a guess and confidence, for single strums and pooled ones alike. Re-run BOTH `npx tsx scripts/chord-match-eval.ts` (100%/100%/98% tidy/detuned/lazy isolated, 0% wrong past the gate; then the HARD SET — uneven strings, laptop mic, guitar 15–35 cents off, each chord strummed four times and judged as the scorer judges: ticks 81–98% settled, 60% with everything at once, false crosses 0 in every condition; the hard set also plays the most CONFUSABLE WRONG chord against each wanted one — caught 78%, false ticks about 1 in 400 — and `SEEDS=3` repeats it; one seed is ±10 points per condition, so never read a 3-point gain off one seed; `DEBUG_CHORD=G` traces one chord; `VARIANT=<name>` runs a detector experiment behind `globalThis.__CHORD_VARIANT` on the identical audio and reports a paired sign test). REAL AUDIO: `npx tsx scripts/guitarset-eval.ts "../strumlab-datasets/guitarset"` scores the detector on GuitarSet's 180 microphone comping takes (CC BY 4.0, ~700 MB, kept OUTSIDE the repo; download annotation.zip and audio_mono-mic.zip from Zenodo record 3371780). Numbers as of 2026-11-30: 77.8% of annotated attacks detected, 94.7% of timestamps within ±45 ms (mean −12 ms), 29% of detections with no annotated attack near; on 3,741 strums of 4+ notes the true fingering beats every library chord and every one-finger-wrong version of itself 74.1% of the time, ticks 51.0%, FALSE cross 2.9% (it was 54.4 / 26.6 / 7.5 before the loop below ran). THE FEEDBACK LOOP is `scripts/guitarset-tune.ts`: it extracts every strum's raw note measurements once (cached in the dataset's `cache/`), then scores any setting of the matching rule on all of them in under a second; players 00–03 are for tuning, 04–05 are HELD OUT and only confirm. `MODE=diagnose` (default) breaks failures down and sweeps each setting; `MODE=compare RULES='{"name":{"penalty":0.8}}'` compares rules on both groups; `VARIANT=skip2` / `lag45` re-extracts with a detector-side experiment (hooks `fpLag`/`fpSkip` in detector.ts). A change ships only if it wins on the tuning players, holds on the held-out ones, and does not lose the synthetic sets. Four changes have come out of it: no ring subtraction (RING_SUBTRACT 0); an earlier chord window (FINGERPRINT_SKIP 4); `compressProfile` — each note levelled against the octave either side of it, then log(1 + 50x) instead of a square root, with UNSUPPORTED_PENALTY re-fitted to 1.05 (Müller & Ewert's timbre-invariance and log compression; ticks 33% → 51%); and `decideChord` no longer counting the same chord over another bass note (C vs C/G) as a rival. Tried there and rejected: learned per-register note shapes (59% against 68%), partial ring subtraction, a longer window, and three bins per semitone with forward-model templates (70% / 72% against 72% / 78%). The synthetic hard set now reads ticks 96%, wrong chords caught 90%, 1 false cross in 1,248; the timing-eval scenario where the old chord is left sounding in full under the new one fell to 4/12 and is marked informational, because at REAL chord changes (`SUBSET=change`) the new rule wins. Known weak spots it shows: strums followed by another within 150 ms, voicings with a bass note below A#2, and six-note strums. Those numbers are far below the synthetic ones and are the ones to believe; a matcher change must not lose on this set (NNLS note transcription matched the synthetic set and lost here, 17.8% ticks and 15.2% false crosses and `npx tsx scripts/timing-eval.ts` (verdict-by-verdict timing: ±4 ms stamps, exact onset counts, fast-16ths, up-strums + stroke direction, chucks, calibrated noisy room, latency offset, tempo extremes, soft fingerstyle, click/drum bleed, loopback probe, slow rakes of 25/40/60 ms per string) after touching any of it — as of 2026-09-09. The HF attack gate's split/ratio balance is a three-way trade between wobble extras, noisy rooms and SOFT FINGER strums (a 3000 Hz split made fingerstyle undetectable, 0/12) — re-check all three scenarios when moving it. A LOW-band gate (LOW_SPLIT_HZ) rejects the app's own metronome, which is highpassed at 600 Hz, plays through the speakers exactly on the beat, and scored as perfect phantom strumming before the gate (6/8 clicks). Backing that up, the engine LOGS every click's audio time (`engine.clickTimes` → `Scorer.clickTimes`) and the scorer drops onsets landing on one that lack `bodyRise` (low-band energy after the attack over just before it — the one measure a coincident click cannot fake; flux ratios fail because the click's treble dilutes them). BOTH click scenarios must stay perfect: metronome-only 0 phantom hits AND metronome+playing 12/12 real strums |
| Timing verdicts | `lib/listen/scoring.ts` | `TIGHT_MS`/`CLOSE_MS`, latency offset, bleed rejection. TWO LEVELS since 2026-12-01: `hear()` gives each strum an instant `SlotVerdict`; `sweep()` closes each bar once its last slot has expired and emits a `BarVerdict` through the constructor's optional fifth argument. The bar is far the more trustworthy (GuitarSet, every strum truly on time: instant verdict "on time" 73% and wrongly "missed" 17%; bar "on time" 96%; a bar's timing reading within 19 ms nine times in ten against 50 ms for one strum), so one strum may only claim heard / missed / clearly out and the bar does the coaching. `BarKind` is decided by the first rule that applies: quiet → dropped-ups/downs → missed-strums → speeding-up/slowing-down (`BAR_DRIFT_MS` 60, six or more strums) → uneven (`BAR_UNEVEN_MS` 55, spread = interquartile range, NOT MAD — MAD read five early + three late strums as spread zero) → ahead/behind (`barBiasBandMs`) → locked. Each threshold is the level steady playing rarely reaches by measurement noise alone; re-measure with bar-eval before moving one. The bar's chord is every strum's scores pooled (`poolRankings`): a tick needs the pool's confidence or one strum that was sure, a cross needs the pool's — same ticks as the old majority vote in the lane (69.5% vs 70.4% of bars) and a third of the false crosses (0.7% vs 2.3%). `SessionStats` is rebuilt on every verdict as closed bars + open bars, and carries per-slot totals (`slots`) and a tally of bar kinds (`bars`). `OffsetSource`: "measured"/"manual" latency is trusted; "guessed" (the calibration clicks never reached the mic — headphones) makes the scorer LEARN the delay per bar (`relearn`: `estimateLag` pooled over four bars, capped at 250 ms and at 45% of the shortest strum gap), re-match the bar (`matchGroup`, emitting `revised` verdicts) and judge steadiness only — no ahead/behind, a clean bar is "Steady". Always set the figure through `scorer.setOffset(ms, source)`. Tried and rejected: re-matching every bar around its own position when the delay IS measured (label accuracy 65.4% against 67.5% without). |
| The app's own click and drums at the mic | `lib/listen/detector.ts` (`learnOwnSound`, `expectOwnSound`, `maskOwnSounds`) | The kit and click land on the beat, where the strums are. The scorer's old after-the-fact DRUM test is deleted (2026-12-08): on real strums it threw away 38–46% of them whenever the kit was on — on speakers AND on headphones, where nothing reached the mic at all — while synthetic strums in silence passed it 12/12. Instead the detector is taught each sound as it arrives at the mic (several hearings; the template keeps the loudest per bin) and told when each is coming; while one sounds, every bin it could account for HOLDS its previous value, so it adds no flux. Measured each take against itself in a quiet room (`npx tsx scripts/lab-own.ts <dir> kit-mask`): strums lost 8% full / 13–15% up-strums (old test 38–46%, no protection 3% / 6%), lone drum hits counted as strums kick 2% / snare 1% / hat 3% (no protection 14% / 8% / 9%). Tried and rejected: subtracting the learned average spectrum (halves the false strums, no more — a snare is never its average), zeroing instead of holding (the ring "returns" when the drum ends), and letting masked frames into the flux history either as they are (baseline sinks, room hiss becomes strums) or as the median (baseline climbs, strums heard fell to 54%) — masked frames are left out of the histories. `Scorer.ownSoundsHandled` skips the remaining click test once sounds are learned or known not to reach the mic. NOT YET WIRED into `useStrumEngine`: the calibration must play and learn the kit, and each scheduled click/drum must be passed to `expectOwnSound` with its kind; until then only the drum-test removal is live. |
| The lab (real audio, app-shaped) | `scripts/lab.ts`, `lab-own.ts`, `lab-reject.ts`, `app-sounds.ts` | `npx tsx scripts/lab.ts "../strumlab-datasets/guitarset"` replays GuitarSet the way the app hears it: EVERY attack whatever its size (up-strums are 2–3 strings; older chord tests kept only 4+), the wanted chord = the shape held in that bar, the wrong-chord case = still holding a neighbouring bar's shape, and three rooms — quiet, the app's click on every annotated beat, click + kit (`OWN=mask` teaches the detector the sounds, `REJECT=none` switches the scorer's test off). Baseline 2026-12-08, quiet: strums heard 89% full / 85% up-strums; right shape ticked 83% / 77% per strum and 94% per bar; wrong shape caught only ~55%, false tick 3–4%. The dataset does not annotate unpitched muted strokes, so "extras" and "heard twice" counts from it are not trustworthy. |
| Group matching + bar statistics | `lib/listen/align.ts` | Pure functions over plain numbers: `matchInstant` (the scorer's rule, stateless), `matchGroup` (closest pairs first, optional lag), `estimateLag`, `groupStats` (median bias, IQR spread, Theil–Sen drift). `npx tsx scripts/bar-eval.ts "../strumlab-datasets/guitarset"` is the evidence: GuitarSet's annotated attacks stand in for the slots, so the true error is zero and a known shift, drift or wrong delay can be injected (detector output cached in the dataset's `cache/onsets-v1.json`; `FORCE=1` re-detects). `scripts/timing-eval.ts` has 13 bar scenarios with known answers ("bar verdicts right: 13/13"), including the headphones case. `MODE=pool npx tsx scripts/guitarset-tune.ts <dir>` compares chord pooling rules per strum and per bar. |
| Pitch (tuner, note game) | `lib/listen/pitch.ts` | NSDF, time-domain; the FFT's 43 Hz bins cannot do this job |
| Note-game rules | `lib/listen/noteGame.ts` | Pure matcher: 60-cent tolerance, 4 steady frames, 700ms cooldown |
| Verdict wording/colour | `lib/feedback/presentation.ts` | Per strum: `verdictVisualFor` — tight and close both read "Heard", only loose claims a direction (`strumIsClearlyOut`), `verdictHeadline` returns null when one strum has nothing to add. Per bar: `barVisual(BarVerdict)` (label, badge word, colour, coaching in plain words — "speeding up", never "rushing"). Session: `weakSlot(stats, pattern)` names the slot that kept going wrong, `slotName` says "the & of 3". |

### Screens
| To change | Open |
| --- | --- |
| Play screen shell + mode switch | `components/StrumLab.tsx` |
| The game (level map, stage, result sheet) | `components/GameMode.tsx` — a level installs its pattern in the reserved `QUICK_ID` slot, turns the mic on before the count-in, ends itself on `engine.cycle` reaching `loops`, banks best-of results in `state.game`. Emoji feedback: `components/TimingBoxes.tsx` (early / on time / late boxes, streak, ✅/❌ chord badge) — shared with free play |
| Exercises mode (curriculum rail/sheet + games, optional pace click) | `components/ExerciseMode.tsx`, `components/NoteGameBody.tsx`, `hooks/useNoteGame.ts`, `hooks/useExerciseClick.ts` |
| Lane / live feedback / summary | `components/StrumLane.tsx`, `LiveFeedback.tsx`, `SessionSummary.tsx` — the lane's bar header carries the bar badge (after the chord, never right-aligned: it reads as the next bar's); `LiveFeedback` has the per-bar coaching line; the summary lists bars by kind and the weak slot. `TimingBoxes` counts from the stats but only LIGHTS a box for a strum that is on time or clearly out (`litBucketOf`). |
| Transport bar | `components/TransportBar.tsx` |
| Settings sheet | `components/SettingsPanel.tsx` (+ `PracticePicker`, `PatternEditor`, `ChordPicker`) |
| Inline chord change | `components/ChordSheet.tsx` (edits one named bar, never "current") |
| Learn tabs | `components/learn/*` (`goPractise.ts` hands things to /play via `QUICK_ID`) |
| Song player | `components/SongPlayer.tsx`, `hooks/useSongEngine.ts` |
| Tuner | `components/Tuner.tsx`, `hooks/useTuner.ts` |
| Chord chart + overlays | `components/chart/` — transient state (sounding, pluck fingers, H/P arcs) goes through `ChartOverlay`, never into the chord data |

### Theme
shadcn/ui is set up (2026-12-01) and wears this theme rather than its own.
`npx shadcn@latest add <name>` (or `@react-bits/<name>` — the registry is in
`components.json`) writes into `components/shadcn/`, NOT `components/ui/`: on
macOS shadcn's `dialog.tsx` would land on top of our own `ui/Dialog.tsx`.
Never run `shadcn init` — it rewrites `globals.css` with its neutral palette.
Instead the "shadcn" section of `globals.css` points shadcn's colour names
(`--background`, `--primary`, `--muted`, `--border`…) at our tokens, declared
on `:root`, `.block-dark` AND `.block-light` so they re-resolve inside a light
block. `--accent` and `--radius` keep OUR meaning; shadcn's radius scale is
not mapped (it would change `rounded-lg`/`rounded-xl` on existing screens);
its default border colour is applied to `[data-slot]` elements only, not `*`;
and `dark:` means "not inside `.block-light`", not the system setting.
shadcn's components import `cn` from the `cn` package (its replacement for
clsx + tailwind-merge); `lib/utils.ts` re-exports it for other registries.

Everything visual is semantic tokens in `app/globals.css` (`--fg`, `--accent`,
`--tight`…). Components never name a colour. `.block-light`/`.block-dark`
re-point the tokens for a whole subtree. The look is flat editorial in chrome
and gunmetal — steel gradients, ice-blue accent, sparkle/orb confetti
(`components/ui/MotifField.tsx`); the chrome lettering is `components/ui/ChromeText.tsx` (two stacked
copies; the hard gradient mid-stops are what read as metal). Re-skinning the
app is a one-file edit — it has survived two full palette swaps.

### Storage
`lib/storage/settings.ts` — `appStore` (localStorage via `useSyncExternalStore`),
`reviveState` is the trust boundary for anything from disk or cloud, `QUICK_ID`
is the reserved slot every picker writes to (never a saved pattern). Supabase
is optional: without env vars the sign-in UI simply doesn't render.

## Privacy position (the code must keep it true)

No analytics, ads, tracking or third-party scripts; fonts are bundled by
next/font at build; samples are same-origin; mic audio never leaves the page.
Local storage holds app state only. The only cookie is Supabase's session,
and only after sign-in. That is why there is NO cookie-consent banner —
nothing needs consent (PECR/ePrivacy exempt strictly necessary storage) —
and the first-visit card (`ui/PrivacyNotice.tsx`, mounted in `app/layout.tsx`,
flag `strumlab:v1:privacyNoticed`) is a notice with one "Got it" button.
What IS in place: `/privacy` (Article 13 notice; its `CONTROLLER` constant
holds the name/contact/date), a disclosure dialog BEFORE the Google OAuth
hop (`SettingsPanel` → `ui/Dialog.tsx`), "Delete account" in the same panel
(`useAccount.deleteAccount` → `/api/account/delete`), and "Download my data"
on /privacy (`components/privacy/DownloadMyData.tsx`). Adding any new data
flow — analytics, a new provider, a new stored field — means updating
/privacy in the same commit, and if it needs consent, gating it on a real
consent, not the notice card.

## Invariants

Break these and things fail in ways that are hard to trace back.

1. **React never decides when a sound happens.** The transport books notes
   against the AudioContext clock ahead of time; the screen catches up from a
   25ms interval that drains a queue.
2. **Never drive a UI loop from requestAnimationFrame.** rAF stops in hidden
   or throttled pages while the audio clock keeps going — a frozen playhead
   over a running metronome looks exactly like a dead app.
3. **Patterns are only mutated through `normalise()`.** Nothing downstream
   defends against a ragged pattern.
4. **Browser audio "enhancements" stay off** (`echoCancellation`,
   `noiseSuppression`, `autoGainControl`) — they are speech algorithms and
   measurably damage guitar analysis.
5. **Onset timestamps come from the worklet, never the main thread.** They are
   what makes "38 ms late" a true statement.
6. **Never `setTargetAtTime` on a control bus** — it never reaches its target
   and left a −23 dB ghost of the click at "zero" volume. `engine.glide()`
   (linear ramp) only. Per-note fade-outs may keep it; their sources stop.
7. **One voice per string** (sampler + synth voice stealing) — samples ring
   ~5s, and without stealing a bar of eighths stacks ~48 notes into mush.
8. **Sampled tones fall back to the synth, never to silence.**
9. **The click and the drums never get ducked with the guitar** — both sit
   outside `guitarGain`, because they are the beat. The mic is defended from
   them by knowledge, not silence: the engine logs every click and drum time
   (`clickTimes`/`drumTimes` → the Scorer), and an onset landing on one must
   prove it is a strum — `bodyRise` for the click, `sustain` AND `bodyRise`
   for a drum (see scoring.ts). Both must stay at 0 phantoms / 12-of-12 in
   `scripts/timing-eval.ts`'s four bleed scenarios.
10. **Status never replaces content.** A prominent slot holds one kind of
    thing; when a signal drops, dim the last value and put liveness in a side
    pill. (The tuner and the count-in both violated this once.)
11. **Controls that would invalidate a take lock while the transport runs**,
    and say why. Stop and chord changes stay live.
12. **Stepper buttons resolve against the store**, not a render-time value —
    `setBpm(bpm + 1)` drops rapid clicks; use `nudgeBpm(delta)`.
13. **The play screen is an app shell** (fixed-height column, transport in
    flow). Sticky-footer-plus-measured-spacer was tried and fails silently in
    environments that never fire `resize`/`ResizeObserver`. Long scrolling
    pages (songs) may use sticky bottom bars — the app shell rule is for
    /play, whose content must never be covered.
14. **`slotsPerBar` is a field, not a constant** — 4/12/16 work end to end.
15. **Nothing is gated behind sign-in.** localStorage is the working copy.
16. **Store-backed UI under a Suspense boundary renders client-only**
    (`useHydrated` gate, see PatternsTab) — hydrating server HTML against
    localStorage state stalled the whole boundary with zero console output.
17. **Check 320px before calling a layout done.**
18. **Exercises are listening games, chords/progressions are play modes,
    songs are songs.** Do not re-mix the three worlds; a uniform UI per world
    was hard-won.

## Verifying changes

- `npx tsc --noEmit && npx eslint . && npm run build` — all three, always.
- The theme is the third skin (night sky, 2026-09-09): sky tokens still live
  under the `--chrome-*` names, `ChromeText` is now cartoon lettering (cream
  face, dark stroked outline behind), `MotifField` draws stars/clouds/moon,
  `btn-lit` is the acid-green go button. Components still name no colours.
- Audio changes: open `/soundcheck`, press run, expect a full PASS board
  (loudness parity, no clipping, mute paths, click gaps ≈300ms, and H: a
  real Transport under deliberate main-thread stalls, its clicks read off
  the master bus to the sample via `attachTap` — max |heard−booked| < 3 ms).
- Detector/DSP changes: these modules are pure — test with synthetic input
  (`npx tsx <script>`) before trusting any in-browser impression. Two
  standing harnesses: `scripts/chord-match-eval.ts` renders every chord as a
  staggered strum and prints matcher accuracy plus the confidence separation
  the scorer's gate relies on; `scripts/timing-eval.ts` runs whole sessions —
  known injected timing errors through detector AND scorer, verdict by
  verdict, plus on-time sixteenths and ring-over chord changes. Run both.
  (`DEBUG_ONSETS=1` prints every onset candidate with its HF-flux share.)
- The dev server is `strumlab` in `.claude/launch.json` (port 3210, autoPort).
- **Embedded browser-pane quirks** (Claude Code preview): `ResizeObserver` and
  `window.resize` never fire and `innerWidth` can read 0 — never build layout
  that needs them, and measure with DOM rects, not viewport APIs. After heavy
  HMR the pane can "rot": pages render but React never attaches (no fiber
  keys, no console errors, all controls dead) and screenshots can go black.
  Recycle the pane (close last tab, `preview_start` again) before diagnosing
  any dead page as an app bug. Deleting routes while the dev server runs can
  corrupt `.next/dev/types` — restart the server, or `rm -rf .next/types` and
  rebuild.
- The microphone cannot be exercised in the pane. Anything mic-dependent gets
  its logic verified synthetically; the room test is the user's.

## Licensing constraints (short form — /legal has the words)

Chords, progressions, song structures: facts, shippable. Picking patterns:
must be original practice arrangements, never note-for-note transcriptions of
recordings. Lyrics: never, in any form. Audio: two sample sets CC0, the
steel-string acoustic is GPL-3 — its licence files must travel with the audio
directory, and per-instrument `SOURCE.txt` files are the provenance record.
