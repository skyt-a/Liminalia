---
title: Change the name in the name box
category: text
order: 8
summary: Change only what the name box shows, such as "???" for a hidden identity or a name the player entered, while the character stays the same
---

To show a character who hasn't introduced themselves as "???," or to show a name the player entered, change only the name shown in the name box (the display name). The speaker doesn't change, so lip sync, the dimming of characters who aren't speaking, the name color and voice numbering all keep working as that character.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Change it for one line

1. On the "Script" screen, add `{name ???}` right after the speaker's name (before the quotation mark) on the dialogue line whose name you want to change.

![A dialogue line in the script, reading Sou{name ???} "...Who's there at this hour?".](/shots/en/h-name-display-inline.webp)

In the game, only the name box of that line shows "???."

![A line of dialogue with "???" in the name box.](/shots/en/h-name-display-game.webp)

`{name …}` can contain text and `{= expression}`. Write `Player{name {= game.player}} "…"` to show a name stored in a variable.

## Keep it changed until they give their name

To change it for many lines in a row, use `@name`.

1. On the line before the first line of dialogue you want to change, write `@name` with the speaker's name and `as=` for the name to show in the name box (here, `@name Sou as=???`). As you type `@` and the character name, suggestions appear, and you can also click the tag on the right of the line to edit `who` and `as` in the panel on the right.
2. Where you want the original name back, write `@name-off` with the speaker's name (`@name-off Sou`; leave `who` out to reset every character whose name you changed).

## Things to watch out for

- `{name …}` on a line takes priority over `@name`.
- The display name also appears in the backlog, in NVL mode and in text-to-speech.
- Read status and translations are decided by the speaker and the text. Adding a display name doesn't throw them off.

## In code

```
Sou{name ???} "...Who's there at this hour?"
@name Sou as=???
Sou "No one worth naming."
@name-off Sou
Sou "I'm Sou. I come up to this hill now and then."
```

For details, see [@name](/en/reference/name/) and [@name-off](/en/reference/name-off/).
