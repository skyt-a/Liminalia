---
title: Add sweat drops and anger marks to sprites
category: chara
order: 9
summary: Show symbols such as sweat, anger, surprise and question marks above or beside a character's head, moving with the sprite
---

Manga symbols, such as a sweat drop when a character panics or an anger mark when they're angry, can be attached to a sprite with `@emote`. The head's position is worked out from the sprite's picture automatically, so the symbol appears beside the head without setting coordinates.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Attach a symbol

1. On the "Script" screen, add `@emote` on a line after the sprite is shown (here, `@emote Akari sweat`). As you type `@`, the character name, and the symbol type, suggestions appear.
2. You can also click the tag on the right of the `@emote` line to choose the character (`Akari`) in `who` and the kind (`sweat`) in `type` in the panel on the right.

[![A sweat drop appears beside Akari’s head.](/video/howto/chara-emote.webp)](/video/howto/chara-emote.mp4)

| type | Symbol | Where it goes (when `at` is omitted) |
|---|---|---|
| sweat | Sweat | Right of the head |
| anger | Anger | Right of the head |
| surprise | Surprise | Above the head |
| question | Question | Above the head |
| heart | Heart | Left of the head |
| sparkle | Sparkle | On the face |
| music | Musical note | Left of the head |
| image | The image chosen in `image` | Above the head |

An attached symbol moves with the sprite (moving, shaking, `@anim`) and stays when the expression changes. It disappears together with the sprite when the sprite is hidden, and doesn't come back when the sprite is shown again. A character can have one symbol at a time; attaching another replaces it. Characters who aren't on screen don't get one.

## Change where it goes and its size

| Parameter | What it sets |
|---|---|
| `at` | Where it goes: head (above the head), head-left, head-right (beside the head), face (on the face). Left and right are as seen on screen |
| `x`, `y` | Offset from that place (px) |
| `size` | Size (px; if omitted, decided from the size of the head) |
| `color` | Color (if omitted, the color for the kind) |

For a flipped sprite, the head's position is flipped to match.

## Show it for a moment

Enter a time in `time`, and the symbol shows for that long and then disappears. It isn't kept in the state then, so you don't need to remove it. To not go on until it disappears, check `wait`.

## Remove it

Use `@emote-off` with the character's name (such as `@emote-off Akari`, or choose `who` in the panel on the right). Leave `who` out (`@emote-off`) to remove the symbols from every sprite.

Symbols are kept in saves, and show up the same after load, going back and skipping.

## In code

```
@chara Akari normal at=left
@chara Sou normal at=right
Sou "Before a shooting star fades, make your wish three times. That's what they say."
@chara Akari surprised at=left
@emote Akari sweat
Akari "Three times? No way. They're too fast!"
@emote-off Akari
@emote Sou music time=1500ms
Sou "That's why everyone keeps their wishes short."
```

For details, see [@emote](/en/reference/emote/) and [Manga symbols and manga-style effects](/en/docs/script/#staging-effects) in the documentation.
