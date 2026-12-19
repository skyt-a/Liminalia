---
title: Branch with choices
order: 6
summary: Show choices and split the story with labels and jumps
---

When Shiori asks "Would you like to borrow a book before you go?", show choices for which book to borrow. Shiori reacts differently depending on the book you pick.

## Add choices

Below the last line of dialogue, write two choices inside `@choice` and `@end`.

```
@choice
- Borrow the star atlas -> #stars
- Borrow the old book of fairy tales -> #tales
@end
```

Each choice line has the form `- text shown on screen -> #label to jump to`. Type `#` to see suggestions for existing labels (you can also write a label name before defining that label).

## Write where the choices lead

Each choice leads to a label. Write three labels, `# stars`, `# tales` and `# ending`, with a sprite and dialogue under each one. At the end of `# stars`, add `@jump #ending` to jump to the ending. `# tales` simply continues into `# ending` below it.

```
# stars
@chara Shiori surprised
Shiori "The star atlas? I hear the sky will be clear tonight."
@jump #ending

# tales
@chara Shiori think
Shiori "Fairy tales... I read them all the time when I was little."

# ending
@se chime.wav
The chime rang to send everyone home.
@chara Shiori smile
Shiori "When you bring it back, tell me what you thought."
@scene-change hill_dusk.webp
On the way home, I walked down the hill, holding the book to my chest.
```

`@scene-change` changes the scene. In one line, it darkens the screen, removes all sprites, changes the background and brightens the screen again.

⌘-click (Ctrl+click on Windows) a jump target in a choice or `@jump` line, or press F12 on that line, to jump straight to that label.

## Check it in the flowchart

Click "Flowchart" at the top of the screen to see how the labels connect. You can see the story split in two at the choice and come back together at the ending.

![The flowchart. From #start, the choice splits into #stars and #tales, which meet again at #ending.](/shots/en/t6-flow.webp)

![The game. The choices appear.](/shots/en/g6-choice.webp)
