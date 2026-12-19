<div align="center">
  <a href="https://liminalia.skyta.dev/en/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://liminalia.skyta.dev/brand/logo-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://liminalia.skyta.dev/brand/logo.svg">
      <img alt="Liminalia" src="https://liminalia.skyta.dev/brand/logo.svg" width="360" height="72">
    </picture>
  </a>

  <p><a href="README.md">日本語</a> | <strong>English</strong></p>

  <p><strong>Talk your visual novel through with AI — an open-source visual novel engine and authoring suite</strong></p>

  <p>
    Built with TypeScript, featuring the Studio desktop and browser editor, the <code>lim</code> CLI, a VS Code extension, and an MCP server.<br>
    Export commercial games to web, Mac, Windows, Linux, Android, and iOS while keeping your game source private.
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/en/"><img alt="Website" src="https://img.shields.io/badge/Website-liminalia.skyta.dev-5b76f5?style=flat-square"></a>
    <a href="https://liminalia.skyta.dev/en/download/"><img alt="Liminalia Studio" src="https://img.shields.io/badge/Studio-Mac_%2F_Windows_%2F_Web-4f46e5?style=flat-square"></a>
    <a href="https://www.npmjs.com/package/@liminalia/cli"><img alt="@liminalia/cli on npm" src="https://img.shields.io/badge/npm-%40liminalia%2Fcli-2563eb?style=flat-square"></a>
    <a href="https://www.npmjs.com/package/@liminalia/sdk"><img alt="@liminalia/sdk on npm" src="https://img.shields.io/badge/npm-%40liminalia%2Fsdk-2563eb?style=flat-square"></a>
    <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia"><img alt="VS Code Marketplace" src="https://img.shields.io/badge/VS_Code-Marketplace-7c3aed?style=flat-square"></a>
    <a href="https://open-vsx.org/extension/liminalia/liminalia"><img alt="Open VSX" src="https://img.shields.io/badge/Open_VSX-Extension-7c3aed?style=flat-square"></a>
    <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-0d9488?style=flat-square"></a>
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/en/">Website</a> /
    <a href="https://liminalia.skyta.dev/en/download/">Download</a> /
    <a href="https://liminalia.skyta.dev/en/try/">Try in browser</a> /
    <a href="https://liminalia.skyta.dev/en/tutorial/">Tutorial</a> /
    <a href="https://liminalia.skyta.dev/en/guide/">Studio guide</a> /
    <a href="https://liminalia.skyta.dev/en/reference/">Reference</a> /
    <a href="https://liminalia.skyta.dev/en/plugins/">Plugins</a> /
    <a href="https://liminalia.skyta.dev/en/migrate/">Migrate</a>
  </p>

  <p>
    <a href="https://liminalia.skyta.dev/en/">
      <img alt="Liminalia Studio script editor and live preview" src="https://liminalia.skyta.dev/studio-mock/en.webp" width="920">
    </a>
  </p>
</div>

---

## Contents

- [Features](#features)
- [Tools and packages](#tools-and-packages)
- [Getting started](#getting-started)
- [Project layout and script example](#project-layout-and-script-example)
- [Command line (`lim`)](#command-line-lim)
- [Exporting games](#exporting-games)
- [Plugins and migration](#plugins-and-migration)
- [Monorepo structure](#monorepo-structure)
- [Documentation](#documentation)
- [Development](#development)
- [License](#license)

---

## Features

- **Readable `.lim` scripts with static checks before test play**
  Each line has a single, self-contained meaning. Unknown sprite variants, missing jump labels, times without units, and broken asset paths are caught before running the game, complete with line numbers and suggested fixes ([Format specification](docs/design/format.md)).
- **One project format across every workflow**
  Edit visually in **Liminalia Studio**, write in your own editor with the **VS Code extension** and the **`lim` CLI**, or collaborate with local **AI agents**. Every tool reads and writes the same `.lim` script files, `liminalia.json`, and `cast.json`. You can also build a game from start to finish without using AI at all.
- **DOM and CSS typography with built-in system screens**
  A dependency-clean TypeScript player with zero jQuery. Renders text and ruby annotations directly with browser layout, and ships with a title screen, save and load slots with thumbnails, the log, auto mode, skip mode, Settings, a quick menu, extras (CG gallery, scene replay, music room, achievements, glossary), multi-language switching, sequential voice playback, lip-sync and blinking, NVL mode, particles, gamepad navigation, and touch controls.
- **Plain-JSON state and automated verification**
  Variables, backgrounds, sprites, active audio, and RNG seeds live in serializable JSON data. Jump straight to the exact runtime state of any line ("Play from here"), and automate script tests (`.limtest`), the all-routes test, save compatibility checks, and multi-language text overflow detection.
- **Local AI agent collaboration and MCP server**
  Select lines or scenes in Studio to consult Claude Code, Codex, Gemini CLI, or another local agent on your machine; rewrites run in an isolated working copy so you can review inline diffs and adopt only what you want. Run `lim mcp` to expose syntax checks, route reachability, and screenshot capture over MCP ([MCP guide](docs/mcp.md)).

<table>
  <tr>
    <td width="50%" valign="top">
      <img alt="Liminalia Studio Check screen" src="https://liminalia.skyta.dev/studio-mock/check-en.webp">
      <p align="center"><sub>Static checks, one-click fixes, the all-routes test, character counts, and spelling variant detection</sub></p>
    </td>
    <td width="50%" valign="top">
      <img alt="Liminalia browser player screen" src="https://liminalia.skyta.dev/shots/en/g4-smile.webp">
      <p align="center"><sub>DOM and CSS presentation, sprite transitions, and customizable built-in system screens</sub></p>
    </td>
  </tr>
</table>

---

## Tools and packages

Pick the tools that match how you write and ship visual novels.

<table>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://liminalia.skyta.dev/en/download/">
        <img alt="Liminalia Studio" src="https://liminalia.skyta.dev/brand/icon-128.png" width="44" height="44">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://liminalia.skyta.dev/en/download/">Liminalia Studio</a></strong> (Desktop &amp; browser editions)<br>
      All-in-one visual novel editor requiring no terminal setup. Includes script editing with live preview, a scene flowchart, sprite positioning, syntax checks, the all-routes test, local AI consultation, AI test play, and one-click export.<br>
      <sub>
        <a href="https://liminalia.skyta.dev/en/download/">Download (Mac / Windows)</a> /
        <a href="https://github.com/skyt-a/liminalia-releases/releases/latest">GitHub Releases</a> /
        <a href="https://liminalia.skyta.dev/en/try/">Try in browser</a> /
        <a href="https://liminalia.skyta.dev/en/guide/">Studio guide</a> /
        Source: <a href="packages/studio-desktop"><code>packages/studio-desktop</code></a>, <a href="packages/studio"><code>packages/studio</code></a>, <a href="packages/studio-mobile"><code>packages/studio-mobile</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://www.npmjs.com/package/@liminalia/cli">
        <img alt="@liminalia/cli" src="https://img.shields.io/badge/CLI-2563eb?style=for-the-badge&logo=gnubash&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://www.npmjs.com/package/@liminalia/cli"><code>@liminalia/cli</code></a></strong> (<code>lim</code> command-line tool)<br>
      Create projects, run the browser dev server (<code>lim dev</code>), validate scripts and assets (<code>lim check</code>), execute script tests (<code>lim test</code>), export to desktop, web, and mobile (<code>lim build</code>), import from other engines, and run the MCP server (<code>lim mcp</code>).<br>
      <sub>
        <a href="https://www.npmjs.com/package/@liminalia/cli">npm</a> /
        <a href="https://liminalia.skyta.dev/en/docs/start/">Start with the CLI</a> /
        <a href="docs/ci.md">CI integration</a> /
        <a href="packages/cli/README.md">Package README</a> /
        Source: <a href="packages/cli"><code>packages/cli</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia">
        <img alt="Liminalia for VS Code" src="https://img.shields.io/badge/VS%20Code-7c3aed?style=for-the-badge&logo=vscodium&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://liminalia.skyta.dev/en/vscode/">Liminalia for VS Code</a></strong> (<code>liminalia.liminalia</code>)<br>
      Language server extension for writing <code>.lim</code> scripts in VS Code, Cursor, VSCodium, and compatible editors. Provides syntax highlighting, live diagnostics, typed completion, hover documentation, Go to Definition, cross-project Rename, Quick Fix, and Play from here.<br>
      <sub>
        <a href="https://marketplace.visualstudio.com/items?itemName=liminalia.liminalia">VS Code Marketplace</a> /
        <a href="https://open-vsx.org/extension/liminalia/liminalia">Open VSX</a> /
        <a href="https://liminalia.skyta.dev/en/vscode/">Overview</a> /
        <a href="packages/vscode/README.en.md">Package README</a> /
        Source: <a href="packages/vscode"><code>packages/vscode</code></a>
      </sub>
    </td>
  </tr>
  <tr>
    <td width="108" align="center" valign="middle">
      <a href="https://www.npmjs.com/package/@liminalia/sdk">
        <img alt="@liminalia/sdk" src="https://img.shields.io/badge/SDK-0d9488?style=for-the-badge&logo=typescript&logoColor=white" height="28">
      </a>
    </td>
    <td valign="top">
      <strong><a href="https://www.npmjs.com/package/@liminalia/sdk"><code>@liminalia/sdk</code></a> and official plugins</strong><br>
      Official TypeScript SDK for authoring custom commands, foreground layer renderers, minigame screens, Studio panels, and import profiles. Official plugins for Live2D, Spine, and Remote Connect are also available.<br>
      <sub>
        <a href="https://www.npmjs.com/package/@liminalia/sdk">npm</a> /
        <a href="https://liminalia.skyta.dev/en/plugins/">Official plugins</a> /
        <a href="https://github.com/skyt-a/liminalia-plugin">Plugin repository</a> /
        <a href="docs/plugins.md">Plugin authoring guide</a> /
        <a href="packages/sdk/README.md">Package README</a> /
        Source: <a href="packages/sdk"><code>packages/sdk</code></a>
      </sub>
    </td>
  </tr>
</table>

---

## Getting started

### 1. Start with Liminalia Studio (GUI app)

No terminal or Node.js installation is required.

1. Download the Mac (`.dmg`) or Windows (`Setup.exe`) installer from the [Download page](https://liminalia.skyta.dev/en/download/), or open the zero-install [browser playground](https://liminalia.skyta.dev/en/try/).
2. Click **New Project…** on the start screen and choose a template and screen size.
3. Write scripts, preview scenes, test play, and export directly inside the app. Follow the [Tutorial](https://liminalia.skyta.dev/en/tutorial/) and [Studio guide](https://liminalia.skyta.dev/en/guide/) to learn step by step.

### 2. Start with `@liminalia/cli` from npm

Use `lim` alongside your favorite editor, Git, CI pipelines, and AI coding agents.

- **Node.js**: `22.23.4` or later on 22.x, `24.22.1` or later on 24.x, or `26.12.1` or later
- Screenshots (`lim shot`) and automated browser playthroughs (`lim playtest`) also require Chromium (`npx playwright-core install chromium-headless-shell` or `LIMINALIA_CHROMIUM`).
- The npm `@liminalia/cli` package does not bundle the Studio visual editor UI. To edit visually, open the same project folder in the [Liminalia Studio](https://liminalia.skyta.dev/en/download/) app or run from this repository as shown below.

```bash
npm install -g @liminalia/cli
lim new my-game --title "My Story" --lang en
cd my-game
lim dev              # Open the printed URL in your browser to test play
lim check --lang en  # Validate scripts, labels, sprites, and assets
lim build browser    # Export for the web
```

### 3. Run from this repository

Use the Node.js version in [`.nvmrc`](.nvmrc) and the pnpm version pinned in [`package.json`](package.json). If Corepack is unavailable, install pnpm with `npm install -g pnpm@11.25.0` and skip `corepack enable pnpm` below.

Clone the monorepo to run the engine and Studio directly from TypeScript source.

```bash
git clone https://github.com/skyt-a/Liminalia.git
cd Liminalia
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm run lim new ../my-game --title "My Story" --lang en
pnpm run lim studio ../my-game      # Launch Studio and dev server in your browser
pnpm run studio:desktop ../my-game  # Launch the Electron desktop Studio app
```

---

## Project layout and script example

A project created by `lim new` consists of plain-text JSON configs and `.lim` script files. Editor-only state, backups, and build caches stay under `.liminalia/` so game files remain clean.

```text
my-game/
  liminalia.json     Project settings (ID, title, screen size, plugins, export options)
  cast.json          Speakers and character sprites (sprite sets, variants, frames, positions)
  scenario/*.lim     Script files (subfolders supported)
  assets/            Media assets (bgimage/ fgimage/ image/ bgm/ sound/ voice/ video/ others/)
  tests/*.limtest    Automated script tests and save compatibility fixtures (optional)
  lang/*.json        Translation files for additional languages (optional)
```

### `.lim` script example

```lim
# start
@bgm quiet_night.wav volume=40
@bg library.webp time=800ms
After school, the library was quieter than usual.
@chara Shiori normal at=center
Shiori "Hello. Is this your first time in the library?"
@chara Shiori smile
Shiori "Would you like to borrow a book before you go?"
@choice
  - Borrow the star atlas -> #stars
  - Borrow the old book of fairy tales -> #tales
@end

# stars
@set game.book = "star atlas"
@chara Shiori surprised
Shiori "The star atlas? I hear the sky will be clear tonight."
@jump #ending
```

Browse all built-in and standard commands in the [Command reference](https://liminalia.skyta.dev/en/reference/). Sample backgrounds, sprites, BGM, and sound effects generated by `lim new` are released under CC0 1.0 and can be freely replaced or removed (see [NOTICE.md](NOTICE.md)).

---

## Command line (`lim`)

Omit `<project>` when running inside a project folder. Every command accepts `--lang en` for English output (also auto-detected from `LIMINALIA_LANG` and locale variables) and `--restricted` to run without loading project plugins.

| Category | Key commands |
|---|---|
| Project setup & dev | `lim new` (scaffold from starter or external template, or import from another engine), `lim dev` (player dev server and sprite editor), `lim studio` (browser Studio UI) |
| Checks & testing | `lim check` (validate syntax and assets; `--fix` applies suggested fixes), `lim test` (`.limtest` and save regression checks), `lim coverage` (line coverage and reachable endings), `lim overflow` (text overflow and ruby overlap checks), `lim playtest` (automated Chromium playthrough) |
| Inspection & refactoring | `lim query` (find definitions and references for labels, variables, and assets), `lim reach` (find choices and variables needed to reach a line or ending), `lim fmt` (format command lines), `lim rename` (rename across all files), `lim stats` (character counts and spelling variants) |
| Export & publishing | `lim build` (export to web, desktop, and mobile), `lim doctor` (check required SDKs and signing tools), `lim size` (bundle size breakdown), `lim unused` (find unreferenced assets), `lim pack` / `lim patch` / `lim publish` (DLC packs, differential patches, Steam / itch.io upload) |
| Localization, voice & AI | `lim i18n` (sync `lang/*.json` and import/export CSV or XLIFF), `lim voice-script` / `lim voice-lock` (recording scripts and locked voice IDs), `lim psd` (import PSD/PSB layered sprites), `lim plugin` (search, install, or scaffold plugins), `lim mcp` (MCP server for AI assistants) |

<details>
<summary><strong>Show all 50 <code>lim</code> commands</strong></summary>

<!-- lim-commands -->
```bash
# Project creation and dev servers
lim new      <folder> [--title "…"] [--id …] [--size 1920x1080] [--novel] [--no-title-screen] [--blank] [--ci] [--ai] [--lang en] [--template folder] [--from url]
lim dev      [project] [--port 5180]
lim studio   [project] [--port 5180]
lim version

# Static checks, tests, and route analysis
lim check    [project] [--json] [--lang en] [--github] [--strict] [--fix code,…]
lim explain  [code] [--lang en]
lim query    [project] <label|var|asset> [name] [--json] [--lang en]
lim trace    [project] <file[#label]> [--choose 1,0] [--set game.x=1] [--from-state save.json] [--max-pages N] [--json]
lim test     [project] [--record-saves | --check-saves] [--json] [--github] [--lang en]
lim reach    [project] <file#label | file:line | --ending name | --endings> [--timeout sec] [--json]
lim coverage [project] [--runs 8] [--seeds 1] [--route-runs 8] [--min-lines 80] [--require-endings] [--github]
lim overflow [project] [--language en] [--json] [--github]
lim regress  [project] [--update]
lim playtest [project] [--runs 3] [--rebuild] [--fast] [--shots]
lim profile  [project] [--pages 30] [--lang en]
lim shot     [project] [file[#label]] [--skip N] [--title] [--screen name] [--video]

# Formatting, refactoring, stats, voice, and localization
lim fmt      [project] [--check] [--indent 2|tab|keep]
lim rename   [project] <label|file|variable|character|speaker|asset|macro> <old> <new>
lim migrate  [project] [--check] [--keep-behavior]
lim stats    [project] [--lang en]
lim prose    [project] <extract|apply> [file]
lim script-export [project] [--format text|html]
lim voice-lock [project]
lim voice-script [project] [--lang en]
lim i18n     [project] <lang> [--export csv|xliff] [--import file] [--stamp-ids]
lim psd      [project] <file.psd> <character>
lim screens  [project] <copy|diff|reset|js> <screen>
lim reference [project] [--json] [--lang en]

# Importing from other engines and write-back
lim import       [project] [--assets]
lim import-renpy [project] <file.rpy or folder>
lim import-ink   [project] <file.ink>
lim import-yarn  [project] <file.yarn or folder>
lim import-twine [project] <file.twee or folder>
lim backport     [project] --base <dir>

# Exporting, distribution, updates, and maintenance
lim build    [project] <browser|mac|windows|linux|android|ios|all> [--zip] [--dmg] [--aab] [--device] [--archive]
lim doctor   [project] [--target android,ios]
lim size     [project] [build-path]
lim unused   [project] [--all]
lim clean    [project] [--keep 2] [--dry-run]
lim crash    [project] <report.json>
lim pack     [project] <pack-dir> [--encrypt]
lim patch    [project] --base <previous-build>
lim update-key [project]
lim update-manifest [project] --base-url <url> [--pack dir] [--sign-key key]
lim publish  [project] <steam|itch>

# Plugins and AI assistant integration
lim plugin   <search|install|new> [args]
lim mcp      [--root dir]
lim ai-guide [project] [--claude] [--check]
lim context  [project] <file:line | file#label> [--json]
lim gate     [workcopy] [--added file:line] [--before original-project]
```

</details>

---

## Exporting games

Export a single project to web, desktop, and mobile from Studio's Export dialog or via `lim build`. Every build automatically validates scripts and asset references beforehand.

| Target | Example command | Output and capabilities |
|---|---|---|
| **Browser (Web / PWA)** | `lim build browser [--zip]` | Static web folder and optional `.zip` ready for itch.io, GitHub Pages, or any static host |
| **macOS** | `lim build mac [--zip] [--dmg]` | Apple Silicon / Intel `.app`, `.zip`, and `.dmg` with Developer ID signing and notarization support |
| **Windows** | `lim build windows` | x64 / arm64 executable, `.zip`, and NSIS installer (cross-builds from Mac or Linux without Wine) |
| **Linux** | `lim build linux` | x64 / arm64 executable bundle and `.tar.gz` |
| **Android** | `lim build android [--aab]` | Direct Android SDK build producing `.apk` and Google Play `.aab` (Google Play Games achievements supported) |
| **iOS / iPadOS** | `lim build ios [--device \| --archive]` | WKWebView Xcode project, physical device deployment, and App Store `.ipa` archives (Game Center achievements supported) |
| **Steam** | `lim publish steam` | SteamPipe uploads, achievements, stats, DLC packs, and differential patches |

See [Export targets](https://liminalia.skyta.dev/en/platforms/) and [docs/distribution.md](docs/distribution.md) for audio/image compression, asset encryption, code signing, auto-update manifests, and store submission details.

### Supported player environments

- **Browser**: Chrome / Edge 99+, Safari 15.4+, Firefox 97+
- **Desktop**: Bundled Electron runtime (macOS, Windows, Linux)
- **Mobile**: iOS 15.4+, Android System WebView 99+

---

## Plugins and migration

### Extending with plugins

Add custom commands, visual effects, minigame screens, custom system UI, or Studio panels with `@liminalia/sdk`.

- **Official plugins**: Install Live2D, Spine, Remote Connect, and more from the [Official plugin catalog](https://liminalia.skyta.dev/en/plugins/) inside Studio or via `lim plugin search` and `lim plugin install <id>`.
- **Custom plugins**: Scaffold a plugin with `lim plugin new <name> [--template minigame]`. Packages can expose `./commands` (command specs and runtime handlers), `./web` (DOM rendering and screens), `./studio` / `./studio-server` (Studio extensions), and `./import` (`.ks` conversion rules). See [`packages/sdk/README.md`](packages/sdk/README.md), [`examples/stamp-plugin`](examples/stamp-plugin), and [`examples/training-plugin`](examples/training-plugin).

### Moving from other engines

Import existing scripts and assets into a `.lim` project ([Migration guides](https://liminalia.skyta.dev/en/migrate/)):

- **TyranoScript / TyranoBuilder**: `lim new my-game --from-tyrano <dir>` or `lim import`. Converts character definitions and Tyrano Tatie settings into `cast.json` and `@chara`, verifies prose text character-for-character against `.ks`, and supports writing `.lim` edits back to `.ks` via `lim backport`.
- **Ren'Py / Ink / Yarn Spinner / Twine**: Convert scripts via `--from-renpy`, `--from-ink`, `--from-yarn`, or `--from-twine` (or `lim import-*` and Studio's text import menu).

---

## Monorepo structure

This repository contains the core engine, Studio editor apps, CLI, VS Code extension, and official website. Two packages are published to npm: [`@liminalia/cli`](https://www.npmjs.com/package/@liminalia/cli) and [`@liminalia/sdk`](https://www.npmjs.com/package/@liminalia/sdk).

### Core engine and player

| Directory | Package | Role |
|---|---|---|
| [`packages/lang`](packages/lang) | `@liminalia/lang` | `.lim` parser, expression evaluator, command registry, and static checker |
| [`packages/runtime`](packages/runtime) | `@liminalia/runtime` | Plain-JSON state runtime and headless execution host (`HeadlessHost`) |
| [`packages/std`](packages/std) | `@liminalia/std` | Standard built-in commands (images, layers, filters, sprite motion, video, screen transitions) |
| [`packages/screens`](packages/screens) | `@liminalia/screens` | Built-in system screen templates (title, save/load, log, Settings) and UI strings |
| [`packages/web`](packages/web) | `@liminalia/web` | Browser player (DOM, CSS, Web Audio) and interactive sprite position editor |
| [`packages/desktop`](packages/desktop) | — | Electron shell used when exporting desktop games (Mac, Windows, Linux) |

### Authoring tools and editor integration

| Directory | Package | Role |
|---|---|---|
| [`packages/studio`](packages/studio) | `@liminalia/studio` | Liminalia Studio web UI and local development server |
| [`packages/studio-desktop`](packages/studio-desktop) | `@liminalia/studio-desktop` | Native desktop Studio app for Mac and Windows (Electron) |
| [`packages/studio-mobile`](packages/studio-mobile) | `@liminalia/studio-mobile` | Browser PWA edition of Studio and mobile companion connection UI |
| [`packages/vscode`](packages/vscode) | `@liminalia/vscode` | VS Code / Open VSX extension and `.lim` Language Server (LSP) |
| [`packages/editor`](packages/editor) | `@liminalia/editor` | Shared headless editing utilities (rename, Play from here, Studio server protocol) |
| [`packages/agents`](packages/agents) | `@liminalia/agents` | Local AI agent orchestration (Claude Code, Codex, ACP, CLI), working copies, and diff review |

### CLI, plugin host, and importers

| Directory | Package | Role |
|---|---|---|
| [`packages/cli`](packages/cli) | `@liminalia/cli` | `lim` command-line tool and MCP server |
| [`packages/sdk`](packages/sdk) | `@liminalia/sdk` | Official plugin authoring SDK (TypeScript types and definition helpers) |
| [`packages/plugin-host`](packages/plugin-host) | `@liminalia/plugin-host` | Plugin loader, command schema builder, and boundary validation |
| [`packages/project`](packages/project) | `@liminalia/project` | `liminalia.json` and `cast.json` loader, JSON Schema generation, and plugin resolution |
| [`packages/ks-import`](packages/ks-import) | `@liminalia/ks-import` | TyranoScript (`.ks`) lexer, structural converter, and text verification |
| [`packages/story-import`](packages/story-import) | `@liminalia/story-import` | Importers for Ren'Py (`.rpy`), Ink (`.ink`), Yarn Spinner (`.yarn`), and Twine (`.twee`) |

### Website, templates, and examples

| Directory | Contents |
|---|---|
| [`site/`](site) | [Official website](https://liminalia.skyta.dev/en/) (Astro, playable guide game, browser playground, tutorials, reference) |
| [`templates/`](templates) | Starter projects (Japanese and English) and GitHub Actions CI templates used by `lim new` |
| [`examples/`](examples) | Playable short sample projects ([`lighthouse-en`](examples/lighthouse-en), [`lighthouse`](examples/lighthouse)) and sample plugins ([`stamp-plugin`](examples/stamp-plugin), [`training-plugin`](examples/training-plugin)) |
| [`scripts/`](scripts) | Linting, public package boundary checks, npm tarball assembly, and release automation |

---

## Documentation

### Official website (English)

- [Getting started](https://liminalia.skyta.dev/en/start/) / [Tutorial](https://liminalia.skyta.dev/en/tutorial/) / [Browser playground](https://liminalia.skyta.dev/en/try/)
- [Liminalia Studio guide](https://liminalia.skyta.dev/en/guide/) / [How-to guides](https://liminalia.skyta.dev/en/howto/) / [Technical docs](https://liminalia.skyta.dev/en/docs/)
- [Command and function reference](https://liminalia.skyta.dev/en/reference/) / [Glossary](https://liminalia.skyta.dev/en/glossary/) / [FAQ](https://liminalia.skyta.dev/en/faq/)
- [Official plugins](https://liminalia.skyta.dev/en/plugins/) / [VS Code extension](https://liminalia.skyta.dev/en/vscode/) / [Migration guides](https://liminalia.skyta.dev/en/migrate/) / [Showcase](https://liminalia.skyta.dev/en/showcase/)

### Repository technical notes (`docs/`, Japanese)

- **Script format & commands**: [`.lim` format v1](docs/design/format.md) / [Format implementation rules](docs/design/format-rules.md) / [Built-in and standard commands](docs/commands.md) / [UI wording rules](docs/design/wording.md)
- **Player & screens**: [Default player specification](docs/player.md) / [System screens and capture](docs/screens.md) / [Screen template customization](docs/design/screen-templates.md)
- **Design**: [Studio interface](DESIGN.md) / [Website](site/DESIGN.md)
- **Studio & editors**: [Studio architecture](docs/studio.md) / [Browser Studio and mobile connection](docs/studio-mobile.md) / [Video recording in Studio](docs/studio-record-video.md) / [Sprite position editor](docs/cast-editor.md) / [VS Code extension](docs/vscode.md)
- **AI, CI & analytics**: [MCP server](docs/mcp.md) / [CI and automated tests](docs/ci.md) / [Text statistics](docs/text-stats.md)
- **Plugins & runtimes**: [Plugin authoring](docs/plugins.md) / [Live2D and Spine integration](docs/live2d-spine.md)
- **Migration**: [TyranoScript import](docs/tyrano-import.md) / [TyranoScript semantics](docs/tyrano-semantics.md) / [`.ks` write-back](docs/tyrano-backport.md) / [Ink, Yarn, Ren'Py, Twine import](docs/ink-yarn-import.md)
- **Distribution & releases**: [Game distribution and store publishing](docs/distribution.md) / [Versioning](docs/versioning.md) / [Release procedure](docs/release.md) / [Changelog](CHANGELOG.md)

---

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on bug reports, documentation fixes, and pull requests. Use the Node.js version specified in [`.nvmrc`](.nvmrc).

```bash
pnpm install --frozen-lockfile
pnpm run typecheck      # TypeScript type checking
pnpm run lint           # Biome and silent-catch checks (use pnpm run lint:changed for modified files)
pnpm run public:check   # Verify npm and VS Code extension dependency boundaries
pnpm test               # Run unit and integration tests (Vitest)
```

To build and check the website ([`site/`](site)) locally:

```bash
pnpm --dir site install --frozen-lockfile
pnpm --dir site run build
pnpm --dir site run check
```

To launch or package the desktop Studio app locally:

```bash
pnpm run studio:desktop examples/lighthouse-en
pnpm run studio:package mac --arch arm64 --no-install --no-archive
```

---

## License

- **Engine and documentation**: Original code and technical documentation in this repository are released under the [MIT License](LICENSE). Commercial use, modification, and redistribution are permitted.
- **Exported games**: You retain full ownership of your game's scripts and assets. You do not need to disclose your game's source code, pay royalties, or display engine credits. Keep the generated `THIRD_PARTY_LICENSES.txt` file (and Electron's license files for desktop builds) alongside your distributed game.
- **Sample assets and branding**: Designated starter and sample assets are released under CC0 1.0. Official logos, wordmarks, and product icons are governed separately — see [NOTICE.md](NOTICE.md) and the [Made with Liminalia logo guidelines](https://liminalia.skyta.dev/en/license/logo/) for optional game credits.

<p>
  <a href="https://liminalia.skyta.dev/en/license/logo/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://liminalia.skyta.dev/brand/made-with-liminalia-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="https://liminalia.skyta.dev/brand/made-with-liminalia.png">
      <img alt="Made with Liminalia" src="https://liminalia.skyta.dev/brand/made-with-liminalia.png" width="122" height="40">
    </picture>
  </a>
</p>
