---
name: Mortin
description: Memory for coding agents, sealed to the code.
colors:
  floor: "#0b0d10"
  floor-raised: "#14171c"
  rule-dark: "#262b33"
  rule-dark-strong: "#3a414d"
  chalk: "#e9ecf1"
  chalk-body: "#c9cfd9"
  chalk-muted: "#9aa3b2"
  paper: "#f5f6f7"
  ink: "#0b0d10"
  ink-muted: "#4a5160"
  rule: "#d5d9e0"
  tape: "#ffc915"
  tape-hi: "#ffd84d"
  tape-ink: "#6b5000"
  void: "#e5480f"
  void-on-floor: "#ff6a2b"
typography:
  display:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(42px, 5.6vw, 88px)"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(32px, 3.8vw, 56px)"
    fontWeight: 700
    lineHeight: 1.03
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Archivo, ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Big Shoulders Stencil Display, Archivo, sans-serif"
    fontSize: "15px"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "0.06em"
  stamp:
    fontFamily: "Big Shoulders Stencil Display, Archivo, sans-serif"
    fontSize: "22px"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.06em"
  code:
    fontFamily: "Martian Mono, ui-monospace, Consolas, monospace"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.6
  data:
    fontFamily: "Martian Mono, ui-monospace, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1
rounded:
  mark: "2px"
  tab: "3px"
  control: "4px"
  panel: "6px"
spacing:
  page-pad: "clamp(20px, 5vw, 64px)"
  max-width: "1240px"
  row: "16px"
  block: "56px"
  section: "72px"
components:
  button-primary:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 20px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.tape-hi}"
    textColor: "{colors.ink}"
  button-sm:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-lg:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 28px"
    height: "56px"
  command-field:
    backgroundColor: "{colors.floor}"
    textColor: "{colors.chalk}"
    typography: "{typography.code}"
    rounded: "{rounded.panel}"
    padding: "6px 6px 6px 18px"
  command-field-paper:
    backgroundColor: "#ffffff"
    textColor: "{colors.ink}"
    typography: "{typography.code}"
    rounded: "{rounded.panel}"
  custody-stamp:
    textColor: "{colors.tape-hi}"
    typography: "{typography.stamp}"
  custody-stamp-void:
    textColor: "{colors.void-on-floor}"
    typography: "{typography.stamp}"
  terminal:
    backgroundColor: "{colors.floor}"
    textColor: "{colors.chalk}"
    rounded: "{rounded.panel}"
    padding: "22px"
  terminal-tab-selected:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.tab}"
    height: "44px"
---

# Design System: Mortin

## Overview

**Creative North Star: "The Evidence Room"**

Every memory is an exhibit. The site is a black evidence-room floor (the live Three.js scene behind all content) on which white write-on exhibit tags hang from a rail on string, sealed with yellow evidence tape across a code excerpt. When the code changes, the tape tears, a dark amber VOID residue shows on the tag, and a burning orange WITHHELD stamp lands over the code. Everything else is the paperwork of that room: ruled custody logs with times and signatures, a case-file ledger on white log paper, footnoted findings signed by the examiner.

Density is calm and procedural. Dark floor sections carry the narrative (hero, custody log, close); bright paper sections carry the proof (benchmark, install). The system is flat: depth belongs to the 3D scene alone, and the HTML layer is ink, rules and tape. Type does three distinct jobs and never swaps them: a tight grotesk for statements, stencil caps for labels and stamps, mono only for code and log data.

**Key Characteristics:**
- Black and yellow: black floor and white paper alternate; yellow tape is the only accent that acts. No blue anywhere.
- Red means one thing: a broken seal or a false memory.
- Ruled rows (hairline borders, a 2px ink head rule) instead of cards.
- Stencil caps for every label, stamp, exhibit number and table head.
- No glow, no glass, no colour gradients, no elevation shadows.

## Colors

A two-surface evidence palette (black floor, white log paper) with a single yellow tape accent and a reserved red for failure.

### Primary
- **Evidence Tape Yellow** (tape): primary actions, the selected terminal tab, the ledger badge for Mortin's own row, Mortin's column in the case table (tinted at 16%), argument highlights in terminal bodies, the tape band, text selection, and the logo (the Mortin bolt with its plug base, yellow on black). Black ink on it, never white.
- **Tape Highlight** (tape-hi): button hover, the focus ring on the floor, and the custody stamps set on the floor.
- **Tape Amber Ink** (tape-ink): the yellow voice where text sits on paper (the examiner's signature, Mortin's column head in the case table, the "changed" entry in the tag's custody log) and the VOID residue left on the tag when the tape tears (85% opacity), because yellow itself fails contrast on white.

### Secondary
- **Void Red** (void): withheld memories and false memories only: the WITHHELD stamp pressed over the code excerpt in the scene, the "served a false memory" marker, competitors' false-memory meters.
- **Void Red on Floor** (void-on-floor): the lifted variant used where void text sits on the black floor (the WITHHELD stamp), for legibility.

### Neutral
- **Evidence Floor** (floor): page background, the WebGL scene background, terminal and command fields. Also the ink colour on paper (ink shares the value).
- **Raised Floor** (floor-raised): reserved one step above the floor.
- **Floor Rule** (rule-dark) and **Strong Floor Rule** (rule-dark-strong): hairlines on the floor; the strong rule outlines the command field and colours the scrollbar.
- **Chalk** (chalk), **Chalk Body** (chalk-body), **Chalk Muted** (chalk-muted): heading, running text and secondary text on the floor (muted holds 7.6:1).
- **Log Paper** (paper), **Ink** (ink), **Ink Muted** (ink-muted), **Paper Rule** (rule): the bright-section surface, its text (muted holds 7.4:1) and its ruled lines.

### Named Rules
**The Tape Carries Black Ink Rule.** Yellow is a surface for black text. Text that needs to read as yellow on paper uses tape amber ink; yellow on the floor is reserved for stamps and focus.

**The Orange Means Broken Rule.** burning orange marks a withheld or false memory, and nothing else. It never decorates and never marks Mortin's own results.

**The Black And Yellow Rule.** The brand is the yellow Mortin bolt, a lightning bolt ending in a plug, on black. Accents are tape yellow, its amber ink, and burning orange as a hint (the bolt's bevel and live glow, link underlines, anything broken); blue is not part of the palette.

**The Bolt Is The Seal Rule.** In the 3D scene each memory tag is clasped by an extruded Mortin bolt plugged into its tape. It breathes a soft orange glow while the memory is valid and pops out when the code changes; the glow never appears on anything else.

## Typography

**Display Font:** Archivo (with ui-sans-serif, system-ui)
**Label Font:** Big Shoulders Stencil Display (with Archivo)
**Mono Font:** Martian Mono (with ui-monospace, Consolas)

**Character:** A dense, tightly tracked grotesk states the claim; stencil caps label it the way an exhibit is stencilled; mono records the raw evidence. All three are self-hosted variable fonts.

### Hierarchy
- **Display** (700, clamp(42px, 5.6vw, 88px), 0.98): the hero h1, max 11ch. The install page h1 runs clamp(40px, 5vw, 76px).
- **Headline** (700, clamp(32px, 3.8vw, 56px), 1.03): section heads on paper; custody and close heads use the same tight band (clamp 32-54px and 36-72px).
- **Title** (700, 24px, 1.15): custody entry heads, case-table head (22px), doc section heads (26px).
- **Body** (400, 17px, 1.6): running text, 46-70ch measure. The hero lede steps to clamp(17px, 1.3vw, 19px), max 48ch.
- **Label** (800 stencil, 13-15px, 0.06em, uppercase): table heads, terminal tabs, mobile ledger labels.
- **Stamp** (800 stencil, 16-22px, 0.06em, uppercase): custody stamps (RECORDED, CHECKED, MOVED, WITHHELD), log signatures, F-numbers, the examiner signature; the tape band runs at 18px with 0.14em tracking.
- **Code / Data** (Martian Mono 400, 12-15px): commands, terminal bodies (12.5px/1.8), timestamps, meter values with tabular numerals, copy feedback.

### Named Rules
**The Three Voices Rule.** Grotesk states, stencil labels, mono records. Mono never sets a label or a heading; stencil never sets running text.

**The Tight Display Rule.** Headings sit at 700 with negative tracking (-0.02em to -0.04em) and balanced wrapping; they are short and claim-shaped.

## Layout

One centred column, width min(100% - 2 x page-pad, 1240px), with page-pad clamp(20px, 5vw, 64px). Paired content splits on 12ths: hero 6/6 (text left, the scene's hanging tag right), benchmark head 7/5, install 5/7, docs 7/5 with a sticky side panel at top 96px. Everything collapses to one column below 1024px.

The hero and close each fill 100svh. The custody log gives every entry 88svh so the scene can play one state per entry while the ruled row rides the scroll. Paper sections pad clamp(72-144px) vertically; blocks inside them are 56-72px apart, rows 14-22px.

Below 761px the nav links hide, the ledger becomes stacked rows with stencil labels, and custody rows drop their time column into a top line. On tall viewports (aspect below 17/20) text sits in the lower half because the scene hangs the tag in the upper half; the CSS threshold matches the scene's portrait framing. Below 481px the command field wraps and its button fills the width.

## Elevation & Depth

The HTML layer is flat. Depth lives only in the fixed WebGL scene behind it: a lit wall, a metal rail, and canvas-textured exhibit tags with eyelets and string, lit by a hemisphere light, a white key and a faint warm fill. Content separates from the scene by opaque floor or paper backgrounds and by rules, never by shadow.

The two box-shadows in the source are 1-1.5px inset strokes (Mortin's meter bar, Mortin's case marker), used as outlines, not elevation.

### Named Rules
**The Flat Paperwork Rule.** Paper, ink and tape lie flat. Anything that floats is in the 3D scene.

## Shapes

Corners are nearly square: 2px for markers and the ledger badge, 3px for terminal tabs, 4px for buttons, 6px for command fields, terminal and the doc side panel. Nothing is pill-shaped.

Structure is drawn with rules: 1px hairlines between rows, a 2px ink rule over table heads and findings, a 1px chalk top rule over each custody row, a dashed rule above each signature. Tape is the one shape allowed to sit off-axis: the tape band at -1.2deg, Mortin's ledger badge at -1.5deg.

## Components

### Buttons
Blunt, tape-coloured, one kind.
- **Shape:** near-square (4px).
- **Primary:** tape yellow with black ink, Archivo 700 15px, 48px tall, 20px side padding; sizes 40px/14px and 56px/17px.
- **Hover / Focus:** hover lifts to tape highlight; press scales to 0.97 over 120ms; focus is a 2px tape-highlight outline offset 3px (ink on paper).
- There is no secondary or ghost button; secondary actions are underlined text links.

### Command field
The install command as a copyable exhibit: a floor-coloured field with a strong floor rule outline (6px corners), the command in mono with a muted `$ ` prompt, and the primary button docked inside. A paper variant uses a white field, paper rule outline and ink text. A mono line below announces the copy result politely.

### Navigation
A fixed 64px bar (56px on phones) on 94% floor with a bottom floor rule. Over paper sections it switches to 96% paper with ink and paper rule, crossfading in 240ms. Wordmark: the yellow bolt-and-plug mark (16x34px, plug ribs cut in floor colour) beside "Mortin" in Archivo 700, tape yellow; over paper the mark takes an ink outline and the word turns ink. Links underline by drawing a 1px line left to right on hover (260ms, ease-out). The small primary button sits at the end.

### Custody log entry (signature)
A ruled log row on the floor: a 92px left column with a mono timestamp above a stencil stamp in tape highlight (WITHHELD in void-on-floor), and a body with a 24px title, chalk-body text, and a signature line in mono reading "Signed" followed by the signer in stencil caps, above a dashed rule.

### Case-file ledger and meters
A table on paper with stencil heads over a 2px ink rule and hairline rows. Each value is a 10px flat meter that fills left to right over 1100ms with an 90ms stagger when scrolled in, coloured ink, or void when a tool served false memories; the value prints in mono tabular numerals with a small muted note. Mortin's own row is marked by a rotated tape badge on its name.

### Findings footnotes
F-numbered rows (stencil 20px, muted) beneath a 2px ink rule, each with a bold ink lead and muted body, closed by a right-aligned examiner signature in stencil caps and tape amber ink.

### Terminal
A floor panel (6px) with stencil-caps tabs; the selected tab is tape with ink. Bodies are mono 12.5px/1.8 with muted comments and tape-yellow argument highlights.

### Tape band
An edge-to-edge strip of evidence tape on paper between paper sections, rotated -1.2deg, repeating the seal slogan in stencil caps at 0.14em. Decorative and hidden from assistive tech.

### Motion
Entrances rise 16px and fade (700-900ms, cubic-bezier(0.16, 1, 0.3, 1), 80ms stagger). State changes are physical and happen once: swing, peel, fill. Reduced motion removes transitions and animation and shows content in place.

## Do's and Don'ts

### Do:
- **Do** put black ink on tape yellow, and use tape amber ink (#6b5000) when the yellow voice must sit as text on paper.
- **Do** separate content with ruled lines: 1px hairlines for rows, a 2px ink rule over table heads and findings.
- **Do** set labels, stamps, exhibit numbers and table heads in Big Shoulders Stencil Display, 800, uppercase, 0.06em.
- **Do** keep Martian Mono for commands, timestamps, signatures' "Signed" prefix and numeric data, with tabular numerals for figures.
- **Do** alternate black floor sections for narrative and white paper sections for proof.
- **Do** let the 3D scene be the only source of depth and imagery; textures are drawn live on canvas.

### Don't:
- **Don't** use burning orange for anything except a withheld or false memory.
- **Don't** introduce blue or any second accent hue; the palette is black, white and yellow, with red reserved.
- **Don't** add glow, glass, backdrop blur or colour gradients.
- **Don't** give HTML surfaces drop shadows or floating cards; use rules and flat panels.
- **Don't** set labels or headings in mono, or running text in stencil.
- **Don't** round past 6px or use pill shapes.
- **Don't** add a second button style; secondary actions are underlined links.
