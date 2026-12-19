---
title: Set up the quick menu and system buttons
category: system
order: 2
summary: Set the quick menu's position, its buttons and the key bindings, and hide the quick menu in some scenes
---

The buttons such as Save and Auto lined up below the message window during the game are called the quick menu. The quick menu's position and buttons, and the keyboard key bindings, are set for the whole project on the Game settings screen.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Set the position and buttons

1. Click "Game settings" at the top of the screen, and scroll the panel on the left down to "Quick menu."
2. In "Position," choose where to place the buttons.
3. In "Buttons," check the buttons to include and uncheck the ones to leave out. Change the order with ↑ and ↓.

![The quick menu's position and buttons, set to the bottom left, with Back added and Q.Load removed.](/shots/en/h-quick-menu-settings.webp)

Here the position is set to "Bottom left," "Back" is checked and moved before "Auto," and "Q.Load" is unchecked. Unchecked buttons are grouped at the bottom of the list. "Forward," "Previous choice," "Next choice," "Next unread," "Replay voice," "Items," "Controls" and "Screenshot" aren't included at first, so check them when you want them.

![The game screen, with the quick menu at the bottom left.](/shots/en/h-quick-menu-game.webp)

## Key bindings

In "Key bindings," set the keyboard keys for each action.

1. Click "＋" to the right of an action, then press the key to assign.
2. To remove a key, click the × to its right.

![Key bindings, with the P key assigned to Screenshot.](/shots/en/h-quick-menu-keys.webp)

Here the P key is assigned to "Screenshot," which has no key at first. Pressing P during the game takes a screenshot. Actions whose bindings you've changed show "Default"; click it to go back to the original bindings.

By default, Tab skips, A turns on auto, H hides the window, B opens the backlog, C opens the Settings screen, S and L quick save and quick load, V replays the voice, and M mutes. If you assign the same key to another action, that action takes priority.

Players can change the bindings to their own on the "Controls" tab of the in-game Settings screen.

## Hide the quick menu in some scenes

In scenes where you don't want the quick menu, such as an ending illustration or the staff roll, hide it in the scenario.

1. On the "Script" screen, write `@menu-button hide` at the line where hiding starts (as you type `@`, suggestions appear, and you can also click the tag on the right of the line to set `mode` in the panel on the right).

From then on, the quick menu doesn't appear. To show it again, run `@menu-button show`.

![The scene on the way home, with the quick menu hidden.](/shots/en/h-quick-menu-hidden.webp)

## In code

```
@scene-change hill_dusk.webp
@menu-button hide
On the way home, I walked down the hill, holding the {= game.book} to my chest.
```

For details, see [@menu-button](/en/reference/menu-button/).
