---
title: Show images over the screen
category: stage
order: 7
summary: Show a photo or illustration over the background and remove it, and show a full-screen event CG
---

With `@image`, you can show images such as photos, maps or letters over the background and sprites. An image stays until you remove it with `@free-image`. A full-screen illustration (an event CG) is shown with `@bg`.

The examples on this page use the project you make in the [tutorial](/en/tutorial/), "Shiori of the Library."

## Show an image over the screen

Here, a photo (`photo.png`) put in "Images" on the "Assets" screen is shown over the library background.

1. On the "Script" screen, add `@image` after the line just before where the image should appear (here, "A photo slipped out from between the pages of a book."): `@image photo.png folder=images name=photo x=404 y=120 time=500ms`. As you type `@`, parameter names, and file names, suggestions appear.
2. You can also click the tag on the right of the `@image` line to edit its parameters in the panel on the right: set `folder` to `images` (so `file` lists the images in that folder), choose `photo.png` in `file`, enter `photo` in `name` so you can remove it later, and set the top-left position (`x` to `404`, `y` to `120` in px) and `time` (`500`, so it appears over 0.5 seconds).

With the next text, the photo appears over the library.

[![A photo fades in over the library.](/video/howto/image-show.webp)](/video/howto/image-show.mp4)

| Parameter | What it sets |
|---|---|
| folder | Asset folder for the file. Use `characters` for sprites (default), `backgrounds` for backgrounds or `images` for other images. |
| x, y | Position of the image's top left corner (px) |
| width, height | Width and height (px; the image's own size if left out) |
| layer | Layer to place it on (fg0, fg1, fg2; fg1 by default) |
| zindex | Stacking order within the same layer |
| flip | Flip horizontally |

## Remove the image

1. Add `@free-image` after the line just before where the image should be removed (here, "It was an old photo of the hill in the morning."): `@free-image fg1 name=photo time=500ms`.
2. Specify the layer the image is on (`fg1`, the default) and `name=photo` (and `time=500ms` to fade it out over 0.5 seconds), or click the line's tag to edit `layer`, `name` and `time` in the panel on the right.

[![The photo fades out, leaving the library in view.](/video/howto/image-free.webp)](/video/howto/image-free.mp4)

If you leave `name` out, every image on that layer is removed.

## Show a full-screen event CG

A full-screen illustration is handled the same way as a background.

1. Put the illustration in "Backgrounds" on the "Assets" screen beforehand. Here, `stills/morning_akari.png`, in a `stills` folder, is used.
2. Add `@bg stills/morning_akari.png time=1s` after the line just before where the illustration should appear (here, "I put the photo back in the book and closed my eyes."), or click the tag on the `@bg` line to choose the illustration in `image` and enter `1000` in `time` in the panel on the right.

![The illustration is shown.](/shots/en/h-image-cg-game.webp)

If sprites are on screen, hide them before the illustration (to fade out, hide the sprites and switch to the illustration, a single `@scene-change` line does it all; see [Scene change](/en/howto/scene-change/)). You can change how it transitions the same way as in [Change how backgrounds transition](/en/howto/bg-transition/).

To make the illustration viewable as a CG in the extras, register the image in the CG list. To make it viewable in the extras without showing it on screen, use `@cg-unlock`. For details, see [Extras](/en/howto/extra-gallery/).

## In code

```
A photo slipped out from between the pages of a book.
@image photo.png folder=images name=photo x=404 y=120 time=500ms
It was an old photo of the hill in the morning.
@free-image fg1 name=photo time=500ms
I put the photo back in the book and closed my eyes.
@bg stills/morning_akari.png time=1s
That morning, on top of the hill, Akari had been smiling.
```

For details, see [@image](/en/reference/image/), [@free-image](/en/reference/free-image/) and [@cg-unlock](/en/reference/cg-unlock/).
