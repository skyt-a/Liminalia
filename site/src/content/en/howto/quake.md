---
title: Shake the screen
category: stage
order: 3
summary: Shake the screen for an earthquake or an impact, and use a shake that gradually dies down
---

`@quake` shakes the background and sprites. Use it for an earthquake, a loud noise or the moment of a collision. To have the shaking settle little by little, use `@quake-decay`.

## Shake the screen

1. On the "Script" screen, add `@quake` after the line just before where the screen should shake (here, "On the way home, I walked down the hill, holding the book to my chest."): `@quake time=800ms count=6 horizontal=20 vertical=20`. As you type `@`, suggestions appear.
2. You can also click the tag on the right of the `@quake` line to enter the length of the shake (`time`, in milliseconds), the number of shakes (`count`), and the horizontal and vertical amplitude (`horizontal` and `vertical`, in px) in the parameter panel on the right (here, `800`, `6`, `20` and `20`).

As the story moves to the next text, the screen shakes 6 times within 0.8 seconds. To check how it shakes, select the line and watch the preview on the right.

[![The screen shakes six times, both vertically and horizontally.](/video/howto/quake.webp)](/video/howto/quake.mp4)

| Parameter | What it sets | Default |
|---|---|---|
| time | Length of the shake | 300ms |
| count | Number of shakes | 5 |
| horizontal | Horizontal amplitude (px) | 0 |
| vertical | Vertical amplitude (px) | 10 |
| wait | Wait until the shaking stops before continuing | Checked |

With `@quake`, the message window doesn't shake. Set `wait=false` (or uncheck `wait` in the parameter panel), and the next text appears while the screen is still shaking.

## Shake that gradually dies down

This shake (`@quake-decay`) starts big and settles little by little. The message window shakes too.

1. Add `@quake-decay time=1500ms vertical=60` after the line just before where the screen should shake (here, "Just then, the ground shook hard beneath my feet."), or click the line's tag to enter `1500` in `time` and the starting amplitude `60` in `vertical` in the parameter panel on the right.

The shaking dies down over 1.5 seconds. The screen edges exposed by the shaking are filled with a copy of the background (`fill-edges`; uncheck it to leave them unfilled).

[![A strong vertical shake gradually dies down.](/video/howto/quake-decay.webp)](/video/howto/quake-decay.mp4)

The default for `vertical` is a large 200, so enter a small value for a gentle shake.

If a player sets "Screen shake" to "Reduced" in Config, the screen doesn't shake.

## In code

```
On the way home, I walked down the hill, holding the book to my chest.
@quake time=800ms count=6 horizontal=20 vertical=20
Just then, the ground shook hard beneath my feet.
@quake-decay time=1500ms vertical=60
The shaking soon died down, and all was quiet again.
```

For details, see [@quake](/en/reference/quake/) and [@quake-decay](/en/reference/quake-decay/).
