---
title: Full-screen text (sound novel style) and vertical writing
category: text
order: 3
summary: Show text paragraph after paragraph over the whole screen with NVL, and write it vertically
---

Showing text over the whole screen, paragraph after paragraph, without a message window, as in a sound novel (a style of visual novel where the text fills the screen), is called NVL. In NVL, clicking doesn't clear the previous paragraph; the text keeps going down the screen.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Switch to NVL

1. On the "Script" screen, add `@nvl on` where you want NVL to start (here, after the background line). As you type `@`, suggestions appear, and you can also click the tag on the right of the line to set `mode` in the panel on the right.

From here on, dialogue and narration pile up as paragraphs over the whole screen.

![Three paragraphs piled up in NVL.](/shots/en/h-nvl-game.webp)

## Clear the text

When the paragraphs build up, clear the text at a break in the story.

1. Write `@clear` on the line where you want to clear the text.

The next paragraph starts at the top of an empty screen. Used with the message window, it clears the text in the message window.

## Write vertically

Vertical writing is a Japanese layout in which each line runs from top to bottom.

1. Write `@vertical on` where you want vertical writing to start (or click the line's tag and set `mode` to "on" in the panel on the right).

Lines go from right to left, and ruby (the small reading aids for Japanese characters) appears to the right of the characters.

![Vertical writing in NVL. The paragraphs line up from right to left.](/shots/en/h-nvl-game2.webp)

Vertical writing also works with the message window. If you haven't set the position and size of the message window, it's placed as a tall box on the right of the screen. To make the whole project vertical, check "Vertical text" under "Message window" in Game settings.

## Switch back

Run `@vertical off` to go back to horizontal writing, and `@nvl off` to go back to the message window. Switching NVL or vertical writing clears the text on screen.

![Back to the message window.](/shots/en/h-nvl-game3.webp)

You can change the space between paragraphs with "NVL paragraph gap (relative to the text size)" under "Text" in Game settings.

## In code

```
@bg hill_dusk.webp
@nvl on
No one was on the hill at dusk.
The wind stirred the grass, and a bird called in the distance.
I climbed the slope, holding the borrowed book to my chest.
@clear
@vertical on
　丘の上の天文台は、今日も扉を閉ざしている。
　扉の前に、一枚の{r 栞|しおり}が落ちていた。
@vertical off
@nvl off
Akari "...Whose is this?"
```

The two vertical lines are left in Japanese, the language vertical writing is meant for. They say that the observatory on the hill has its door shut again today, and that a bookmark (栞, with the ruby しおり) lies in front of the door.
