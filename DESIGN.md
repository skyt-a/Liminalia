---
name: Liminalia Studio
version: 2.1.0
description: Layout, visual styles and interaction guidelines for the Studio editor, desktop app and phone interface.
theme_modes: [light, dark]
tokens:
  colors:
    light:
      canvas: "#f5f4fb"
      orb_primary: "rgb(91 118 245 / 0.16)"
      orb_secondary: "rgb(184 120 174 / 0.17)"
      orb_warm: "rgb(138 119 210 / 0.10)"
      glass_pane: "rgb(255 255 255 / 0.88)"
      glass_surface: "rgb(255 255 255 / 0.94)"
      glass_elevated: "rgb(255 255 255 / 0.94)"
      glass_subtle: "rgb(241 239 250 / 0.72)"
      glass_border: "rgb(28 25 58 / 0.09)"
      glass_border_strong: "rgb(28 25 58 / 0.15)"
      glass_specular: "rgb(255 255 255 / 0.96)"
      ink_primary: "#16172a"
      ink_secondary: "#565874"
      accent_solid: "#5b76f5"
      accent_hover: "#4c64e6"
      accent_prism_end: "#b878ae"
      accent_text: "#4c62e6"
      accent_wash: "rgb(91 118 245 / 0.12)"
      accent_line: "rgb(91 118 245 / 0.34)"
      warm_glow: "#b878ae"
      danger: "#dc2626"
      danger_wash: "rgb(220 38 38 / 0.11)"
      warning: "#b45309"
      warning_wash: "rgb(245 158 11 / 0.16)"
      success: "#047857"
      success_wash: "rgb(16 185 129 / 0.14)"
      stage: "#090d16"
    dark:
      canvas: "#0c0d18"
      orb_primary: "rgb(91 118 245 / 0.22)"
      orb_secondary: "rgb(184 120 174 / 0.20)"
      orb_warm: "rgb(138 119 210 / 0.12)"
      glass_pane: "rgb(20 21 37 / 0.84)"
      glass_surface: "rgb(25 26 45 / 0.90)"
      glass_elevated: "rgb(29 30 53 / 0.90)"
      glass_subtle: "rgb(13 14 26 / 0.64)"
      glass_border: "rgb(232 230 250 / 0.11)"
      glass_border_strong: "rgb(232 230 250 / 0.18)"
      glass_specular: "rgb(255 255 255 / 0.14)"
      ink_primary: "#f4f3fc"
      ink_secondary: "#9fa0be"
      accent_solid: "#6c84ff"
      accent_hover: "#8196ff"
      accent_prism_end: "#c986be"
      accent_text: "#a5b4fc"
      accent_wash: "rgb(108 132 255 / 0.20)"
      accent_line: "rgb(138 156 255 / 0.42)"
      warm_glow: "#d494ca"
      danger: "#fca5a5"
      danger_wash: "rgb(239 68 68 / 0.18)"
      warning: "#fcd34d"
      warning_wash: "rgb(245 158 11 / 0.18)"
      success: "#6ee7b7"
      success_wash: "rgb(16 185 129 / 0.18)"
      stage: "#0c0d18"
  typography:
    display: '"Zen Old Mincho", "Hiragino Mincho ProN", "Yu Mincho", serif'
    body: '"Zen Kaku Spacing", "Zen Kaku Gothic New", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif'
    mono: '"JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace'
    scale_px: [12, 14, 20, 36]
  spacing:
    shell_padding: "10px"
    pane_gap: "10px"
  radii:
    sm: "8px"
    md: "10px"
    lg: "14px"
    xl: "18px"
    pane: "18px"
    pill: "999px"
  borders:
    base: "0.5px"
  blur:
    pane: "none"
    floating: "blur(12px) saturate(1.3)"
  motion:
    ease_out: "cubic-bezier(0.22, 1, 0.36, 1)"
    ease_in_out: "cubic-bezier(0.65, 0, 0.35, 1)"
---

# Liminalia Studio

Authors should always be able to match the line they are editing to the scene in the preview. When they open an AI suggestion, keep the affected lines in view and show whether the changes have been applied to the script.

This guide covers the authoring tools. For in-game menus and dialogue windows, see the [screen template guide](docs/design/screen-templates.md). The [website design guide](site/DESIGN.md) covers the public site.

## Where to make a change

| Area | Source |
| --- | --- |
| Shared colors, typography, spacing and buttons | [style.css](packages/studio/src/client/style.css) |
| Application shell, navigation and top bar | [shell.tsx](packages/studio/src/client/app/shell.tsx), [rail.tsx](packages/studio/src/client/app/rail.tsx), [topbar.tsx](packages/studio/src/client/app/topbar.tsx) |
| Editor columns, panel visibility and resizing | [desk.tsx](packages/studio/src/client/app/desk.tsx), [layout-actions.ts](packages/studio/src/client/app/layout-actions.ts) |
| View-specific styles and load order | [main.ts](packages/studio/src/client/main.ts) imports `views-*.css` and [motion.css](packages/studio/src/client/motion.css) |
| Phone editor | [mobile.tsx](packages/studio/src/client/app/mobile.tsx), [views-mobile.css](packages/studio/src/client/views-mobile.css) |
| Desktop welcome, export and update screens | [pages.css](packages/studio-desktop/src/pages/pages.css), [theme.ts](packages/studio-desktop/src/pages/theme.ts) |
| Browser start screen and sprite position editor | [entry.css](packages/studio-mobile/src/app/entry.css), [caster.css](packages/web/src/caster/caster.css) |

## Color and surfaces

Use CSS custom properties in components. The YAML above records the default values from `:root` and `:root.dark-theme` in `style.css`. Theme switching and interface zoom are handled in `layout-actions.ts`.

| Role | CSS properties | Usage |
| --- | --- | --- |
| Canvas | `--canvas-bg`, `--orb-a`, `--orb-b`, `--orb-c` | Layer radial gradients on `body`. Apply the [scene color](packages/studio/src/client/scene-ambient.ts) only to the background through `--scene-ambient`. |
| Text | `--ink`, `--ink2` | Use primary text for editable content and secondary text for file names and line numbers. The game controls the colors inside the preview. |
| Panels | `--glass-surface`, `--glass-pane`, `--shadow-pane` | Use the more opaque surface for the script and top bar, and the more translucent pane for the right panel. Keep `--blur-pane` at `none` for ordinary panels. |
| Menus and dialogs | `--bg-glass-strong`, `--blur-glass`, `--shadow-pop`, `--shadow-dialog` | Keep items legible over text and images. Check them with backdrop blur disabled. |
| Primary actions and selection | `--ac-solid`, `--ac-prism`, `--ac`, `--ac-soft` | Use a 135-degree gradient for primary actions such as Test play. Use accent text for links and a subtle fill with a state indicator for selected items. |
| Errors, warnings and success | `--mark`, `--warn`, `--ok` | Pair color with a label or icon so authors can distinguish a failed save from a successful one. |

For script commands, use `--c-bg` for backgrounds, `--c-bgm` for music, `--c-se` for sound effects and `--c-ch` for character sprites. Use the `-t` variant for text and `-s` for subtle backgrounds. Honor custom character colors where supported.

Plugin interfaces depend on public properties such as `--sheet`, `--paper`, `--el`, `--rule` and `--cue`. Preserve their names and roles when changing the underlying palette.

## Editor layout

### Desktop

- At default zoom, allow 10px around the workspace and between panels. The navigation rail is 54px wide and the top bar is 54px tall. Both dimensions scale with `--zoom`.
- The default `.desk` grid places Scenes, Script and Preview from left to right. The AI panel adds a column to the left of the script. Check the layout with Scenes or Preview closed and with the AI conversation expanded.
- The script column uses `minmax(320px, 1fr)` in the default grid. With AI open, let the script shrink to 240px when the other panels reach their minimum widths. Preserve preferred panel widths across resizes. Align each 10px splitter with its grid line and keep the visible divider thin. Limit the parts palette to 42% of the editor so the text and drag targets remain accessible.
- The `.stage-box` frames the game on a dark background. Its default aspect ratio is 16:9. Preserve the game's colors and artwork at other aspect ratios and in a separate preview window. When Studio loses focus, pause the repeating click indicator in its embedded preview. Keep playback, separate preview windows and test play independent of this optimization.

### Phone

- Set outer padding and panel gaps to zero in `.studio.is-mobile`. Use `--vvh` for the visible viewport height, with `100dvh` as the fallback. Add safe area insets to the top and bottom bars.
- In portrait, the header is 48px tall and the bottom navigation is 56px tall before safe area insets. Navigation has four columns, or five when the AI tab is visible. In landscape, both bars start at 44px.
- Use 16px text in input fields and the CodeMirror editor. Hide bottom navigation while the software keyboard is open. Keep the current line, text under composition and confirmation controls visible during Japanese input.

## Typography and controls

Follow the [font definitions](packages/studio/src/client/fonts.css). Use `--body` for controls, `--display` for project titles and `--mono` for code and paths. The main interface uses four sizes at default zoom. The script editor has its own text settings, and phone inputs use the size above.

| Property | Size | Typical use |
| --- | ---: | --- |
| `--fs-s` | 12px | Line numbers, status and metadata |
| `--fs-m` | 14px | Body text, buttons and input fields |
| `--fs-l` | 20px | View and dialog headings |
| `--fs-xl` | 36px | Large titles |

- The desktop welcome screen and sprite position editor define their own 12, 14 and 16px scale. In both stylesheets, `--fs-l` is 16px.
- Use `--line` (0.5px) for borders. Typical corner radii are 8px or 10px for controls, 14px for cards, 18px for main panels and 20px for standard dialogs.
- Use a 2px outline for keyboard focus. Distinguish selected, hovered and disabled controls. Give icon-only buttons an accessible name that describes the action.
- Follow the [Japanese wording guide](docs/design/wording.md). Keep action names consistent across languages, including Script (シナリオ), Preview (プレビュー) and Test play (テストプレイ). Use Japanese commas or spaces for lists. Put longer explanations behind a disclosure control.

## Motion and review

Switch tab content immediately and animate only the selection indicator. Allow about 200ms for the indicator to move and 180ms for dialogs to appear. Open quick search and context menus immediately. Place new motion effects inside `prefers-reduced-motion: no-preference`.

1. Follow the [development instructions](CONTRIBUTING.md) to open a disposable project. Compare the script, selected line, preview and dialogs in light and dark themes.
2. Toggle Scenes and the AI panel, resize the panels and change the interface zoom. Check that long file names and English labels leave adjacent actions accessible.
3. Navigate by keyboard, close a dialog and verify that focus returns to the control that opened it. Repeat with reduced motion enabled.
4. On a phone, rotate the screen, enter Japanese text and save. See the [Studio guide](docs/studio.md) and [mobile guide](docs/studio-mobile.md) for differences between desktop Studio, a phone connected over LAN and the standalone browser editor.
