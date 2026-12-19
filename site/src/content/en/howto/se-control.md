---
title: Layer and loop sound effects
category: sound
order: 2
summary: Layer sound effects on separate channels, play them on a loop, and stop them
---

Sound effects play one at a time on each numbered channel. If you play another sound effect on the same channel, the previous sound stops and the new one replaces it. By using different channels, you can play several sound effects at once. Sounds that keep going, such as rain or a radio, are played on a loop and stopped when they're no longer needed.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Loop a sound effect

1. On the "Script" screen, add `@se` just before where the sound should play, with the sound file, `channel=1` and `loop=true` (here, `@se radio.wav channel=1 loop=true`). As you type `@` and the file name, suggestions appear.
2. You can also click the tag on the right of the `@se` line to choose `file` (`radio.wav`), enter `1` in `channel`, and check `loop` in the panel on the right.

Looping sound effects are easier to manage on a channel other than 0, so they don't collide with other sound effects (if you leave `channel` out, it's 0).

## Layer sounds on another channel

While the radio is playing, play `gust.wav` with `@se gust.wav`, leaving the channel at 0. Because the channels differ, the radio doesn't stop, and the sound of the wind plays over it.

The list below the preview on the right shows the sound effects looping as of the selected line, with their channel numbers ("Sound 1" is channel 1). Sound effects that play only once aren't listed.

## Stop a looping sound effect

1. Add `@stop-se` just before where it should stop, with the channel number (`@stop-se channel=1 time=1s` here).
2. To fade it out gradually, set `time` (or click the line's tag to enter `channel` and `time` in milliseconds in the panel on the right).

When you select a line after it stops, `radio` no longer appears in the list below the preview.

To change only the volume of the sound effects that are playing, use `@se-volume`.

## In code

```
I switched on the radio in my pocket.
@se radio.wav channel=1 loop=true
Through the static, someone was talking about the weather.
@se gust.wav
Suddenly, a strong wind blew.
@stop-se channel=1 time=1s
When I turned off the radio, it was quiet again.
```
