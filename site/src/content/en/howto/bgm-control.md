---
title: Stop and switch BGM
category: sound
order: 1
summary: Cross-fade from one BGM track to another, change the volume, and fade the BGM out to stop it
---

Once BGM starts, it keeps playing until you play another track or stop it. You can switch tracks where the scene changes, lower the volume before a quiet scene, or fade it out gradually and stop it.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Cross-fade to another track

If you play a different BGM while one is already playing, the track switches. With `crossfade`, the old track gets quieter while the new one gets louder, so the music switches without a break.

1. On the "Script" screen, add `@bgm` on the line just before where the track should switch, with the new track and `crossfade` (here, `@bgm hill_wind.wav crossfade=2s`). As you type `@` and the file name, suggestions appear.
2. You can also click the tag on the right of the `@bgm` line to choose the track in `file` and enter the cross-fade time in milliseconds (`2000`) in `crossfade` in the panel on the right.

Without `crossfade`, the old track stops at once and the new one starts. To start the new track quietly and bring it up gradually, enter a fade-in time in `time`.

## Set the loop points

By default, BGM goes back to the beginning and repeats when it reaches the end (`loop`). To repeat from after the intro, set where the loop starts in `loop-start` and where it ends in `loop-end` (either on the `@bgm` line or in the parameter panel on the right). Both are times (in milliseconds) from the beginning of the track.

If loop points (LOOPSTART and LOOPLENGTH) are written into the track's file, it loops at those points even if you don't enter them.

## BGM volume

1. On the line just before where the volume should change, write `@bgm-volume` with the volume (0 to 100) and `time` (how long the change takes, such as `@bgm-volume 40 time=1s`).
2. You can also click the tag on the right of the `@bgm-volume` line to enter `volume` and `time` (in milliseconds) in the panel on the right.

Below the preview on the right, the BGM playing as of the selected line is listed with its volume (in this example, `hill_wind` at volume 40).

## Stop the BGM

1. On the line just before where the BGM should stop, write `@stop-bgm` (to fade it out gradually, add `time=`, such as `@stop-bgm time=3s`, or click the line's tag and enter a fade-out time in milliseconds in `time` in the panel on the right).

When you select a line after it stops, the BGM no longer appears below the preview on the right.

To continue later from the same point, use `@pause-bgm` and `@resume-bgm`.

## In code

```
@bgm quiet_night.wav
@bg library.webp
After school, the library was quieter than usual.
I returned my book and stepped out into the hallway.
@bgm hill_wind.wav crossfade=2s
@bg hill_dusk.webp
When I reached the top of the hill, the wind picked up.
For a while, I gazed at the lights of the town.
@bgm-volume 40 time=1s
Before I knew it, it had gotten completely dark.
@stop-bgm time=3s
```
