---
title: How sprites enter, leave and overlap
category: chara
order: 8
summary: Slide a sprite in from the side, slide it to a new position, put it in front, and show one character at a time
---

Normally, a sprite gently fades in and fades out where it stands. With the parameters of `@chara`, you can slide it in from the side or from below, slide it when it changes position, and decide which sprite is in front.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Slide in from the side

1. On the "Script" screen, add `enter=` and `time=` to the `@chara` line (for example, `@chara Akari normal enter=right time=1200ms`), or click the tag on the right of the `@chara` line to edit its parameters in the panel on the right. As you type parameters, suggestions appear.
2. Choose how it enters with `enter`. `left`, `right`, `top` and `bottom` slide in from that side, and `zoom` grows from a small size.
3. Set the time it takes to appear with `time`, and how far it slides with `distance` (px; 160 by default).

[![Akari slides in from the right.](/video/howto/chara-enter.webp)](/video/howto/chara-enter.mp4)

`enter` only applies when the character isn't on screen yet. On a line that only changes the expression, the sprite doesn't slide in even if you write `enter`.

## Slide out to the side

Choose how a sprite leaves with `exit` on `@chara-hide`. The choices are the same as for `enter`; with `left`, it slides out to the left. `@chara-hide-all` has the same `exit`.

## Slide to a new position

When you change `at` of a character on screen to a different position, the sprite normally disappears and then appears at the new position. Set `slide=true` (or check `slide` in the parameter panel on the right), and it slides to the new position over the `time` duration instead of disappearing.

## Decide which is in front

When two sprites overlap, the one shown later is in front. Enter a number in `z`, and higher numbers come to the front (a character that isn't on screen starts at 0).

![Akari's z set to 1, so she is in front of Sou, who appeared later.](/shots/en/h-chara-enter-z.webp)

## Show one at a time

Set `solo=true` (or check `solo` in the parameter panel), and the other characters' sprites are hidden before this character appears (they swap over the `time` duration). In a project that shows only the speaking character, one at a time, this saves you from writing `@chara-hide` every time.

To show every sprite in the project one at a time, set `solo` of `@chara` to `true` in [Command defaults](/en/howto/command-defaults/).

## In code

```
@chara Akari normal enter=right time=1200ms z=1
@chara Sou normal at=right
@chara Akari smile at=left slide=true time=400ms
@chara Sou smile solo=true time=300ms
@chara-hide Akari exit=left time=400ms
```

For details, see [@chara](/en/reference/chara/) and [@chara-hide](/en/reference/chara-hide/).
