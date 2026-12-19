---
title: Remember the book
order: 7
summary: Store the choice in a variable and use it later in the text
---

In the ending, have Shiori mention the book you borrowed. To remember what the player chose, use a variable.

## Store it in a variable

Right below `# stars` and `# tales`, add an `@set` line to store the name of the book in a variable.

```
# stars
@set game.book = "star atlas"
@chara Shiori surprised
```

Add `@set game.book = "book of fairy tales"` below `# tales` the same way.

## Use it in the text

Write `{= game.book}` in the text to show the value of the variable there. Change the two lines of the ending as follows.

```
Shiori "When you bring back the {= game.book}, tell me what you thought."
On the way home, I walked down the hill, holding the {= game.book} to my chest.
```

![The game. The name of the chosen book appears.](/shots/en/g7-ending.webp)

## The variable list

Click "Variables" at the top of the screen to see the variables used in the project, and where each one is set and read.

![The Variables screen. game.book with its initial value and the number of places it is set and read.](/shots/en/t7-vars.webp)

Variables that start with `game.` are saved with the game and come back when you load. For things that should be shared by every save (such as whether the player has finished the game), start the name with `system.`.
