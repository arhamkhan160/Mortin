---
name: Mortin
description: Memory for AI coding agents, checked against your code.
colors:
  bg: "#0c0b09"
  surface: "#17150f"
  ink: "#f3efe6"
  muted: "#a39d90"
  accent: "#ffc915"
  accent-ink: "#0c0b09"
  inverse-bg: "#f3efe6"
  inverse-surface: "#e0dcd4"
  inverse-ink: "#0c0b09"
  inverse-muted: "#585652"
  burn: "#ff6a1a"
  burn-ink: "#b8400a"
typography:
  display: "Schibsted Grotesk, 400, tracking -0.035em"
  text: "Schibsted Grotesk, 400 and 500"
  mono: "JetBrains Mono, 400 and 500"
rounded: soft
---

# Design System: Mortin

## Overview

A software page built on the tasteskill kit (`web/public/kit/`, copied unchanged from tasteskill 2.5.1) with
the client's own colours. One object carries the brand: a glass light bulb whose filament is the Mortin
lightning bolt and whose ribbed base is the plug on the logo (`web/src/bulb.js`, Three.js). It is lit while a
memory holds, flickers while it is re-checked, and goes dark when the code changed. It appears twice: the
hero stage and the sticky frame in "how it works". Text never sits on the 3D: the bulb has its own stage.

Deal (tasteskill): hero `product`, nav `nav-centre`, close `close-type`, footer `footer-dark`, rhythm
`dark-band` (the benchmark on the cream inverse ground), buttons `arrow`, moment `iris-opens` on #benchmark.

## Colors

- **Black `#0c0b09`** is the page. **Logo yellow `#ffc915`** is the one accent: buttons, the bolt, the active
  tab, Mortin's column in the benchmark.
- **Burning orange `#ff6a1a`** is light, never a surface: the bulb's glow and rim light, and a withheld line
  in the terminal. On cream it darkens to `#b8400a` for false memories in the ledger and case grid.
- **Cream `#f3efe6`** is the one inverse band (the benchmark).

### Named Rules
- **The Bulb Is The Seal.** The bolt only ever appears as the logo or as the bulb's filament.
- **Orange Means Broken.** Orange marks a false or withheld memory, or the bulb's own light; nothing else.

## Typography

Schibsted Grotesk at 400 for display and text, 500 for labels and h3; JetBrains Mono for paths, numbers and
terminals. Sentence case everywhere, no tracked capitals, text 16px or larger. Card-level headings (how
steps, case grid, questions) share one size, `--t-card`.

## Layout

The kit's frame: `.wrap` 1280 wide, 80px gutters at 1440, a 12-column grid, one section per screen
(two for #how and #benchmark, the latter as two `.group`s). Nav fixed and opaque.

## Components

- **Bulb stage**: canvas on an opaque page-colour clear, `bulb-still.svg` behind it as the still picture,
  a screen-blended glow above it driven by `--glow`. Pause button (`.loop-pause`) on each bulb.
- **App frame** (#session): the kit's `window` and `terminal-run` fragments rewritten to Mortin's memories.
- **Ledger and case grid** (#benchmark): numbers from `bench/results/hallucination-cases.md`, run 13 Dec 2026.
- **Install**: command field with copy, real host icons (`icons.mjs`, colour tiles), tabbed terminal.
- **Questions**: open answers, no accordion.

## Do's and Don'ts

### Do:
- Keep every figure traceable to the benchmark files.
- Keep words off the 3D object.

### Don't:
- Add a second accent colour or use orange as a fill.
- Fade sections in on scroll; only the bulb and the dealt moment react to scroll.
