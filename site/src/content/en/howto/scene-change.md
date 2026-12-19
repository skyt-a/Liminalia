---
title: Fade out and change scenes
category: stage
order: 9
summary: Fade out, hide sprites, change the background and fade in with @scene-change, and stop or change the BGM too
---

Where the scene changes, a common sequence is to fade out, hide all sprites, change the background and then fade back in. `@scene-change` does all four at once. You can also stop or change the BGM while the screen is dark.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library." The backgrounds `hill_night.webp` and `hill_morning.webp` are from the sample assets ("Add sample assets" in the "…" menu of the Assets screen adds them).

## Add a scene change

Here, the story moves from a scene in the library to a scene on the hill at night.

1. On the "Script" screen, add `@scene-change` after the line just before where the scene should change (here, "The chime rang to send everyone home."): `@scene-change hill_night.webp time=1500ms`. As you type `@` and the file name, suggestions appear.
2. You can also click the tag on the right of the `@scene-change` line to choose the background for the next scene (`hill_night.webp`) in `image` and enter `1500` (milliseconds for the fade out and for the fade in, each) in `time` in the panel on the right.

In the game, the screen goes dark and the sprites disappear, and when it brightens, it's the hill at night. The message window is hidden once the screen is dark, and appears again with the next text.

[![Shiori disappears during the blackout and the hill at night replaces the library.](/video/howto/scene-change.webp)](/video/howto/scene-change.mp4)

## Stop or change the BGM while the screen is dark

1. On the `@scene-change` line (or in the parameter panel on the right when you click its tag), set `stop-bgm=true` to stop the BGM, or set `bgm=` to choose a new track.
2. Set `bgm-fade` to the time for the old track to fade out and for the new track to fade in.

Either one starts once the screen has gone dark. A track set with `bgm` loops at volume 100. To set the volume or the loop points, add a separate `@bgm` line after `@scene-change`.

## Other parameters

| Parameter | What it sets | Default |
|---|---|---|
| fade-out, fade-in | Set the fade out and fade in times separately | Same as time |
| hold | Time to stay dark | 0ms |
| color | Color of the fade | Black |
| hide-window | Hide the message window once the screen is dark | Checked |

If you leave `image` empty, the background stays as it is and only the sprites are hidden.

If you always fade out with the same time in your project, set `time` of `@scene-change` in [Command defaults](/en/howto/command-defaults/), and you won't have to enter it every time.

## In code

```
@scene-change hill_night.webp time=1500ms
@scene-change hill_night.webp stop-bgm=true bgm-fade=300ms
@scene-change hill_morning.webp bgm=quiet_night.wav
```

For details, see [@scene-change](/en/reference/scene-change/).
