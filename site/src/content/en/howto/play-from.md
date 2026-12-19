---
title: Check from partway through
category: work
order: 1
summary: Run the preview from a selected line, and follow where it goes in the script
---

When you're writing a long script, you often want to check just the scene you fixed, right away. You don't need to play from the beginning in a test play: the preview on the right of the "Script" screen can run from any line you like.

## Run from the selected line

1. In the script, select the line you want to check. The preview shows the screen as of that line (background, sprites, BGM).
2. Click the preview, and it moves forward one page at a time from that line, just as in the game. When choices appear, you can pick one in the preview.

![Select a line, and the preview on the right shows the screen as of that line.](/shots/en/h-play-from-select.webp)

When you select a line that comes after choices, the choices that reach that line are worked out automatically and shown under "Route" below the preview.

## Follow where it goes in the script

With "Cursor sync" on, as you click the preview to move forward, the cursor in the script moves to the line being shown. When the story moves to another file, that file opens.

1. Click "Cursor sync" below the preview to turn it on (⌘⇧J).
2. Click the preview to move forward.

![Cursor sync. The line the preview has reached is selected.](/shots/en/h-play-from-follow.webp)

At a line reached with cursor sync, the label below the preview reads something like "Line 16 (preview state)," and the background and variable fields show the state actually reached by playing in the preview. Select another line in the script, and the preview goes back to that line's screen as usual. Click "Cursor sync" again to turn it off.

## Pause

Click "Pause" below the preview (⌘⇧P), and the preview stops on the current screen. Sound and moving effects stop too, and clicking the preview doesn't move it forward. "Paused" appears at the top right of the preview.

![Paused. "Paused" appears at the top right of the preview.](/shots/en/h-play-from-pause.webp)

While it's paused, moving the cursor in the script doesn't change the preview. Click "Pause" again, and it starts again from the line where the cursor is at that moment. This also helps when the preview updating with every keystroke makes things slow.

## Move from the thumbnails

The thumbnails at the bottom of the screen show the pages of the open file as small pictures of the background and sprites at that point. The number under each picture is the line number. Click one, and the script and the preview move to that line.

![Click a thumbnail to move to that line.](/shots/en/h-play-from-film.webp)

## Start a test play from that line

Right-click a line and choose "Play from Here" (⌘⌥P) to start a test play from the state at that line. You can also choose it by right-clicking a scene heading or a scene in the scene list, which starts from the beginning of that scene.

![The right-click menu of a line, with "Play from Here."](/shots/en/h-play-from-menu.webp)

If you choose a line that the current route doesn't reach, it first looks for choices that reach that line, and then starts.

## Show it large in a separate window

Click the icon below the preview with an arrow coming out of a square ("New window"), and the preview appears in a separate window. It grows to fit the window, so you can put it on a second screen and view it large.

![The panel while the preview is in a separate window. The icon changes to an arrow going into a square.](/shots/en/h-play-from-popout.webp)

In the separate window too, selecting a line changes the screen, and pause, mute and cursor sync work as before. To bring it back into the panel, click "Bring back," click the icon again, or close the window. If the separate window gets hidden behind others, "Show window" brings it to the front.
