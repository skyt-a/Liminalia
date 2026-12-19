---
title: Add expressions and switch between them
category: chara
order: 2
summary: Add variants to a character, and change only the expression while the sprite stays on screen
---

Sprites with different expressions or poses are added as "variants" of a character. Once added, a variant can be chosen on `@chara`.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Add a variant

1. Open "Characters" at the top, and choose a character from the list on the left.
2. Click "Add a variant" at the end of the "Expressions" row, and choose an image. You can also drag images onto this row.

![The Characters screen. Click "Add a variant."](/shots/en/h-chara-expression-add.webp)

The image is saved in the same folder as the character's other images, and its file name (without the extension) becomes the name of the variant. Its position and size are matched automatically to the image of the base variant.

![A surprised variant has been added.](/shots/en/h-chara-expression-added.webp)

Click a variant to open more settings below it, where you can rename or delete the variant. If its position or size is off, click "Adjust position" and fix it as described in [Adjust sprite position and size](/en/howto/chara-position/).

## Choose the base variant

When a character has two or more variants, "Base variant" appears below "Expressions." The variant chosen here is used when a sprite is shown without a variant. If none is chosen, normal is used if there is one, then default, then the first variant in the row.

![The base variant.](/shots/en/h-chara-expression-base.webp)

## Change only the expression

To change only the expression while the sprite stays on screen, write `@chara` again with the new variant.

1. On the "Script" screen, add `@chara` just before the dialogue where the expression should change (here, `@chara Akari surprised time=300ms`). As you type `@`, the character name, and the variant name, suggestions appear.
2. You can also click the tag on the right of the `@chara` line to choose `who`, click "surprised" in the faces of `variant` (leaving `at` as "(not set)"), and enter `time` (in milliseconds) in the panel on the right.

A character on screen keeps the position, sprite set and flip you don't specify, so only the expression changes, in the same place.

![Before the change.](/shots/en/h-chara-expression-game.webp)

![Changed to surprised.](/shots/en/h-chara-expression-game2.webp)

When `cross` is checked (the default), the old and new expressions are overlapped as they change.

## In code

```
@chara Akari normal
Akari "Hey, do you think anyone still uses that building?"
@chara Akari surprised time=300ms
Akari "Oh! A window just lit up!"
```

The full list of parameters is in [@chara](/en/reference/chara/).
