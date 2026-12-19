---
title: Play sound
order: 5
summary: Add BGM and a sound effect and play them
---

Play quiet BGM in the library, and ring the bell on the door with a sound effect.

## Add sounds to the assets

On the Assets screen, choose "BGM" on the left and add `bgm/quiet_night.wav`, then choose "Sounds" and add `se/chime.wav`.

![The Assets screen with the BGM and sound effect added.](/shots/en/t5-assets.webp)

## Play BGM

In "Script," add `@bgm quiet_night.wav volume=40` right below `# start`. You can also click the `@bgm` tag and set `file` and `volume` in the right panel.

BGM loops until you stop it. To stop it, use `@stop-bgm`.

## Play a sound effect

After the second narration line, add `@se chime.wav` and one more line of narration. Type `@se ` to see suggestions for sound effect files.

```
# start
@bgm quiet_night.wav volume=40
@bg library.webp
After school, the library was quieter than usual.
By the returns shelf stood a girl I had never seen before, with an armful of books.
@se chime.wav
The bell on the door gave a small ring, and the girl looked up.
```

Check the sound in a test play. "Mute" in the preview silences sound only while you edit.
