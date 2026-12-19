---
title: Editing the script
order: 2
summary: Autocompletion, editing commands, working with lines, ruby, and importing text
---

On the "Script" screen, you edit the `.lim` text directly. As you type command names, parameters, labels, characters and asset names, suggestions appear. Mistakes get a wavy underline right away, with a suggested fix. The syntax is described in [Writing scenarios](/en/docs/script/).

![The script editor, with commands, vertical duration lines, the preview at the top right and thumbnails at the bottom.](/shots/en/s-edit-code.webp)

- The vertical lines to the right of the line numbers show from which line to which line a background, BGM or sprite lasts. Hover over one to check the background or sprite image.
- The preview at the top right shows the game at the selected line, and stays in sync with the thumbnails at the bottom.

## Editing commands

A colored tag appears at the start of each command line. Click the tag to open a form in the right panel where you can edit the command's parameters and pick assets, characters and expressions from lists. Hover over a background or sprite tag to see the image.

## Working with lines and navigation

| Task | How |
|---|---|
| Go to jump target or macro definition | ⌘-click, or F12 |
| List lines using a macro | F12 on an `@define` line, or ⇧F12 on the cursor line |
| Play from the cursor line | ⌘⌥P, or right-click a line number and choose "Play from here" |
| Ask AI | ⌘⌥A, or right-click a line number or selection and choose "Ask AI" |
| Add a comment | ⌘⌥M, or right-click a line number or selection and choose "Add comment" |
| Toggle a breakpoint | Click to the left of a line number, or right-click a line number and choose "Breakpoint" |
| Toggle a bookmark | ⌘⌥K, or right-click a line number and choose "Bookmark" |

Keys for moving and duplicating lines (⌥↑, ⌥↓, ⇧⌥↑, ⇧⌥↓), selecting lines (⌘L), deleting lines (⇧⌘K), adding cursors (⌘⌥↑, ⌘⌥↓) and commenting out lines (⌘/) are the same as in VS Code ([The Studio screen](/en/guide/screen/)).

## Add ruby

Ruby is the small reading aid printed above Japanese characters. Select characters in the text and press ⌘⌥R to add ruby in the form `{r base|reading}`. If the glossary has a reading for the word, the reading is filled in. If not, the cursor moves to where you type the reading.

Choose "Add ruby from glossary readings" in the menu on the script heading to add ruby, scene by scene in the open file, to the first occurrence of each word that has a reading in the glossary.

## Import text

"Import text" in the menu that opens when you click the script heading (the file name) makes dialogue and narration lines in one go from text or a spreadsheet table.

![The Import text or a table screen.](/shots/en/s-import.webp)

- Lines in the form `Name "…"`, `【Name】…` or `Name: …` become dialogue, and other lines become narration.
- For a table, columns with headings such as "name" and "text" are read.
- Choose Ink, Yarn Spinner, Ren'Py or Twine (Twee 3) in "Format" to convert to `.lim` with labels, choices, conditions and variables. Drop a `.ink`, `.yarn`, `.rpy` or `.twee` file to have the format detected automatically.
- Parts that can't be converted are kept as comments, and the number of them is shown.
- Click "Insert after the cursor line" or "Make a new file" to bring the lines in. You can undo with ⌘Z.
