---
title: Continue without waiting for a click
category: text
order: 7
summary: Move on to choices or effects with the line still on screen, so the player can read the question while choosing
---

Dialogue and narration normally wait for a click once they finish showing. Write `{noclick}` at the end of a line, and when that line finishes showing, the story goes on to the next line without waiting for a click. The text stays in the message window, so you can show choices while the question is still on screen, or put an effect in the middle of a conversation.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Show choices with the question still on screen

Here you show the choices while the tutorial's line just before them, "Would you like to borrow a book before you go?", stays on screen.

1. On the "Script" screen, add `{noclick}` at the end of the dialogue line just before the choices (right after the closing quotation mark).

```
Shiori "Would you like to borrow a book before you go?"{noclick}
```

In the game, the choices appear as soon as the line finishes showing. The line stays in the message window.

![The two choices appear while "Would you like to borrow a book before you go?" stays on screen.](/shots/en/h-noclick-game.webp)

## Put an effect in the middle of dialogue

Add `{noclick}` to a line of dialogue and put a command such as `@quake` or `@se` on the next line. The effect starts with the line still on screen, and when it ends, the next line of dialogue follows.

```
Shiori "Wait—"{noclick}
@quake time=500ms
Shiori "...Did the ground just shake?"
```

## Things to watch out for

- `{noclick}` can only go at the end of a line. Writing it in the middle of a line or in choice text is an error in Check.
- The text left on screen is cleared by the next line of text. Commands that clear the text (`@clear`) or hide the message window (`@window hide`) also clear it.
- During auto and skip, it also goes on without waiting. Voice isn't cut off; it stops when the next page comes.
- You don't need to write it in translation files. Whether to wait is decided by the original text.

## In code

```
Shiori "Would you like to borrow a book before you go?"{noclick}
@choice
- Borrow the star atlas -> #stars
- Borrow the old book of fairy tales -> #tales
@end
```
