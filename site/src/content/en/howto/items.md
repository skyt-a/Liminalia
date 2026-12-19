---
title: Give items and branch on whether the player has them
category: flow
order: 10
summary: Add and remove items such as keys and letters, change the text or choices depending on whether the player has them, and show the items screen
---

Items such as keys and letters are set up in `liminalia.json`, and added and removed with `@item-add` and `@item-remove`. The expression `item("name")` reads how many the player has, so you can use it in conditions and in choice conditions. Items are kept in saves, and come back as they were after load and going back.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Set up the items

Items are written as `items` in `liminalia.json` in the project folder. Inside `items`, write the name shown, a picture and a description for each name used from the script.

```json
"items": {
  "observatory_key": { "name": "Observatory key", "image": "items/key.png", "description": "An old brass key Sou left in your care." },
  "lens_cap": { "name": "Lens cap", "description": "The cap of the telescope's lens." }
}
```

| Item | Contents |
|---|---|
| `name` | The name shown on screen (required) |
| `image` | The picture shown on the items screen (a path from the "Images" folder of the assets; optional) |
| `description` | The description shown on the items screen (optional) |

Once `items` is written, "Items" appears in the game's menu. A name in `@item-add`, `@item-remove` or `item("…")` that isn't in `items` is an error in Check.

## Give an item

1. On the "Script" screen, write `@item-add` where the player gets the item (here, `@item-add observatory_key`). As you type `@`, suggestions appear.
2. To give more than one, add `count=`, or click the tag on the right of the line to set `item` and `count` in the panel on the right.

In the game, when the story reaches that line, "Got Observatory key" appears at the top of the screen. To not show this notification, set `notify=false` (or uncheck `notify` in the panel on the right). It doesn't show while skipping.

## Remove an item

Use `@item-remove` with the item's name (such as `@item-remove observatory_key`). Add `count=` to remove that many; leave `count` out to remove all of them.

## Branch on whether the player has it

`item("observatory_key")` returns how many the player has now (0 if none).

- To change the text, write `@if item("observatory_key") > 0` ... `@end`.
- To show a choice only sometimes, add `if=(item("observatory_key") > 0)` to the end of the choice line. To show it locked instead, use `locked=(item("observatory_key") == 0)` ([Show or lock choices with conditions](/en/howto/choice-condition/)).

## Show the items screen

The items screen lists the items the player has, in the order written in `items`, and shows the picture and description of the one clicked. Items the player has two or more of show the count (×2 and so on).

- Players can open it from "Items" in the game's menu.
- To put it in the quick menu, check "Items" under "Quick menu" in the game settings ([Set up the quick menu and system buttons](/en/howto/quick-menu/)).
- To open it from the script, run `@open-screen items`. The story doesn't go on until it's closed.

## Let the player choose an item to use

To let the player choose what to use, for example at a door, use `@item-select`. The items screen opens with the heading "Use what?", and the name of the item the player picks with "Use" goes into a variable. If the player closes the screen without choosing, an empty string goes in.

1. Write `@item-select` with the variable that receives the name (`@item-select temp.used` here). To change the heading, add `title=` (or click the line's tag to set `variable` and `title` in the panel on the right).
2. Below it, branch the text on the variable's value with `@if` ... `@end`.

## In code

```
@item-add observatory_key
Sou "I'll leave this key with you. Will you come back next year to polish the lens?"
@choice
- Open the observatory door -> #door if=(item("observatory_key") > 0)
- Go down the slope -> #home
@end

# door
The door has an old lock on it.
@item-select temp.used title="Use what on the door?"
@if temp.used == "observatory_key"
The key turns, and the door opens with a soft click.
@item-remove observatory_key
@elif temp.used == ""
Maybe not right now.
@else
That won't open the door.
@end
```

For details, see [@item-add](/en/reference/item-add/), [@item-select](/en/reference/item-select/) and [Items and investigation](/en/docs/player/#adventure-chat) in the documentation.
