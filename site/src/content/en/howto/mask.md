---
title: Fade out, fade in and flash
category: stage
order: 2
summary: Cover the screen with a single color to change scenes, and cover it with white for an instant to make a flash
---

`@mask` covers the screen with a single color, and `@mask-off` removes the cover. Changing the background while the screen is covered makes the change of scene clear. Use white as the color and keep it short, and you get a flash.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Fade out and change the background

1. On the "Script" screen, add `@mask time=1s` after the line where the screen should fade out (here, "The chime rang to send everyone home."). As you type `@`, suggestions appear; you can also click the tag on the right of the line and enter `1000` (milliseconds) in `time` in the parameter panel on the right.

Put `@bg` right after `@mask`, and the background changes while the screen is dark (to fade out, hide sprites, change the background and fade in all at once, a single `@scene-change` line does it all; see [Scene change](/en/howto/scene-change/)).

2. After the `@bg hill_dusk.webp` line, add `@mask-off time=1s` (or click the tag on `@mask-off` and enter `1000` in `time` in the parameter panel on the right).

When you play, the library goes dark over 1 second, the background changes to the hill while it's dark, and then the screen brightens over 1 second.

[![The library fades to black, then the hill fades in.](/video/howto/mask.webp)](/video/howto/mask.mp4)

A fade out covers the whole screen, including the message window. The window returns with the next line of text. To keep the previous text visible after the fade, add `hide-window=false` to `@mask`.

You can also change how the screen is covered and uncovered with `method`, `pattern` and `rule`. The choices are the same as for background changes ([Change how backgrounds transition](/en/howto/bg-transition/)).

## Flash white

Set the cover color with `color`. Cover the screen briefly with white and remove it right away, and you get a flash. To insert just a white or black frame for an instant, you can also use `@flash` ([Add one-shot effects](/en/howto/oneshot-effects/)).

1. After the line where the flash should go (here, "On the way home, I walked down the hill, holding the book to my chest."), write `@mask color=#ffffff time=100ms` (or click the line's tag to enter `#ffffff` in `color` and `100` in `time` in the parameter panel on the right).
2. Right below it, write `@mask-off time=600ms`.

The screen turns white in 0.1 seconds, and returns to normal over 0.6 seconds.

[![The screen flashes white and fades back to the hill.](/video/howto/mask-flash.webp)](/video/howto/mask-flash.mp4)

## In code

```
The chime rang to send everyone home.
@mask time=1s
@bg hill_dusk.webp
@mask-off time=1s
On the way home, I walked down the hill, holding the book to my chest.
@mask color=#ffffff time=100ms
@mask-off time=600ms
Just then, the sky flashed white.
```

For details, see [@mask](/en/reference/mask/) and [@mask-off](/en/reference/mask-off/).
