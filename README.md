# Code Plugin (Live Coding)

A [Signals & Sorcery](https://signalsandsorcery.com) plugin for **live-coded patterns** — a Strudel/Tidal-inspired mini-notation, implemented from scratch, that turns one code document into contract-conformant tracks.

<p align="center">
  <img src="assets/signals-and-sorcery.png" alt="Signals & Sorcery" width="420" />
</p>

> Part of the **[Signals & Sorcery](https://signalsandsorcery.com)** ecosystem.

## What it does

- **One code document per scene.** Each named layer line becomes one engine track with stable identity — edit, reorder, or comment lines without losing sounds, FX, or mixer state:

  ```
  kick:  s("bd*4")
  hats:  s("hh*8") .gain(0.7)
  bass:  d("0 ~ 0 <3 5>") .oct(2) .sound("rubbery sub")
  keys:  n("[0,2,4] ~ ~ [0,2,4]") .sound("dusty electric piano")
  ```

- **Patterns conform to the scene contract by construction.** `d()` picks chord degrees (0=root, 1=3rd, 2=5th, 3=7th) re-rooted on whichever chord governs each beat — per-beat chord changes included. `n()` picks scale degrees in the contract key/mode. `note("c4 eb4")` letter names are auto-snapped to key. The output cannot leave the harmony.
- **1 cycle = 1 bar.** A scene of N bars runs N cycles, so `<a b>` alternation follows the bar-by-bar chord progression. `.slow(2)` spans two bars.
- **Drums from factory samples.** `s("bd sd hh")` splits into a voice group — one track per drum name (bd→kick, sd→snare, hh→closed hat, …) with per-voice mute/solo/volume/sample-shuffle.
- **Synth sounds via semantic search.** `.sound("warm analog bass")` retrieves a matching Surge XT patch. Code proposes, row disposes: shuffling or picking a preset in the row wins until you edit the directive.
- **Fully deterministic — no LLM.** Same code + same contract = same MIDI, every time.

## Mini-notation (v1)

| Syntax | Meaning |
|---|---|
| `a b c` | sequence — divides the cycle equally |
| `~` | rest |
| `[a b]` | subdivision (nest freely — triplets etc.) |
| `[a,b,c]` | stack — simultaneous (chords) |
| `<a b>` | alternate per cycle → per **bar** |
| `a*2` | repeat within the slot |
| `a!` / `a!3` | replicate across slots |
| `a@3` | elongate (weight 3) |
| `a(3,8)` / `a(3,8,2)` | euclidean rhythm (+ rotation) |
| `bd:2` | pick sample index within the role pool |

Chain methods: `.fast(k)` `.slow(k)` `.gain(0..1)` (velocity) `.legato(f)` `.oct(n)` `.sound("description")`.

## Install

From within Signals & Sorcery: **Settings > Manage Plugins > Add Plugin** and enter:

```
https://github.com/shiehn/sas-livecode-plugin
```

Or clone manually into `~/.signals-and-sorcery/plugins/@signalsandsorcery/livecode-generator/`.

## Capabilities

| Capability | Required |
|------------|----------|
| `requiresLLM` | No — evaluation is fully deterministic |
| `requiresSurgeXT` | Yes — synth layers load Surge XT (the panel gates on it and offers install) |

The panel also gates on the factory drum pack (or your own imported drum samples) so `s()` names always resolve.

## Dev

```bash
npm install
npm test        # jest — pattern engine (parser/evaluator), contract resolve, doc identity, kit mapping, apply pipeline
npm run build   # tsup → dist (the app consumes dist via file: dep)
```

Requires `@signalsandsorcery/plugin-sdk` ≥ 2.45.0 (panel-core: `GeneratorPanelShell` slots + `contentSlot`, group extensions, the Surge sound adapter, and the Surge XT install gate methods).

## License

MIT. This plugin implements the mini-notation **language** from published semantics only — it contains no code from the Strudel project (AGPL) and does not depend on `@strudel/*` packages.
