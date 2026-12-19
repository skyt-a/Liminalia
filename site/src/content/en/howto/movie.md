---
title: Play videos
category: stage
order: 8
summary: Play a video such as an opening full screen, and play a video as the background and remove it
---

`@movie` plays a video across the whole screen, and waits until it ends before going on. Use it for an opening or a flashback video. To keep a video playing as the background, use `@bg-movie`.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

Put the videos in "Videos" on the "Assets" screen beforehand. Here, a 4-second `opening.mp4` and a looping `night_sky.mp4` are used.

## Play a video full screen

1. On the "Script" screen, add `@movie` after the line just before where the video should play (here, "All at once, I remembered the sunset on that hill."): `@movie opening.mp4 skip=true`. As you type `@` and the file name, suggestions appear.
2. You can also click the tag on the right of the `@movie` line to choose `opening.mp4` in `file` and check `skip` (so players can skip it with a click) in the parameter panel on the right.

When the text moves on, the video plays across the whole screen. The message window is hidden while it plays. When the video ends (or when the player clicks, if `skip` is checked), the story goes on to the next text.

[![A full-screen movie slowly zooms in on the hill at dusk.](/video/howto/movie.webp)](/video/howto/movie.mp4)

| Parameter | What it sets |
|---|---|
| volume | Volume (0 to 100; 100 by default) |
| skip | Can be skipped with a click (unchecked by default) |
| skip-seen | A video the player has watched to the end can be skipped with a click, even if skip isn't checked (checked by default) |
| mute | No sound |
| time | Fade-in time |
| menu | Show the quick menu while it plays |
| subtitles | Subtitle file (a WebVTT .vtt file, chosen from "Videos" in the assets) |

## Play a video as the background

1. Add `@bg-movie night_sky.mp4 mute=true` after the `@movie` line.
2. It loops by default (`loop`), and `mute=true` plays it with no sound (you can also set `file`, `loop` and `mute` in the parameter panel on the right).

The video keeps playing above the background image and below the sprites. The text goes on as usual.

[![The view of the hill at night pans behind Shiori.](/video/howto/movie-bg.webp)](/video/howto/movie-bg.mp4)

## Remove the background video

1. Add `@stop-bg-movie time=1s` after the line just before where the video should be removed (here, "The stars drifted slowly across the sky."), or click the line's tag to enter `1000` (milliseconds) in `time` in the parameter panel on the right.

The video disappears, and the background underneath (the library) shows again.

[![The movie fades out to reveal the library.](/video/howto/movie-stop.webp)](/video/howto/movie-stop.mp4)

To remove it after it has played through once, use `@wait-bg-movie`. It stops the loop and waits until the video plays to the end.

## In code

```
All at once, I remembered the sunset on that hill.
@movie opening.mp4 skip=true
@bg-movie night_sky.mp4 mute=true
Before I knew it, I was standing on the hill at night.
The stars drifted slowly across the sky.
@stop-bg-movie time=1s
When I opened my eyes, I was back in the library.
```

For details, see [@movie](/en/reference/movie/), [@bg-movie](/en/reference/bg-movie/) and [@stop-bg-movie](/en/reference/stop-bg-movie/).
