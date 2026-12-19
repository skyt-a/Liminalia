---
title: Add one-shot effects
category: stage
order: 10
summary: Use flashes, blinks, cut-ins, flipbooks and timed screen effects as effects that remove themselves once they've played
---

Effects that remove themselves once they've played, such as a white flash at the moment of impact, a blink as a character wakes up, or a cut-in that shows a picture of a clue, work with a single command line. You don't need a separate command to remove them. Each one waits until it finishes before the story goes on, and players can click to jump to the end.

## Flash

1. On the "Script" screen, write `@flash` where the effect should go (for example, `@flash invert count=2 time=50ms`). As you type `@`, suggestions appear, and clicking the tag on the right of the line opens its parameters on the right.
2. Choose the kind of frame (`white`, `black`, `color` for a color you choose, or `invert` to invert the screen colors), and set the number of flashes with `count`.

[![The screen colors invert twice.](/video/howto/flash.webp)](/video/howto/flash.mp4)

## Blink

With `@blink`, eyelids close from the top and bottom, stay closed for a moment, then open. Use it for scenes where a character wakes up or faints. Set the number of blinks with `count`, and the time to close, stay closed and open with `close`, `hold` and `open`.

[![The eyelids close and open twice.](/video/howto/blink.webp)](/video/howto/blink.mp4)

## Cut-in

`@cutin` slides in a framed image, holds it for a while, then pulls it out. Use it to show a clue, an item or a close-up of a face.

1. Write `@cutin` with the image to slide in (put the image in "Images" in the assets beforehand), such as `@cutin photo.png from=left time=1.5s rotate=-3`.
2. Set the direction it slides in from with `from`, how long it stays with `time`, and its tilt with `rotate` (or edit them in the panel on the right by clicking the line's tag).

[![A framed photo slides in from the left, pauses in the center and slides out.](/video/howto/cutin.webp)](/video/howto/cutin.mp4)

## Flipbook

`@flipbook` plays numbered images such as `slash_01.png` and `slash_02.png` in order. Use it for slashes, explosions or streaks of light. Write the image path with `{nn}` (2 digits) or `{n}` in place of the number, and set the number of frames in `frames`. To give each frame its own time, list milliseconds separated by commas in `durations`.

## Apply a screen effect for a set time

`@effect` (video distortion, color fringing, ripples and so on) normally lasts until `@effect-off`. Set `time` (such as `@effect glitch time=800ms`), and it's applied for that long and then removes itself.

## Players who reduce flashing lights

For players who set "Flashing lights" to "Reduced" in Config, a flash doesn't blink but lays a faint veil over the screen once.

## In code

```
@flash invert count=2 time=50ms
@blink count=2
@cutin photo.png from=left time=1.5s rotate=-3
@flipbook effects/slash_{nn}.png frames=8 blend=screen
@effect glitch time=800ms
```

For details, see [@flash](/en/reference/flash/), [@blink](/en/reference/blink/), [@cutin](/en/reference/cutin/), [@flipbook](/en/reference/flipbook/) and [@effect](/en/reference/effect/).
