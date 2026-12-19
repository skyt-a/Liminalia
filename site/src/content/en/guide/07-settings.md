---
title: Game settings
order: 9
summary: Themes, message window, title screen, system screens, screen parts and CSS, and command defaults
---

"Game settings" lets you change the look and controls of the game item by item. On the right is a preview made with the actual game screen, and changes appear there right away.

![Game settings. Items on the left, the preview on the right.](/shots/en/s-settings.webp)

## Themes

"Change theme" at the top chooses a theme, which changes the look of the text and system screens all at once. Switch between "Preset themes" and "Original themes" to choose one; the project settings don't change until you click "Apply." Click "Save the current look as a theme" to save the project's current look as an original theme.

## Groups of settings

The items on the left are organized into five groups by purpose. Everyday fields come first, and finer adjustments open under "Advanced settings" in each section.

- **Appearance and text**: Text and fonts, Message window, Name box, Click-wait icon, Full-screen text (NVL), Chat style
- **Sprites and presentation**: Sprite display and speaker focus, Face window, Sprite tone presets
- **Menus and system screens**: Title screen, System screen colors and frames, Choices, Quick menu, Saves and log, Ending screen, Chapter title screen, Startup logos and notice
- **Settings and controls**: Defaults in Settings, Settings adjustments, Mouse, touch and skip, Backlog rollback, Skip to next choice, Controls screen, Key bindings, Mouse cursor, Tap effect
- **Audio, languages and advanced**: System sounds, System voice, BGM and sound captions, Fonts per language, Content warning and filter, Command defaults

Every item can be changed with fields for numbers, colors or assets. Image slice widths use four numbers for the top, right, bottom and left, and the title buttons are laid out with fields for position, direction, spacing and width. For items with several rows, such as a title that changes after the player finishes the game, add rows with "Add." For key bindings, click "＋" and then press the key you want to assign.

Switch the preview on the right between Text, Choices, Title, Menu, Save, Settings, Log, Ending, Chapter title and NVL to check each one. When you edit an item on the left, the preview switches to the one that item affects. Click "Edit layout" above the preview to drag the message window, name box or choices directly on the stage. Leave an item empty to use the default.

When the project's CSS or a plugin decides the look, items whose values have no visible effect are marked "No effect." For screens a plugin replaces, the group heading shows "(plugin name)'s screen."

## Command defaults

"Command defaults" under "Audio, languages and advanced" sets, per project, the values used for parameters left out of the script. For example, if you set the fade time of `@scene-change` for the whole project, you don't have to write `time=` on every line.

![Command defaults. Choose a command and parameter and add them.](/shots/en/s-command-defaults.webp)

1. Choose a command and a parameter and click "Add."
2. Enter a value, and it is saved right away. The faint text in the field is the engine's built-in default.

Saved defaults take effect right away in completion, the parameter panel and the syntax check. "Reset everything to default" at the very bottom resets both the game settings and the command defaults.

## Screen parts and CSS

Click "Edit screen parts and CSS" at the bottom of Game settings (or open "More screens" → "Screen parts and CSS" in the top bar) to customize individual built-in screens in detail.

- **Parts**: Click any part in the preview to adjust its text color, background color, padding or corner radius.
- **CSS**: Edit the project's CSS file directly and add rules for the selected part.
- **Template**: Click "Make this screen my own" to copy the built-in HTML template into your project and customize its markup or JS ([Changing the look of the built-in screens](/en/docs/screens/)).

To build a brand-new screen from scratch, you can replace it with a plugin ([Writing plugins](/en/docs/plugins/)).
