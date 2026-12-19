---
title: Set save and config defaults
category: system
order: 3
summary: Set the number of save slots, autosaves and quick saves, the chapter names shown on save slots, the backlog, and the config values for players playing for the first time
---

The number of save slots, the chapter names shown on save slots, the number of pages kept in the backlog, and the config values for players playing for the first time are set on the Game settings screen.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Saves and backlog

1. Click "Game settings" at the top of the screen, and choose "Save" above the preview on the right.
2. Enter numbers in "Saves and backlog" in the panel on the left.

![Saves and backlog, with the number of save slots set to 24 and the pages kept in the backlog set to 100.](/shots/en/h-save-config-save-settings.webp)

| Item | Details |
|---|---|
| Number of save slots | 8 per page. Rounded up to a multiple of 8, from 8 to 200 (48 when empty) |
| Number of autosaves | 0 to 10 (3 when empty). 0 turns autosave off |
| Autosave when quitting or switching away | Also saves when the game is closed, when the browser tab moves to the background, and when the player goes back to the home screen on a smartphone |
| Number of quick saves | 1 to 10 (3 when empty). With 1, one slot keeps being overwritten |
| Chapter names shown on save slots | See "Show chapter names on save slots" below |
| Pages kept in the backlog | 10 to 2000 (300 when empty) |
| Keep chosen choices in the backlog | Keeps the text of the chosen choice in the backlog as a "Choice" |

![The save screen in the game. 24 save slots are split across 3 pages.](/shots/en/h-save-config-save.webp)

## Autosaves and quick saves

Autosaves and quick saves are listed newest first on the "A" and "Q" tabs at the start of the load screen. When the slots are full, the oldest one is replaced.

![The "A" tab of the load screen, with autosaves listed newest first.](/shots/en/h-save-config-auto.webp)

Autosaves are written when the game reaches `@autosave` in the script, when the game quits, and when it moves to the background.

## Show chapter names on save slots

Save slots show the chapter name along with the date and time of the save, the play time and the start of the text. If you haven't set any names, the scenario file name is shown.

1. In "Chapter names shown on save slots" in "Saves and backlog," write one per line in the form `file#label -> name` or `file -> name`.

![Chapter names shown on save slots, with start -> Chapter 1: Shiori of the Library written in it.](/shots/en/h-save-config-chapter.webp)

Lines with a label are used first; if none matches, the lines with only a file are used.

![A save slot on the save screen, showing "Chapter 1: Shiori of the Library" and the play time.](/shots/en/h-save-config-slot.webp)

Play time counts from "New Game," or from the play time of the save that was loaded. Time on the title screen, in replays and in the background isn't counted.

## Config defaults

1. Choose "Config" above the preview on the right.
2. In "Config defaults" in the panel on the left, enter values for the items you want to change.

![Config defaults, with the text speed, auto wait, BGM volume and window opacity changed.](/shots/en/h-save-config-defaults.webp)

| Item | Details |
|---|---|
| Text speed (ms per character) | The time taken to show one character. Smaller is faster (30 when empty) |
| Auto wait (ms) | In auto mode, the time from when the text finishes displaying until the game moves on (1500 when empty) |
| Master volume | The volume applied to all of the BGM, sound effects, voices and movies. 0 to 100 (100 when empty) |
| BGM volume, Sound volume, Voice volume | 0 to 100 (80 when empty) |
| Skip unread text too | When checked, the game starts with the skip setting at "All" |
| Keep auto going after choices, Keep skipping after choices | When checked, auto or skip doesn't stop after a choice is made |
| Window opacity (%) | The opacity of the message window's background (100 when empty) |
| Text size (%) | 80 to 200 (100 when empty) |
| Lower BGM during voice | When unchecked, the BGM volume doesn't change while a voice plays |

What you set here are the values for players playing for the first time. Players who change a value in the in-game settings get the value they chose.

When you open the settings in the game, they're set to the values you chose here.

![The Settings screen in the game, with Text speed at 20 ms and Auto delay at 2.0 s.](/shots/en/h-save-config-config.webp)

![The Display tab of the Settings screen, with Text box opacity at 70%.](/shots/en/h-save-config-screen.webp)

Fields you leave empty go back to the default values.

Besides the items set here, the in-game settings also include a setting that turns off choice time limits, and settings for readability such as read aloud and text size ([Make the game easier for everyone to play](/en/howto/accessibility/)).
