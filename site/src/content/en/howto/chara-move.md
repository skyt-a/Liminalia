---
title: Move and shake sprites
category: chara
order: 5
summary: Slide a sprite on screen to the side, shake it when the character is startled, and have it exit
---

After a sprite is shown, you can move it, shake it or have it exit.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Move a sprite

1. On the "Script" screen, add `@chara-move` just before the dialogue where the sprite should move (here, `@chara-move Akari left=100 anim=true`). As you type `@` and the character name, suggestions appear.
2. Set `left` to the left edge of the new position (in game screen px), and set `anim=true` to move smoothly. You can also click the tag on the right of the line to edit `who`, `left` and `anim` in the panel on the right.

When `anim` is unchecked (the default), the sprite disappears and then appears at the new position. You can set `top` (top edge), `width` and `height` the same way, and anything you leave empty stays as it is. `time` is the time the move takes (600 milliseconds by default). When `wait` is checked (the default), the story doesn't go on until the move finishes.

[![Akari moves left, then Sou appears on the right.](/video/howto/chara-move.webp)](/video/howto/chara-move.mp4)

The moved position lasts until a `@chara` line for the same character changes the expression or anything else. Then the sprite goes back to that line's position (or the previous position if none is given). To keep it somewhere else after changing the expression, change the position with `at` on `@chara`, or give coordinates with `x` and `y` ([Adjust sprite position and size](/en/howto/chara-position/)).

## Shake a sprite

1. Add `@chara-shake` just before the dialogue where the sprite should shake (here, `@chara-shake Akari swing=10 count=2 time=200ms`).
2. Specify the character and `swing` (amplitude in px; required), and if needed `count` (the number of shakes; 5 by default) and `time` (the time for one shake; 500 milliseconds by default). You can also click the line's tag to edit them in the panel on the right.

If `direction` is y (the default), it shakes up and down; if it's x, side to side. The story goes on to the next line while it shakes. For a startled little hop, use a small `swing` and low `count` and `time` (10px, 2 times and 200 milliseconds in the example).

[![Akari bobs up and down twice.](/video/howto/chara-shake.webp)](/video/howto/chara-shake.mp4)

## Have a character exit

1. Add `@chara-hide` just before the line where the character should exit (here, `@chara-hide Sou time=500ms`), or click the line's tag to set `who` and `time` (in milliseconds) in the panel on the right.

[![Sou fades out.](/video/howto/chara-hide.webp)](/video/howto/chara-hide.mp4)

Set `wait=true` (or check `wait` in the panel on the right) to keep the story from going on until the sprite has disappeared. To have everyone exit at once, use `@chara-hide-all`.

## In code

```
@chara Akari normal
Akari "Nobody comes up this hill at night."
@chara-move Akari left=100 anim=true
@chara Sou normal at=right
Sou "...Sorry for coming, then."
@chara-shake Akari swing=10 count=2 time=200ms
Akari "Whoa!? H-how long have you been there?"
@chara-hide Sou time=500ms
When I looked again, Sou was already gone.
```

The full list of parameters is in [@chara-move](/en/reference/chara-move/), [@chara-shake](/en/reference/chara-shake/) and [@chara-hide](/en/reference/chara-hide/).
