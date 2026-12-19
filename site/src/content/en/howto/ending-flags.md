---
title: Change the ending with flags
category: flow
order: 3
summary: Record what the player chose in a variable, and change the ending text with a condition
---

Record what the player chose in a variable (a flag), and use a condition in the ending to change the text. Here you add the choices "Promise to come back" and "Nod and leave the library" to the tutorial's ending, and change the last sentence depending on whether the player promised and which book they borrowed (`game.book`).

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

```
@choice
- Promise to come back -> #promise
- Nod and leave the library -> #leave
@end

# promise
Shiori "Okay. I'll be waiting."

# leave
@scene-change hill_dusk.webp
On the way home, I walked down the hill, holding the {= game.book} to my chest.
```

## Record the choice

1. On the "Script" screen, add `@set game.promise = true` right under the `# promise` label. As you type `@` and variable names, suggestions appear.

`game.promise` becomes `true` only when the story goes to the `# promise` scene.

## Add a condition

1. After the last narration line, "On the way home, I walked…," add an `@if` block (`@if` through `@end`) and write the text for when the condition is met between them.

```
@if game.promise && game.book == "star atlas"
That night, remembering my promise, I looked for stars from my window.
@end
```

In the condition, `&&` means "and," and `==` means "is equal to."

## Write the text for other cases

1. Before `@end`, add `@elif game.promise` and the narration for when that condition is met ("I found myself looking forward to the next day after school.").
2. Below that, add `@else` and the narration for when no condition is met ("The ring of the library bell still lingered in my ears.").

![@if, @elif, @else and @end in order.](/shots/en/h-ending-flags-code.webp)

The conditions are checked from the top, and only the lines under the first one that matches run.

## Set the initial value on the Variables screen

Click "Variables" at the top of the screen to see the list of variables used in the project. Type `false` in the "Initial value" field of `game.promise` and press Enter, and it starts at `false` every time the player chooses "New Game." Click a row to see the lines that set the value ("Set at") and the lines that read it ("Read at"), and click one of them to go to that line.

![The Variables screen. The initial value of game.promise is set to false.](/shots/en/h-ending-flags-vars.webp)

## Check it by playing

If the player borrowed the star atlas and promised, the `@if` text appears.

![After borrowing the star atlas and promising.](/shots/en/h-ending-flags-game.webp)

If the player didn't promise, the `@else` text appears.

![Without the promise.](/shots/en/h-ending-flags-game2.webp)

## In code

```
# promise
@set game.promise = true
Shiori "Okay. I'll be waiting."

# leave
@scene-change hill_dusk.webp
On the way home, I walked down the hill, holding the {= game.book} to my chest.
@if game.promise && game.book == "star atlas"
That night, remembering my promise, I looked for stars from my window.
@elif game.promise
I found myself looking forward to the next day after school.
@else
The ring of the library bell still lingered in my ears.
@end
```

The initial value goes into `variables` in liminalia.json (`"game.promise": false`).
