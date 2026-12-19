---
title: Zoom in and out with the camera
category: stage
order: 4
summary: Zoom and move the whole screen with @camera, and move only the background
---

With `@camera`, you can enlarge the whole screen (the background and sprites) or move it up, down, left and right. Use it to move in on a character's face or look around a landscape. You can also move only the background.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Move in on a character

1. On the "Script" screen, add a `@camera` line after the dialogue just before where the camera should move in (here, "Good evening. Is it all right if I come in?"): `@camera zoom=1.5 y=-100 time=1500ms`. As you type `@`, suggestions appear.
2. You can also click the tag on the right of the `@camera` line to enter `1.5` in `zoom`, `-100` in `y` (to move toward the face), and `1500` (milliseconds) in `time` in the parameter panel on the right.

Over 1.5 seconds, the camera moves in toward Akari's face.

[![The camera zooms in on Akari and the background together.](/video/howto/camera-zoom.webp)](/video/howto/camera-zoom.mp4)

`x` and `y` are the position of the camera. A positive `x` moves the camera right, so the view scrolls left. A negative `y` moves the camera up, so the view scrolls down.

| Parameter | What it sets |
|---|---|
| zoom | Zoom factor (1 is actual size; above 1 zooms in, below 1 zooms out) |
| x, y | Horizontal and vertical position of the camera (px) |
| rotate | Rotation angle (degrees) |
| from-zoom, from-x, from-y, from-rotate | Values at the start of the motion (if left out, from the current values) |
| time | Time the motion takes (1 second by default) |
| ease | Easing of the motion (ease, linear, easeOutSine and so on; click the field to list them) |
| wait | Wait until the motion finishes before continuing (checked by default) |

The camera doesn't move the message window.

## Reset the camera

1. Add `@reset-camera` on the line after where the camera should go back (here, after "I love watching the sunset from this hill."): `@reset-camera time=800ms` (or click the line's tag and enter `800` in `time` in the parameter panel on the right).

## Move only the background

`@camera` moves the sprites too. To move only the background, use `@layer-camera`, which moves a single layer.

1. Write `@layer-camera base zoom=1.3 x=150 time=2000ms` (or click the tag on the right of a `@layer-camera` line and set `layer` to "base", `zoom` to `1.3`, `x` to `150` and `time` to `2000` in the parameter panel on the right).

Only the background enlarges over 2 seconds and scrolls left. Akari's sprite doesn't move.

[![The background zooms in and moves left while Akari stays the same size.](/video/howto/camera-layer.webp)](/video/howto/camera-layer.mp4)

Besides `base` (the background), you can choose `layer` from `fg0` to `fg2`, the layers that show images. Reset a layer you moved with `@reset-layer-camera`.

## In code

```
@bg hill_dusk.webp
@chara Akari normal
Akari "Good evening. Is it all right if I come in?"
@camera zoom=1.5 y=-100 time=1500ms
Akari "I love watching the sunset from this hill."
@reset-camera time=800ms
@layer-camera base zoom=1.3 x=150 time=2000ms
The wind blew, and the distant lights of the town blurred.
```

For details, see [@camera](/en/reference/camera/), [@reset-camera](/en/reference/reset-camera/) and [@layer-camera](/en/reference/layer-camera/).
