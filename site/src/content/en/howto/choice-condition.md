---
title: Show or lock choices with conditions
category: flow
order: 1
summary: Depending on a variable's value, hide a choice or show it in a state that can't be clicked
---

On a choice line, you can write a condition for showing it (`if=`) and a condition for locking it (`locked=`). Here, the shelf choices change depending on whether the player has made a library card (the variable `game.card`). When the player makes a card, run `@set game.card = true` in an earlier scene (for how to set variables, see [Change the ending with flags](/en/howto/ending-flags/)).

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

```
@choice
- The star atlas shelf -> #stars
- The fairy tale shelf -> #tales
- The shelf at the back of the stacks -> #archive
- The new arrivals shelf -> #new
@end
```

## Show it locked

1. On the "Script" screen, put the cursor at the end of the `- The shelf at the back of the stacks -> #archive` choice line.
2. Type a space followed by `locked=(!game.card)`.

```
- The shelf at the back of the stacks -> #archive locked=(!game.card)
```

`locked=(expression)` makes the choice unclickable when the expression is true. `!game.card` means "`game.card` is not true," so the choice can't be clicked unless the player has made a card. Use this when you want to show that a condition hasn't been met instead of hiding the choice.

## Show it only when the condition is met

1. Put the cursor at the end of the `- The new arrivals shelf -> #new` choice line.
2. Add a space followed by `if=(game.card)`.

```
- The new arrivals shelf -> #new if=(game.card)
```

`if=(expression)` hides the choice when the expression is false. When a choice is hidden, the remaining choices close up the gap. Lines with `if=` show a condition tag on the right.

![Two choice lines with conditions added.](/shots/en/h-choice-condition-code.webp)

## Check it by playing

If the player didn't make a card, "The shelf at the back of the stacks" is shown but can't be clicked, and "The new arrivals shelf" isn't shown.

![Without a card.](/shots/en/h-choice-condition-game.webp)

If the player made a card, all four can be clicked.

![With a card.](/shots/en/h-choice-condition-game2.webp)

## Things to watch out for

- Always put the expression in `( )`.
- You can write `if=` and `locked=` together on the same line.
- If every choice has `if=`, you get a warning in Check. If all the conditions are false, not a single choice is shown and the game stops there. Leaving one choice without a condition is the safe way.

The list of parameters you can write on a choice line is in the [@choice reference](/en/reference/choice/).

## In code

```
@choice
- The star atlas shelf -> #stars
- The fairy tale shelf -> #tales
- The shelf at the back of the stacks -> #archive locked=(!game.card)
- The new arrivals shelf -> #new if=(game.card)
@end
```
