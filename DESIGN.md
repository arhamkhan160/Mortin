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
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "8px"
    padding: "0 20px"
    height: "44px"
  command-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "8px"
    padding: "6px 6px 6px 18px"
  nav:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    height: "72px"
  terminal:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "12px"
  ledger-row:
    backgroundColor: "{colors.inverse-bg}"
    textColor: "{colors.inverse-ink}"
    padding: "12px 0"
---

# Design System: Mortin

<!-- impeccable:design-map -->
Name: Mortin
Colors: primary: accent #ffc915; secondary: burn #ff6a1a; secondary: burn-ink #b8400a; neutral: bg #0c0b09; neutral: surface #17150f; neutral: ink #f3efe6; neutral: inverse-bg #f3efe6 (+5 more in the frontmatter)
Components: primary button (Get Mortin), secondary link button, command field, centred nav, ledger row, bulb state label, terminal tabs (snippets in the sidecar)
Don't:
- Add a second accent colour or use orange as a fill.
- Fade sections in on scroll; only the bulb and the dealt moment react to scroll.
Do:
- Keep every figure traceable to the benchmark files.
- Keep words off the 3D object.
Map: web/public/kit/
Map: web/src/bulb.js
Map: bench/results/hallucination-cases.md
Full: .impeccable/design-full.md (read a section when you need its detail)
