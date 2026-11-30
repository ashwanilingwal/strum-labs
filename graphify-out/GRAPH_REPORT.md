# Graph Report - strumlab  (2026-11-29)

## Corpus Check
- 103 files · ~82,922 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 43 file(s) not represented in the graph (top: .flac 37, (none) 3, .example 1)
- WARNING: 43 of 146 files seen (29%) have no supported extractor and are missing from this graph entirely. It may look complete while representing only part of the codebase.

## Summary
- 746 nodes · 2010 edges · 29 communities (25 shown, 4 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 87 edges (avg confidence: 0.86)
- Token cost: 160,946 input · 0 output

## Community Hubs (Navigation)
- Game Levels & Play Screen
- Mic, Pitch & Note Games
- Patterns, Settings & Library
- Routes, Account & Privacy
- Strum Scoring & Feedback
- Project Docs, Samples & Licensing
- Timing Evaluation Harness
- Package Dependencies
- Audio Engine
- DSP & Chord Matching
- Chords & Music Theory
- Song Player
- TypeScript Config
- CI Workflow
- Onset Detector
- Transport Scheduler
- Guitar Sampler
- Chord Match Evaluation
- Sample Sets & Soundcheck
- Root Layout & Privacy Notice
- Song Engine Hook
- WAV Recording Harness
- Scheduling Invariants
- Chord Preview & Templates
- FFT
- Supabase Schema
- PostCSS Config

## God Nodes (most connected - your core abstractions)
1. `StrumLab()` - 35 edges
2. `chordById()` - 33 edges
3. `AudioEngine` - 30 edges
4. `runSession()` - 27 edges
5. `OnsetDetector` - 27 edges
6. `react` - 26 edges
7. `normalise()` - 24 edges
8. `chordMidiNotes()` - 23 edges
9. `slotSeconds()` - 23 edges
10. `GameMode()` - 22 edges

## Surprising Connections (you probably didn't know these)
- `reviveState trust boundary and appStore` --references--> `reviveState()`  [EXTRACTED]
  AGENTS.md → src/lib/storage/settings.ts
- `GPL-3 samples and the limits of the FreePats sound exception` --semantically_similar_to--> `Note on scope: sample files are redistributed under GPL-3.0-or-later`  [INFERRED] [semantically similar]
  README.md → public/samples/acoustic/SOURCE.txt
- `Invariant: store-backed UI under Suspense renders client-only` --references--> `useHydrated()`  [EXTRACTED]
  AGENTS.md → src/components/learn/PatternsTab.tsx
- `Timing verdicts (TIGHT_MS / CLOSE_MS, latency offset)` --references--> `verdictVisual()`  [EXTRACTED]
  AGENTS.md → src/lib/feedback/presentation.ts
- `Chord fingerprinting via per-note Goertzel energies` --references--> `noteEnergies()`  [EXTRACTED]
  AGENTS.md → src/lib/listen/dsp.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Defending the mic from the app's own click and drums** — agents_invariant_click_never_ducked, agents_click_drum_bleed_rejection, agents_strum_onset_detection, src_lib_audio_engine, src_lib_listen_scoring, scripts_timing_eval [EXTRACTED 1.00]
- **What makes '38 ms late' a true statement** — agents_invariant_audio_clock_scheduling, agents_lookahead_scheduler, agents_invariant_worklet_onset_timestamps, agents_loopback_latency_probe, agents_timing_verdicts, readme_audioworklet_timestamps, readme_latency_offset [INFERRED 0.85]
- **GPL-3 steel-string samples shipped beside MIT code** — readme_gpl_sound_exception_scope, readme_mit_licence, agents_licensing_constraints, public_samples_acoustic_source_note_on_scope, public_samples_acoustic_source_freepats_sound_exception, public_samples_acoustic_gpl_gnu_gpl_v3, public_samples_acoustic_source_fss_steel_string_acoustic_guitar [INFERRED 0.95]

## Communities (29 total, 4 thin omitted)

### Community 0 - "Game Levels & Play Screen"
Cohesion: 0.06
Nodes (69): Embedded browser-pane quirks (Claude Code preview), Game levels and pass rules (PASS_TIMING 60%, PASS_CHORDS 30%), QUICK_ID reserved pattern slot, BULLETS, Page(), Page(), ChordChart(), ChordSequence() (+61 more)

### Community 1 - "Mic, Pitch & Note Games"
Cohesion: 0.05
Nodes (55): Exercises as untimed listening games (tiered curriculum), Note-game matcher rules (60 cents, 4 steady frames, 700 ms cooldown), metadata, Page(), ClickControl(), CurriculumRail(), ExerciseMode(), ExerciseSheet() (+47 more)

### Community 2 - "Patterns, Settings & Library"
Cohesion: 0.07
Nodes (51): react, ChordPicker(), emptySubscribe(), GLYPH, PatternsTab(), useHydrated(), CYCLE, GLYPH (+43 more)

### Community 3 - "Routes, Account & Privacy"
Cohesion: 0.08
Nodes (39): Route table and redirects, nextConfig, next, @supabase/ssr, @supabase/supabase-js, POST(), GET(), metadata (+31 more)

### Community 4 - "Strum Scoring & Feedback"
Cohesion: 0.07
Nodes (35): Timing verdicts (TIGHT_MS / CLOSE_MS, latency offset), Two-second room calibration, LiveFeedback(), verdictLine(), GLYPH, SLOT_CLASS, HeardNote, PROBE_OFFSETS_S (+27 more)

### Community 5 - "Project Docs, Samples & Licensing"
Cohesion: 0.07
Nodes (25): Karplus-Strong synth and audio graph, Optional Supabase sync, StrumLab architecture map (AGENTS.md), CLAUDE.md (imports AGENTS.md), GPL additional permissions (section 7), GPL aggregate clause (section 5), Copyleft (conveying requires passing on the same freedoms and source), Free Software Foundation (+17 more)

### Community 6 - "Timing Evaluation Harness"
Cohesion: 0.15
Nodes (28): biquad(), makeRand(), minStrumGapOf(), pct(), renderChuck(), renderClick(), renderDrum(), renderStrum() (+20 more)

### Community 7 - "Package Dependencies"
Cohesion: 0.07
Nodes (35): eslintConfig, dependencies, next@16.3.1, react@19.2.8, react-dom@19.2.8, @supabase/ssr@^0.12.4, @supabase/supabase-js@^2.112.3, devDependencies (+27 more)

### Community 8 - "Audio Engine"
Cohesion: 0.08
Nodes (8): AudioEngine, clamp01(), isBarStart(), isBeatSlot(), PerformOptions, performSlot(), soundingStrings(), chordAtSlot()

### Community 9 - "DSP & Chord Matching"
Cohesion: 0.12
Nodes (27): bassFft, bassMag, bassScratch, bassWindow, Frame, matchScore(), MIN_GAP_S, NOTE_HARMONICS (+19 more)

### Community 10 - "Chords & Music Theory"
Cohesion: 0.14
Nodes (18): heardWithin(), BY_ID, Chord, CHORD_TIERS, chordBassPitchClass(), chordIsSubset(), chordPitchClasses(), CHORDS (+10 more)

### Community 11 - "Song Player"
Cohesion: 0.18
Nodes (16): metadata, Page(), SongPlayer(), SongMode, arp(), bar(), ebytChorus(), ebytMiddle() (+8 more)

### Community 12 - "TypeScript Config"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 13 - "CI Workflow"
Cohesion: 0.12
Nodes (15): runs-on, steps, jobs, check, name, on, pull_request, push (+7 more)

### Community 14 - "Onset Detector"
Cohesion: 0.26
Nodes (3): scenarioLoopback(), OnsetDetector, dbfs()

### Community 15 - "Transport Scheduler"
Cohesion: 0.19
Nodes (7): Booked, main(), now(), report(), runFor(), stall(), Transport

### Community 16 - "Guitar Sampler"
Cohesion: 0.21
Nodes (5): GuitarSampler, SamplePlayOptions, InstrumentId, INSTRUMENTS, sampleUrl()

### Community 17 - "Chord Match Evaluation"
Cohesion: 0.24
Nodes (9): Known rough edges, firstOnset(), makeRand(), pct(), run(), synthChord(), SynthOptions, noteEnergies() (+1 more)

### Community 18 - "Sample Sets & Soundcheck"
Cohesion: 0.24
Nodes (8): Page(), sleep(), ACOUSTIC_NOTES, CLASSICAL_NOTES, ELECTRIC_NOTES, centresFor(), Instrument, INSTRUMENT_IDS

### Community 19 - "Root Layout & Privacy Notice"
Cohesion: 0.23
Nodes (9): archivo, bagel, metadata, mono, RootLayout(), viewport, noticed(), PrivacyNotice() (+1 more)

### Community 20 - "Song Engine Hook"
Cohesion: 0.33
Nodes (8): useSongEngine(), getEngine(), PluckOptions, SamplerState, isInstrument(), pickMidi(), songBars(), songStrum()

### Community 21 - "WAV Recording Harness"
Cohesion: 0.31
Nodes (7): describe(), evaluate(), expectedChord(), files, readWav(), resample(), rmsDb()

### Community 22 - "Scheduling Invariants"
Cohesion: 0.28
Nodes (3): /soundcheck PASS board (master bus measurement), SlotEvent, TransportOptions

### Community 23 - "Chord Preview & Templates"
Cohesion: 0.39
Nodes (8): previewChord(), previewNotes(), previewPattern(), ready(), noteTemplate(), TEMPLATES, chordMidiNotes(), chordVoicings()

### Community 24 - "FFT"
Cohesion: 0.33
Nodes (3): detectBassPitchClass(), FFT, hannWindow()

## Ambiguous Edges - Review These
- `Chord fingerprinting via per-note Goertzel energies` → `Known rough edges`  [AMBIGUOUS]
  README.md · relation: conceptually_related_to

## Knowledge Gaps
- **6 isolated node(s):** `Embedded browser-pane quirks (Claude Code preview)`, `CLAUDE.md (imports AGENTS.md)`, `Free Software Foundation`, `Copyleft (conveying requires passing on the same freedoms and source)`, `FS Seagull Steel String Acoustic Guitar samples (FlameStudios, Gary Campion 2008)` (+1 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 185 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `react` connect `Patterns, Settings & Library` to `Game Levels & Play Screen`, `Mic, Pitch & Note Games`, `Routes, Account & Privacy`, `Strum Scoring & Feedback`, `Package Dependencies`, `Chords & Music Theory`, `Song Player`, `Sample Sets & Soundcheck`, `Root Layout & Privacy Notice`, `Song Engine Hook`?**
  _High betweenness centrality (0.114) - this node is a cross-community bridge._
- **Are the 7 inferred relationships involving `runSession()` (e.g. with `.beginCalibration()` and `.endCalibration()`) actually correct?**
  _`runSession()` has 7 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Embedded browser-pane quirks (Claude Code preview)`, `CLAUDE.md (imports AGENTS.md)`, `Free Software Foundation` to the rest of the system?**
  _6 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Game Levels & Play Screen` be split into smaller, more focused modules?**
  _Cohesion score 0.056179775280898875 - nodes in this community are weakly interconnected._
- **Why does `AudioEngine` connect `Audio Engine` to `Guitar Sampler`, `Song Engine Hook`?**
  _High betweenness centrality (0.049) - this node is a cross-community bridge._
- **Should `Mic, Pitch & Note Games` be split into smaller, more focused modules?**
  _Cohesion score 0.05063291139240506 - nodes in this community are weakly interconnected._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `Chord fingerprinting via per-note Goertzel energies` and `Known rough edges`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._