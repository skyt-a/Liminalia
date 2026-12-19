---
title: Show two characters talking side by side
category: chara
order: 3
summary: Place sprites on the left and right, and dim the one who isn't speaking
---

To show two or more characters at once, set a position (`at`) for each sprite. To make it clear at a glance who is speaking, you can also dim the ones who aren't.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Show sprites at set positions

1. On the "Script" screen, add a `@chara` line after the background line with `at=left` (here, `@chara Akari normal at=left`). As you type `@`, the character name, the variant, and `at=`, suggestions appear; you can also click the tag on the right of the line to choose `who`, `variant` and `at` in the panel on the right.
2. Add another `@chara` line for the second character with `at=right` (here, `@chara Sou normal at=right`).

The positions you can choose in `at` are the ones set in "Position" on the Characters screen (left, center and right at first). With auto, the sprites line up evenly side by side for the number of characters on screen, and rearrange themselves automatically as characters come and go.

To change where the positions are or how large the sprites are, see [Adjust sprite position and size](/en/howto/chara-position/).

## Dim the one who isn't speaking

1. Add `@chara-config focus=dim` before the dialogue (or click the tag on the right of a `@chara-config` line and set `focus` to "dim" in the panel on the right).

From then on, anyone who isn't the speaker of the dialogue is dimmed. During narration, nobody is dimmed.

![While Akari is speaking, Sou is dimmed.](/shots/en/h-chara-two-game.webp)

![While Sou is speaking, Akari is dimmed.](/shots/en/h-chara-two-game2.webp)

| focus | How characters who aren't speaking look |
|---|---|
| dim | Dimmed (set the brightness with `dim`, from 0 to 1; higher is brighter; 0.6 by default) |
| lower | Moved down a little (set how far in px with `lower`; 12 by default) |
| dim-lower | Dimmed and moved down a little |
| blur | Blurred |
| dim-blur | Dimmed and blurred |
| none | Unchanged (to go back to normal) |

Check `jump`, and the character who starts speaking gives a small hop.

Who is speaking is decided by the name on the dialogue line (the character whose character ID is the same as that name; for a character who speaks under a different name, write that name in the character's `speaker` in `cast.json`). As during narration, nobody is dimmed when the speaker's sprite isn't on screen.

## Set it for the whole project

To highlight the speaker from the start, you can set it in the game settings instead of writing `@chara-config` in the script.

1. Click "Game settings" at the top of the screen, and scroll the panel on the left down to "Sprite display."
2. In "Speaker highlighting," choose how it looks (Dim, Move down a little, Dim and move down, Blur, Dim and blur).
3. To change the strength, enter values in "Brightness (0 to 1)" and "Move down by." To make the character who starts speaking hop, check "Hop when starting to speak."

What you set in the game settings works from the start of the game. Once `@chara-config` runs in the script, it takes priority from there on (setting `focus=none` stops it from that point). The `@chara-config` settings are kept in saves and stay the same after load.

It's saved in `liminalia.json` like this.

```json
"ui": { "chara": { "focus": "dim-lower", "dim": 0.7, "lower": 10 } }
```

"Keep the previous line while a sprite appears" is about the name box and text while the game waits for a new character to appear (`@chara` with `wait=true`). By default, the name box and text are cleared unless the previous page's speaker is that character; check it to keep them.

## In code

```
@chara Akari normal at=left
@chara Sou normal at=right
@chara-config focus=dim
Akari "Good evening. Is it all right if I come in?"
Sou "Go ahead. This place doesn't belong to anyone anymore."
```
