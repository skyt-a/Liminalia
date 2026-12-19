---
title: Click waits, line breaks and text speed
category: text
order: 2
summary: Wait for a click partway through a line, break lines on the same page, and change how fast text appears
---

Each line of dialogue or narration is one page, which moves on with one click. To pause, break lines or change how fast the text appears within a page, put markup in the text.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Wait for a click partway through a line

1. On the "Script" screen, write `{click}` in a dialogue or narration line where you want the text to stop.

In the game, the text stops once it has shown everything up to `{click}`, and the click-wait icon appears.

![The text shown up to {click}.](/shots/en/h-text-wait-game.webp)

Click, and the rest appears on the same page. On the other hand, to go on to the next line without waiting for a click after a line finishes, write `{noclick}` at the end of the line ([Continue without waiting for a click](/en/howto/noclick/)).

![After the click. The rest appears on the same page.](/shots/en/h-text-wait-game2.webp)

## Break a line within the same page

Write `{br}` where you want the line break. The page stays the same, and the text continues on the next line.

![A page split into two lines by {br}.](/shots/en/h-text-wait-game3.webp)

## Change the text speed for part of a line

Write `{speed time text}`, and only the enclosed text appears at that time per character. `Akari "{speed 300ms ...}Is someone there?"` shows only the "..." slowly. Add `ms` (milliseconds) or `s` (seconds) to the time.

## Change the text speed from here on

1. Add `@text-speed` with the time per character (such as `@text-speed 80ms`). As you type `@`, suggestions appear, and you can also click the tag on the right of the line to enter `per-char` (in milliseconds) in the panel on the right.

From then on, text appears at this speed instead of the text speed the player chose in the game's Settings screen. To go back, run `@text-speed-reset`.

The text speed used the first time a player plays is set with "Text speed (ms per character)" under "Config defaults" in Game settings.

## Wait for a click without showing text

`@wait-click` waits for the player's click without showing new text. Use it, for example, when you want to pause once after the background changes, before the next text appears.

1. Add `@wait-click` at the line where you want to stop (here, after the `@bg` line).

In this example, after switching to the background of the hill at dusk, the game stops until the player clicks. The message window keeps showing the text of the previous page.

## In code

```
Somewhere in the back shelves, a page turned.{click} But no one should have been there.
The sign on the shelf said:{br}"Returns go here."
Akari "{speed 300ms ...}Is someone there?"
@text-speed 80ms
No answer. Only the wind rattling the window.
@text-speed-reset
@bg hill_dusk.webp
@wait-click
```
