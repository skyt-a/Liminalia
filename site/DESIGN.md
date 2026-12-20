---
name: Liminalia website
version: alpha
description: Theme, typography, layout and interaction guidelines for the Japanese and English website.
theme_modes: [light, dark]
tokens:
  colors:
    light:
      surface: "#f8f7fc"
      surface_container: "#ffffff"
      surface_glass: "rgba(255, 255, 255, 0.86)"
      surface_tint: "rgba(91, 118, 245, 0.11)"
      hairline: "rgba(28, 25, 58, 0.10)"
      on_surface: "#16172a"
      on_surface_muted: "#525470"
      accent_text: "#4c62e6"
      primary: "#5b76f5"
      primary_hover: "#4c64e6"
      gradient_end: "#b878ae"
      focus: "#5b76f5"
      success: "#0d7a6e"
    dark:
      surface: "#0c0d18"
      surface_container: "#151629"
      surface_glass: "rgba(20, 21, 38, 0.78)"
      surface_tint: "rgba(108, 132, 255, 0.20)"
      hairline: "rgba(232, 230, 250, 0.12)"
      on_surface: "#f4f3fc"
      on_surface_muted: "#a3a4c2"
      accent_text: "#b4c0ff"
      primary: "#6c84ff"
      primary_hover: "#859aff"
      gradient_end: "#c986be"
      focus: "#859aff"
      success: "#2dd4bf"
  typography:
    body: '"Zen Kaku Spacing", "Zen Kaku Gothic New", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Noto Sans JP", "Noto Sans CJK JP", Meiryo, system-ui, sans-serif'
    mono: '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono", monospace'
    serif: '"Hiragino Mincho ProN", "Yu Mincho", serif'
    scale_px: [14, 16, 24, 36]
  spacing:
    gutter: "clamp(20px, 4.4vw, 56px)"
    header: "68px"
  radii:
    text: "4px"
    part: "8px"
    box: "14px"
    large: "20px"
    pill: "999px"
  borders:
    base: "0.5px"
  motion:
    ease_out: "cubic-bezier(0.22, 1, 0.36, 1)"
---

# Liminalia website

A new visitor should be able to play a short scene, see how it was made and find the download. A returning author should be able to open a guide or reference page and get back to writing.

This guide covers the Japanese and English website. For the application itself, see the [Studio design guide](../DESIGN.md). Game menus and dialogue windows follow the [screen template guide](../docs/design/screen-templates.md).

## Where to make a change

| Area | Source |
| --- | --- |
| Theme, typography, navigation, buttons and article styles | [site.css](src/styles/site.css) |
| Shared document shell, language switcher and theme selection | [Base.astro](src/layouts/Base.astro) |
| Homepage in both languages, including the game and Studio demo | [Home.astro](src/components/Home.astro) |
| Guides, chapters and technical reference | [Doc.astro](src/layouts/Doc.astro), [Chapter.astro](src/layouts/Chapter.astro), [SpecDoc.astro](src/components/SpecDoc.astro) |
| Page actions and search | [PageActions.astro](src/components/PageActions.astro), [SearchPage.astro](src/components/SearchPage.astro) |
| Browser playground | [try.css](src/styles/try.css) |

## Color and theme

Use the semantic properties in `site.css`. The YAML above records their default values. The site follows the system color scheme unless a visitor chooses light or dark. Keep the dark system preference and explicit `:root[data-theme="dark"]` rules in sync. An explicit light choice must work on a dark system.

| Use | CSS properties | Example |
| --- | --- | --- |
| Page and raised surfaces | `--bg`, `--bg2`, `--surface-glass` | Article, cards, navigation over scrolling content |
| Text | `--ink`, `--sub` | Body copy, captions and supporting text |
| Navigation and selection | `--acc`, `--tint`, `--focus` | Link text, current section and keyboard focus |
| Primary actions | `--fill`, `--fill-hover`, `--prism` | The download link uses a 135-degree gradient from `--fill` to `--prism` |
| Status | `--teal`, `--amber` | Pair a result or warning with explicit text |
| Dividers and corners | `--line`, `--hair`, `--r-text`, `--r-part`, `--r-box`, `--r-big` | Use the 0.5px hairline between related rows. Reserve large radii for previews and major surfaces |

The opening section follows the theme. The game keeps its own art and colors. The MCP section, closing image and code blocks use dark surfaces in both themes. Use the `--stage-*` text colors on dark backgrounds and check focus rings against the local surface.

## Homepage

Start with a centered heading, a short description and two adjacent actions for downloading Studio and opening it in the browser. Let the actions wrap on narrow screens. Keep the playable scene directly below them. The scene is the first demonstration of what an author can make.

- **Play** (`#play`). Keep the poster visible until the reader starts the game. Preserve the 16:9 viewport, separate play and sound controls, and the visible keyboard focus indicator. The frame has a 24px outer radius, 16px inner radius and `blur(20px) saturate(145%)` on the surrounding glass.
- **Show the editor** (`#studio`). Use the existing segmented control to switch between script editing and syntax checks. Keep the highlighted segment, `aria-pressed`, hint and visible panel in sync.
- **Explain the workflow** (`#agents`, `#ai-playtest`, `#ai`). Show how an author reviews edits, reads test-play feedback and connects tools using MCP. Keep examples short enough to understand beside the corresponding screen.
- **Help visitors choose the next step** (`#player`, `#demos`, `#ship`, `#learn`). Use headings and dividers to organize player features, examples, distribution options and tutorials. End with a direct action over the closing image.

## Layout and typography

The standard page wrapper is 1360px wide at most. On the homepage, the header, content sections and opening scene have different maximum widths.

| Element | Maximum width | Behavior |
| --- | ---: | --- |
| `.site-head.on-stage .head-in` | 1440px | Fixed over the opening section. Starts transparent and gains a translucent background on scroll or when the menu opens |
| `.home-wrap` | 1320px | Align section text, screenshots and lists to the same gutters |
| `.stage-wrap` | 1240px | Keep the game centered and use the available width |
| `.stage-copy` | 960px | Limit the headline width independently of the game |

Use `--px` for horizontal padding and account for device safe areas. The ordinary site header is sticky. Keep the browser Studio link separate from the scenario playground in both the header and the mobile menu. At widths up to 1199px, the navigation menu replaces the desktop links. At 1040px and below, the homepage's split sections and lists stack. At 760px and below, the header shrinks from 68px to 60px and the GitHub link and language switch move into the menu.

- **Reading pages.** Use `--font` for prose and controls. The default body is 16px with a 1.85 line height. The shared scale is 14, 16, 24 and 36px. Use `--mono` for commands, paths and code. Allow long examples to scroll within their container.
- **Homepage.** The hero heading uses a fluid size with separate rules for Japanese and English. Below it, use `--t-h2` for section titles, `--t-body` for paragraphs and subheadings, and `--t-sm` for labels. At the default font size these are 28–40px, 16px and 14px. Use weight to distinguish a subheading from its paragraph.
- **Labels.** Name the action and its result. Use sentence case in English and the [Japanese terminology guide](../docs/design/wording.md) for Japanese. Keep headings free of decorative labels. Check both languages for awkward wraps before inserting manual breaks. The build adds Japanese phrase breaks through [phrase-breaks.mjs](scripts/phrase-breaks.mjs).

## Interaction and review

- Keep the skip link and the 2px `:focus-visible` outline usable. Ensure the fixed header clears the destination when a reader follows a heading link.
- Keep the primary download target at least 48px tall. The Studio switch uses 40px buttons and a 44px minimum on coarse pointers. Make every action available without hover.
- **How-to demos.** Link a WebP poster to its silent MP4 with `[![caption](/video/howto/name.webp)](/video/howto/name.mp4)`. Record the effect with `pnpm exec tsx site/scripts/howto-clips.ts name`. Keep playback controls visible on interaction. Only loop visible clips when motion is allowed. Keep flashes, shakes and other intense effects on manual playback in `src/scripts/howto-clips.ts`.
- Reveal below-the-fold content only when motion is allowed. The native scroll animation and the IntersectionObserver fallback must both leave content readable with reduced motion.
- Test the opening scene, theme switch, menu, language switch, keyboard navigation and Studio switch at desktop and phone widths. Check contrast on the rendered gradient or image. A single swatch cannot establish contrast across a translucent surface.

Run [the site checks](../CONTRIBUTING.md) from the repository root. For a local preview, run `pnpm --dir site run dev` and inspect `/`, `/en/`, a guide and a reference page.
