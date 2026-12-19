---
title: Customize the title screen
category: system
order: 1
summary: Set the title screen's background, BGM and title logo, and change the title screen after the player finishes the game
---

The title screen's background, BGM and title logo are set under "Title screen" on the Game settings screen. Choosing the background and BGM is also covered in [Set up the title screen and the ending](/en/tutorial/title/) in the tutorial.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library." The background `hill_morning.webp` is from the sample assets ("Add sample assets" in the "…" menu of the Assets screen adds it).

## Add the title logo to the assets

For the title logo, use a PNG image with a transparent background.

1. Click "Assets" at the top of the screen, and choose "Images" on the left.
2. Click "Add files" and choose the logo image.

![The Assets screen, with the title logo added to Images.](/shots/en/h-title-custom-asset.webp)

## Choose the background, BGM and title logo

1. Click "Game settings" at the top of the screen, and choose "Title" above the preview on the right.
2. Under "Title screen" in the panel on the left, choose "Background," "BGM" and "Title image."

![The title screen settings in Game settings. Choose the background, BGM and title logo.](/shots/en/h-title-custom-settings.webp)

Your choice is saved right away and shown in the preview on the right. "BGM volume" is 0 to 100, and 100 when empty.

When you choose a title logo, the logo appears instead of the text of the project's title. If you want neither the logo nor the text, such as when the title is painted into the background picture, don't choose a title logo and uncheck "Show the title text."

![The title screen, with the title logo over the background.](/shots/en/h-title-custom-game.webp)

## Change the title screen after the player finishes the game

After the player plays the game to the end, you can change the title screen's background, BGM and title logo. Store the fact that the game has been finished in a variable that starts with `system.` (a variable shared by all save data), and switch the title screen with that variable.

1. On the "Script" screen, add `@set system.cleared = true` at the end of the script. As you type `@` and variable names, suggestions appear.
2. Under "Title screen" in "Game settings," click "Add title" in "Title after clearing, etc."
3. Enter `(system.cleared)` in "Condition," and choose `hill_morning.webp` in "Background."

![Title after clearing, etc., with (system.cleared) as the condition and hill_morning.webp as the background.](/shots/en/h-title-custom-variants.webp)

When the condition holds, only the items you chose (background, BGM, logo) are replaced. Items you didn't choose stay as you chose them in the fields above. If you list several, the first one whose condition holds is used. Only variables that start with `system.` can be used in conditions.

When you play to the end and return to the title screen, the background has changed.

![The title screen after the game has been finished, now with the morning hill as the background.](/shots/en/h-title-custom-cleared.webp)

## In code

```
# ending
@scene-change hill_dusk.webp
On the way home, I walked down the hill, holding the {= game.book} to my chest.
@set system.cleared = true
```
