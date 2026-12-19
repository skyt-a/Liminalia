---
title: Screen effects
category: stage
order: 6
summary: Apply and remove screen effects such as video distortion and mosaic, and blur the background with depth of field
---

With `@effect`, you can warp the screen, make it look like the video is glitching, or apply a mosaic. A screen effect lasts until you remove it with `@effect-off`. To keep a character in focus and blur the background, use `@dof` (depth of field).

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Screen effects

1. On the "Script" screen, add `@effect glitch` after the line just before where the effect should start (here, "Good evening. Is it all right if I come in?"). As you type `@` and the effect type, suggestions appear; you can also click the tag on the right of the line to set `type` in the parameter panel on the right.

From the next text on, the whole screen looks glitched.

[![The picture glitches and colors shift around Akari’s outline.](/video/howto/glitch.webp)](/video/howto/glitch.mp4)

| type | Effect | Unit and default for strength |
|---|---|---|
| wave | Wavering | px, 12 |
| glitch | Video distortion | px, 30 |
| chromatic | Color fringing | px, 4 |
| noise | Grain (static) | %, 25 |
| vignette | Darkened edges | %, 60 |
| scanlines | Scanlines | %, 30 |
| radial-blur | Rotational blur | Rotation angle, 8 |
| zoom-blur | Zoom blur | %, 15 |
| mosaic | Mosaic | px, 16 |
| ripple | Ripple | px, 6 |
| shader | The project's own shader | Value passed to the shader, 1 |

## Change the strength

Set the strength with `strength`. If you leave it out, each kind uses its default strength.

1. Change the line to `@effect mosaic strength=24`, or set `type` to "mosaic" and enter `24` in `strength` in the parameter panel on the right.

Each square of the mosaic is 24px.

![With mosaic applied.](/shots/en/h-effect-mosaic-game.webp)

These parameters are also available.

| Parameter | What it sets |
|---|---|
| layer | Where to apply it (screen is the whole screen, base is the background, fg0 to fg2 are the layers that show images; noise, vignette and scanlines work only on the whole screen) |
| speed | Speed factor of the motion (0 stops it; 1 by default) |
| color | Color (vignette and scanlines only; black if left out) |
| x, y | Position of the center (radial-blur, zoom-blur, ripple, shader; % from the top left) |
| name | Name (applying one with the same name replaces it; used to remove just one with `@effect-off`) |

## Remove screen effects

1. Add `@effect-off` after the line just before where the effect should be removed (here, "For a moment, my vision seemed to warp.").

If you leave `name` out, every screen effect that's applied is removed.

To apply an effect for a set time and have it remove itself, set `time` on `@effect`. Then you don't need `@effect-off` ([Add one-shot effects](/en/howto/oneshot-effects/)).

## Blur the background with depth of field

Depth of field (`@dof`) keeps one part of the screen in focus and blurs the rest.

1. Add `@dof sprites blur=8 time=600ms` after the line just before where the blur should start (here, "When I blinked, the sunset was back to normal."). You can also click the line's tag to set `on` to "sprites" (focus on the sprites), `blur` to `8` (px) and `time` to `600` in the parameter panel on the right.

Over 0.6 seconds, the background blurs and Akari comes into focus.

[![The background blurs while Akari stays in focus.](/video/howto/dof.webp)](/video/howto/dof.mp4)

| on | What's in focus |
|---|---|
| sprites | The sprites (blurs the background and the layers that show images) |
| background | The background (blurs the sprites and the layers that show images) |
| none | No blur (to go back to normal) |

If you choose a character in `who`, that character is in focus, the background is blurred, and the other sprites are blurred at half the strength. To go back to normal, write `@dof none`.

## In code

```
Akari "Good evening. Is it all right if I come in?"
@effect mosaic strength=24
For a moment, my vision seemed to warp.
@effect-off
When I blinked, the sunset was back to normal.
@dof sprites blur=8 time=600ms
Akari "Is something wrong?"
```

For details, see [@effect](/en/reference/effect/), [@effect-off](/en/reference/effect-off/) and [@dof](/en/reference/dof/).
