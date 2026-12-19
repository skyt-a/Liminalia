---
title: Decorate text
category: text
order: 1
summary: Add ruby, emphasis dots, bold, color, text size, highlighting and moving text
---

To add ruby to part of the text, or to change its color or size, put markup enclosed in `{` and `}` inside dialogue or narration. You don't need to add separate command lines.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Add ruby and emphasis dots

Ruby is the small reading aid printed above Japanese characters, and emphasis dots are marks placed over Japanese characters to stress them. The examples in this section are in Japanese.

1. On the "Script" screen, edit the dialogue or narration line you want to decorate.
2. For ruby, write `r` followed by the base text, `|` and the reading, as in `{r 栞|しおり}`. For emphasis dots, enclose the characters you want dotted, as in `{dot 大事な}`.

You can also add ruby by selecting characters in the text and pressing ⌘⌥R. The cursor moves to where the reading goes, so just type the reading. For a word whose reading is in the glossary, the reading is filled in too. Choose "Add ruby from glossary readings" in the menu on the script heading (the file name) to add ruby, scene by scene in the open file, to the first occurrence of each word that has a reading.

In the game, ruby appears in small type above the base text, and emphasis dots appear above the characters.

![The game screen. Ruby on 栞 and emphasis dots on 大事な.](/shots/en/h-text-decor-game.webp)

## Bold, color, text size and highlighting

In the same way, enclose the text you want to decorate.

| Markup | How it looks |
|---|---|
| `{b bold}` | Bold |
| `{i italic}` | Italic |
| `{c #e5484d color}` | Changes the text color (the color is `#` and six letters or digits) |
| `{size 36 large text}` | Changes the text size (the number is in px) |
| `{mark #3e63dd highlight}` | Paints color behind the text, like a highlighter pen |

![The game screen. Bold, red, large and highlighted text.](/shots/en/h-text-decor-game2.webp)

Markup can be nested. `{b {c #e5484d red bold}}` gives red bold text. To make ruby bold, enclose the ruby from the outside, as in `{b {r 栞|しおり}}` (you can't put other markup inside the base text or the reading of ruby).

## Make text move

Write `{fx motion text}`, and the enclosed text moves.

| Motion | How it looks |
|---|---|
| shake | Trembles |
| wave | Waves, each character slightly behind the one before |
| pop | Pops in with a bounce |
| fade | Fades in slowly |
| glow | Glows softly |

After the motion name, you can write multipliers for size (`strength=`) and speed (`speed=`). 1 is normal: `{fx shake strength=3 speed=2 scary}` trembles hard and fast, and `{fx wave strength=0.5 speed=0.5 gently}` waves small and slowly. You can leave out either one.

## Choose markup from suggestions

Type `{` in the text, and suggestions for markup appear with descriptions. Choose one to insert the start of that markup.

![Markup suggestions that appear when you type { in the script.](/shots/en/h-text-decor-complete.webp)

## Emphasis dot shape and ruby size

The shape of emphasis dots (sesame, dot, open circle, filled circle, triangle) and the size of ruby are set for the whole project. Open "Game settings" at the top of the screen, and change "Emphasis mark" and "Ruby size (relative to the base text)" under "Text."

![Text in Game settings, with the ruby size and emphasis mark.](/shots/en/h-text-decor-settings.webp)

To show `{`, `}` or `\` as ordinary characters in the text, put `\` in front of them: `\{`, `\}` and `\\`.

## In code

```
　{r 栞|しおり}をはさんだページには、{dot 大事な}ことが書いてあった。
　{b Bold}, {c #e5484d color}, {size 36 large text}, {mark #3e63dd highlight}.
　{fx shake trembling text} and {fx glow glowing text}.
　{fx shake strength=3 speed=2 text that trembles hard}
```

The first line is the Japanese example from above, with ruby on 栞 (bookmark) and emphasis dots on 大事な (important).
