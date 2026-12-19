---
title: Make extras (CG, replays, music room)
category: system
order: 4
summary: Make the lists of extras on the Project screen, and unlock CGs and replays in the scenario
---

"Extras" on the title screen can list CGs, replays and music. You make the lists on the Project screen and write where they become viewable (unlocked) in the scenario. The "Extras" button appears on the title screen once at least one of them is unlocked.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library." The background `hill_night.webp` is from the sample assets ("Add sample assets" in the "…" menu of the Assets screen adds it).

## Open the Extras screen

1. Click the project button at the top left of the screen (the cover image and the project name).
2. Click "Extras" at the top right.

![Extras on the Project screen.](/shots/en/h-extra-gallery-open.webp)

## Register CGs

1. Click "＋ Add" under "CG."
2. Enter "Name" and "Title." The title appears under the CG in Extras.
3. Choose the CG image with "＋ Add an image" under "Images." Choose more images to add variants; in Extras, clicking moves to the next variant.

![Registering a CG. Enter the name and the image.](/shots/en/h-extra-gallery-cg.webp)

Images are chosen from the "Backgrounds" assets. A CG is unlocked when its image is shown as a background. To make variants that are never shown viewable, use `@cg-unlock` described below.

## Register replays

1. Click "＋ Add" under "Scenes" (replays).
2. Enter the replay's name in "Name." You use it when you unlock the replay in the scenario.
3. In "Starts at," enter the scene where the replay begins, in the form "file#label." Here it's `start#stars`.
4. Enter "Title" and "Thumbnail" for it to appear in the list in Extras.

![Registering a replay. Enter the name and where it starts.](/shots/en/h-extra-gallery-replay.webp)

## Register music

1. Click "＋ Add" under "Music."
2. Choose the BGM in "Track," and enter the song title in "Title."

![Registering music. Enter the track and the title.](/shots/en/h-extra-gallery-music.webp)

Only tracks that have played at least once in the game can be listened to in Extras.

## Unlock replays

A replay can't be chosen in Extras until it's unlocked in the scenario.

1. On the "Script" screen, add `@replay-unlock` at the start of the scene you want as a replay, with the replay's name (`@replay-unlock stars` here). As you type `@`, suggestions appear, and you can also click the tag on the right of the line to enter `id` in the panel on the right.
2. Add `@replay-end` at the line where you want the replay to end (before `@jump #ending`).

When a replay is chosen in Extras, it plays from where it starts and returns to Extras at `@replay-end` or at the end of the script. In the main story, `@replay-end` does nothing, so you can leave it in the flow of the main story. Saving and loading aren't available during a replay.

## Unlock CG variants

Variants that are never shown as backgrounds are unlocked with `@cg-unlock`. It shows nothing on the screen.

1. At the line where you want to unlock it, write `@cg-unlock` with the variant image (here, `@cg-unlock hill_night.webp`), or click the line's tag to choose `image` in the panel on the right.

## Check it in the game

After you play to the end and return to the title screen, the "Extras" button appears.

![The Extras button on the title screen.](/shots/en/h-extra-gallery-title.webp)

![The CG gallery in Extras. Click to see the variants in turn.](/shots/en/h-extra-gallery-game-cg.webp)

![The Scenes tab (replays) in Extras.](/shots/en/h-extra-gallery-game-replay.webp)

![Music in Extras. Choose a track you've heard to play it.](/shots/en/h-extra-gallery-game-music.webp)

"Achievements" on the Extras screen is explained in [Add achievements](/en/howto/achievements/).

## In code

```
# stars
@set game.book = "star atlas"
@replay-unlock stars
@chara Shiori surprised
Shiori "The star atlas? I hear the sky will be clear tonight."
@replay-end
@jump #ending
```

```
@bg hill_dusk.webp
On the way home, I walked down the hill, holding the {= game.book} to my chest.
@cg-unlock hill_night.webp
```

For details, see [@replay-unlock](/en/reference/replay-unlock/), [@replay-end](/en/reference/replay-end/) and [@cg-unlock](/en/reference/cg-unlock/).
