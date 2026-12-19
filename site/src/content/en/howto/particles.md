---
title: Make snow or rain fall
category: stage
order: 5
summary: Make snow, rain or cherry blossoms fall with @particles, and stop them
---

With `@particles`, you can make snow, rain, cherry blossom petals and the like fall across the screen. Once it starts, it keeps falling until you run `@particles-off`. It doesn't stop when the page moves on.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Make snow fall

1. On the "Script" screen, add `@particles` after the line just before where it should start falling (here, "Night had fallen, and the hill had grown bitterly cold."): `@particles snow wind=30 layer=front`. As you type `@` and the preset name, suggestions appear.
2. You can also click the tag on the right of the `@particles` line to edit its parameters in the panel on the right: set `preset` to `snow`, enter `30` in `wind` for a crosswind (positive values blow to the right), and set `layer` to `front` so it falls in front of the sprites too.

From the next line of dialogue, snow falls while drifting to the right.

[![Snow drifts to the right in front of Sou.](/video/howto/particles-snow.webp)](/video/howto/particles-snow.mp4)

Set `preset` to "rain," and it rains instead.

[![Rain falls in front of Sou.](/video/howto/particles-rain.webp)](/video/howto/particles-rain.mp4)

| preset | What falls |
|---|---|
| rain | Rain |
| snow | Snow |
| sakura | Cherry blossom petals |
| sparkle | Sparkles |
| dust | Dust |

| Parameter | What it sets |
|---|---|
| count | Number of particles (each kind's default if left out) |
| speed | Speed factor (1 by default) |
| wind | Crosswind (px per second; positive values blow to the right) |
| size | Size factor (1 by default) |
| color | Color |
| opacity | Opacity (0 to 100) |
| layer | Where to place it (back is between the background and the sprites, front is in front of the sprites, fx is over the whole screen; fx by default) |
| image | Image to make fall (chosen from "Images" in the assets; each kind's own shape if left out) |
| time | Fade-in time when it starts falling (500ms by default) |

## Stop

1. Add `@particles-off time=2s` after the line just before where it should stop (here, "...It's snowing."), or click the tag on `@particles-off` and enter `2000` (milliseconds) in `time` in the parameter panel on the right.

When the next text appears, the snow fades away over 2 seconds.

[![The snow fades away over two seconds.](/video/howto/particles-off.webp)](/video/howto/particles-off.mp4)

If you don't write `name`, everything that's falling stops. To make snow and rain fall at the same time and stop only one of them, set a name in `name` of `@particles`, and pass the same `name` to `@particles-off`.

## In code

```
@bg hill_night.webp
@chara Sou normal
Night had fallen, and the hill had grown bitterly cold.
@particles snow wind=30 layer=front
Sou "...It's snowing."
@particles-off time=2s
The snow kept falling for a while, then finally stopped.
```

For details, see [@particles](/en/reference/particles/) and [@particles-off](/en/reference/particles-off/).
