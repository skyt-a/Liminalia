---
title: Change the look of the message window
category: text
order: 5
summary: Change the colors and shapes of the message window, the name box and the click-wait icon
---

You set the color, border and rounded corners of the message window, as well as the name box and the click-wait icon, for the whole project on the Game settings screen. Changes are saved right away and appear in the preview on the right.

To change the look of the text, message window, choices and system screens all at once, use "Change theme" at the very top of "Game settings," choose one of the ready-made themes (Washi, Night, Mansion and others) and click "Apply." After applying a theme, you can still adjust the fields described here one by one. Samples of the themes are in [Change the look of the whole game with a theme](/en/howto/themes/).

## Color and shape of the message window

1. Open "Game settings" at the top of the screen.
2. Enter a color in "Background color" under "Message window."
3. Enter "Border color" and "Corner radius" too, if needed.

![Background color, border color and corner radius of the message window.](/shots/en/h-message-window-box.webp)

Colors are written as `#` followed by letters and digits. Six characters (`#1b2a4a`) give an opaque color, and eight characters, with two more added at the end (`#1b2a4acc`), give a see-through color. The two added characters are the opacity: `ff` is opaque, `00` is transparent, and `cc` is about 80%. The color swatch on the left only lets you pick six-character colors, so for a see-through color, type it in the field on the right.

## Color of the name box

"Text color" and "Background color" under "Name box" change how the speaker's name looks. The position of the name box is set as a distance from the top left of the message window.

![Text color and background color of the name box.](/shots/en/h-message-window-name.webp)

If you have set a name color for a character, that color is used.

## Click-wait icon

"Click-wait icon" changes the mark that appears when the text has finished showing.

- "Icon text": the character used as the mark (the default is ▼)
- "Text color": the color of the mark
- "Icon motion": "Bounce," "Blink" or "Still"

![Icon text, text color and motion of the click-wait icon.](/shots/en/h-message-window-glyph.webp)

The icon character in the preview changes when you click "Text" above the preview to open it again.

## Default window opacity

Players can change the opacity of the message window's background on the "Display" tab of the game's Settings screen (the text doesn't fade). The value used the first time a player plays is set with "Window opacity (%)" under "Config defaults."

![Window opacity in the config defaults.](/shots/en/h-message-window-opacity.webp)

In the game, it looks like this.

![The game screen. A see-through navy message window, a gold name box and a ◆ icon.](/shots/en/h-message-window-game.webp)

To put a field back to the default, empty it. To reset everything, click "Reset everything to default" at the very bottom of the left panel.

## In code

Game settings go into `ui` in `liminalia.json` in the project folder.

```json
"ui": {
  "message": { "background": "#1b2a4acc", "borderColor": "#c9b27c", "radius": 12 },
  "name": { "color": "#1b2a4a", "background": "#c9b27c" },
  "glyph": { "text": "◆", "color": "#c9b27c", "motion": "none" },
  "defaults": { "windowOpacity": 85 }
}
```
