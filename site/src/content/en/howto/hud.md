---
title: Keep the date or a button on screen
category: system
order: 11
summary: Keep text with variable values, or a button that calls a scene, on screen while the game is played
---

Text such as the date ("Day 3"), the place or affection, and buttons that open a notebook or a memo, can be kept on screen with `@hud-text` and `@hud-button`. They stay until you remove them and are kept in saves, so they show up the same after load, going back and skipping.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Show a variable's value

1. On the "Script" screen, add `@hud-text` where it should start showing (here, `@hud-text day text="Day {= game.day}" x=40 y=24 size=28`). As you type `@`, suggestions appear, and you can also click the tag on the right of the line to edit its parameters in the panel on the right.
2. Give it a name (`day` here) for removing or replacing it later, and write `Day {= game.day}` in `text`. The variable's value goes where `{= expression}` is.
3. Set the position of the text's top left (in px from the top left of the game screen) in `x` and `y`, and set the text size (px) with `size`.

The text is redrawn automatically whenever a variable changes. When `@set game.day = game.day + 1` moves the day on, it becomes "Day 2" right away.

| Parameter | What it sets | Default |
|---|---|---|
| `size` | Text size (px) | Same as the text |
| `color` | Text color | Same as the text |
| `width` | Width (px; the width `align` aligns within) | The text's width |
| `align` | Alignment (left, center, right) | left |

## Place a button the player can press

1. Write `@hud-button` with a name (`memo` here), and set `call` to the scene to call when it's pressed (`#memo` here).
2. For a text button, set `label` (`Memo`). For an image button, set `image`, and `hover` for mouse-over.
3. Set the position of the button's top left in `x` and `y` (for example, `@hud-button memo label=Memo x=1140 y=24 call=#memo`). You can also edit these fields in the panel on the right by clicking the line's tag.

Pressing the button calls the `call` scene. The called scene returns at `@return` or the next label, and the page being read is shown again. Put the scene to call somewhere the story doesn't reach in its normal flow (such as the end of the file).

The button can be pressed only while a page waits for a click. It can't be pressed while choices are shown.

## Add a condition for showing it

Write an expression such as `(game.has_memo)` in `show-if`, and it shows only while the expression is true (put the expression in parentheses). It's checked again whenever a variable changes, so the button appears as soon as the player gets the memo (`@set game.has_memo = true`).

`if=` at the end of a line decides whether that line runs, and doesn't change whether the item shows after it's placed. To show and hide it, use `show-if`.

## Remove them

Use `@hud-text-off` and `@hud-button-off` with the name to remove (for example, `@hud-text-off day` or `@hud-button-off memo`). Leave the name out to remove all of them. Running `@hud-text` or `@hud-button` again with the same name replaces the earlier one.

While the player has hidden the message window with "Hide window," the HUD isn't shown either. To change the look, override `.lim-hud-text` and `.lim-hud-button` in the project's CSS.

## In code

```
@set game.day = 1
@set game.has_memo = false
@hud-text day text="Day {= game.day}" x=40 y=24 size=28
@hud-button memo label=Memo x=1140 y=24 call=#memo show-if=(game.has_memo)
Tonight, they say, a once-in-a-century meteor shower is coming.
@set game.has_memo = true
Sou "Read this while you wait. I wrote down how to find the stars."
```

The scene the button calls is written like this.

```
# memo
The memo lists the order for finding the stars in the northern sky.
@return
```

For details, see [@hud-text](/en/reference/hud-text/), [@hud-button](/en/reference/hud-button/) and [HUD buttons and text](/en/docs/script/#staging-effects) in the documentation.
