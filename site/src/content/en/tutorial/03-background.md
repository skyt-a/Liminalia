---
title: Show a background
order: 3
summary: Add a background image to the assets and show it with @bg
---

Next, show the library background.

## Add backgrounds to the assets

1. Click "Assets" at the top of the screen.
2. Choose "Backgrounds" on the left and click "Add files."
3. From the `bg` folder of the assets you downloaded, choose `library.webp` and `hill_dusk.webp`.

![The Assets screen. Click "Add files."](/shots/en/t3-assets.webp)

![Two backgrounds added.](/shots/en/t3-assets-added.webp)

You can also drop image files anywhere in Studio to add them. A screen opens to confirm their kind, with a guess of whether each is a background or a sprite. Click "Add."

## Show the background

Go back to "Script" and add `@bg library.webp` on the line after `# start`. Type `@` to list commands, then type `@bg ` to list background assets and pick `library.webp`.

```
# start
@bg library.webp
After school, the library was quieter than usual.
By the returns shelf stood a girl I had never seen before, with an armful of books.
```

- A line that starts with `@` is a command. `@bg` shows a background, and adding a parameter such as `time=1s` makes the change take one second.
- A colored tag appears at the start of each command line. Click the tag to open a parameter form in the right panel, where you can change the image or set the transition time.
- Select the narration line below it, and the library appears in the preview at the top right. The vertical line to the right of the line numbers shows how far the background lasts; hover over it to see the image.

![The game.](/shots/en/g3-bg.webp)
