---
title: Flowchart and check
order: 5
summary: See and build branches as a diagram, find and fix problems, and play every route automatically to the end
---

## The flowchart

A diagram of the connections between scenes, generated from the script. Scene cards show the label, the first line of text, and details such as the number of choices.

![The flowchart, with search, filters and "Fit all" across the top.](/shots/en/s-flow.webp)

- Lines from choices are labeled with the choice text. `@call` is shown as a dotted line.
- Scenes where the play ends are marked "End."
- Click a card to select the scene. Double-click it or choose Open scene to go to the script.
- Drag an empty area to move the whole diagram, and use ⌘+scroll wheel or − + to zoom out and in. You can drag cards to move them. "Reset position" in the right-click menu puts a card back where it is placed automatically.

### Buttons at the top

| Item | What it does |
|---|---|
| Find a scene | Finds scenes by label name or by the start of their text |
| All files | Highlights only the scenes in the chosen file (for a folder, all files under it) |
| All characters | Highlights only the scenes where the chosen character has dialogue |
| Unreached | Highlights only the scenes the all-routes test didn't reach |
| Endings | Highlights only the scenes where the play ends |
| Endings N | Opens the list of endings, including whether the all-routes test reached each one |
| Go to current | Centers the scene where the cursor in the script is |
| Fit all | Zooms so that everything (or, when filtered, the matching scenes) fits |

When you filter, scenes and lines that don't match fade, and the count appears as "N / M scenes." When not all the cards fit on the screen, an overview appears at the bottom right. Click or drag in the overview to center that spot.

### Build branches by drawing lines

When you draw lines or add scenes on the flowchart, the script is rewritten to match. You can undo any of these with ⌘Z.

| Task | How |
|---|---|
| Draw a line | Hover over a card, and drag the handle that appears on its bottom edge to another card |
| Delete a line | Right-click the line and choose "Delete line." "Open the line" goes to that line |
| Add a scene | Right-click an empty area and choose "Add a scene to start.lim" |

![The menu for a right-clicked empty area of the flowchart.](/shots/en/s-flow-add.webp)

When you draw a line, lines are written to match how the scene ends. A scene that ends with choices gets one more choice, a scene that ends with `@jump` gets a new jump target, and a scene that runs on into the next gets an `@jump`. A card's right-click menu also has "Play from Here," "Lines Leading Here" and the scene commands.

## Check

![The Check screen, with the all-routes test card and the list of problems.](/shots/en/s-check.webp)

Each time you save, every script is checked for syntax. Narrow the problems down by category with the "Syntax," "Commands and parameters," "Characters," "Jump targets," "Assets" and "Plugins" buttons. Click a problem to go to its line. When there are no problems, it says "No problems."

### Apply suggested fixes

When there is only one way to fix a problem, such as a command or label with a similar spelling, an asset with a similar name, or doubled punctuation, "Fix" appears on the right of the line. Click it to fix the problem as suggested. You can do the same in the script with "Replace with "…"" in the tooltip on the wavy underline.

![A problem with a suggested fix, and "Fix" on the right of the line.](/shots/en/s-check-fix.webp)

When there are several problems of the same kind, the count and "Fix all" appear above the list.

| Kind | What it is |
|---|---|
| Doubled punctuation | The same Japanese punctuation mark repeated, such as `。。` or `、、` |
| Full-width space after ! or ? | No full-width space after a Japanese `！` or `？` in the middle of a sentence. A half-width space is changed to a full-width one |
| Single … or ― | An ellipsis or dash not doubled as `……` or `――` (the Japanese convention) |
| Unneeded @cg-unlock | An `@cg-unlock` that isn't needed because a nearby `@bg` or similar shows the same CG, which unlocks it when shown. Remove them with "Delete all" |

Each fix is applied after you click "Yes" in the confirmation dialog. You can undo changes to the open file with ⌘Z, and restore other files from the change history.

### The all-routes test

Click "Run the all-routes test" to play automatically from the beginning many times, picking different choices, and show the share of lines reached and the problems found along the way. While it runs, the progress appears as "Run N of M," and "Stop" stops it.

Lines that weren't reached appear under "Unreached" and are faded in the flowchart too. The result is saved, and if the script has changed since the run, it says "N files changed after the run."

### AI test play

In the desktop app, open Check, select AI test play, and choose New AI test play. Pick the starting scene, player, and agent, then click Start. The AI reads each page in play order and makes its own choices. You can optionally provide notes or choose an ending for the AI to aim for.

Show the screen sends screenshots of pages and choices to agents that accept images. The AI has read-only access to the project.

Reading order shows reactions and the reason for each choice. Show reactions in the script marks the corresponding lines. In Summary, you can review impressions and findings and send a finding to Fix with AI. Use Chat with AI to ask the player about its experience. The AI guide explains [reading notes and replay knowledge](/en/guide/ai/#reading-notes-in-an-ai-test-play).

### Check text overflow

Click "Check text overflow" to fit every page of text into a message window with the same device, text size and theme as the current preview, and measure it. Pages that don't fit are listed with the warning "Overflows the message window."

### TODO comments, performance and visual check

Below the problem list and [Text counts and spelling](/en/guide/text/), collapsible sections hold extra checks you can open when needed.

| Item | What it does |
|---|---|
| TODO comments | Lists `// TODO:` and similar comments across all scripts; click one to open that line |
| Measure performance | Opens the game without showing it and pages through it, measuring the frame rate, memory and the assets loaded |
| Visual check | Takes a screenshot of the first page of each scene and compares it with a baseline image. Scenes that changed are listed with the differences painted red. "Use current look as baseline" retakes the baseline |
