---
title: Import text you've already written
category: work
order: 2
summary: Bring in text written in a text editor or a spreadsheet, or scripts from Ink, Yarn Spinner, Ren'Py and Twine, as dialogue and narration lines
---

If you write your text in another text editor or a spreadsheet, you don't need to retype it line by line. Paste it into "Import text" in the menu on the script heading (the file name), and it comes in as dialogue and narration lines.

The examples on this page use the English sample story, "Waiting for Stars" (choose "A sample story" and English in New Project, or run `lim new --lang en`; the characters are Akari and Sou).

## Paste text to bring it in

1. In the script, select the line just before where you want the text to go.
2. Click the heading above the script (the file name), and choose "Import text" in the menu that opens.

![The line where the text goes is selected, and "Import text" is chosen from the heading menu.](/shots/en/h-import-text-open.webp)

3. Paste the text into the field on the left. The converted result appears on the right.
4. Click "Insert after the cursor line."

![Import text or a table. The converted result and the names that aren't speakers yet appear on the right.](/shots/en/h-import-text-dialog.webp)

The dialogue and narration lines go in after the line you selected. You can undo with ⌘Z even after they're inserted.

![The five imported lines, inserted after the line that was selected.](/shots/en/h-import-text-done.webp)

## Lines that become dialogue

Lines in the following forms become dialogue, and all other lines become narration.

| Pasted line | Line that goes in |
|---|---|
| `Akari "Welcome back. You're late."` | Dialogue, as it is |
| `【Sou】You stopped by the library, didn't you?` | `Sou "You stopped by the library, didn't you?"` |
| `Sou: You stopped by the library, didn't you?` | `Sou "You stopped by the library, didn't you?"` |

Dialogue that isn't in quotation marks is enclosed in `"…"` (in a project whose source language is Japanese, in 「」, the corner brackets that mark Japanese dialogue). If "Indent narration with a full-width space" is checked, a full-width space (the indent used in Japanese text) is added at the start of each narration line. It's checked by default only in Japanese projects.

## When there are new names

If a name in the dialogue isn't registered as a speaker yet, it's listed under "Names that aren't speakers yet" in the panel on the right. Bring the lines in with its box checked, and the name is added as a speaker and the lines become dialogue. Clear the checkbox, and those lines come in as narration.

A character only added as a speaker has no face or sprite. To show a sprite, add one on the Characters screen.

## Bring in a table

You can also copy a table from a spreadsheet and paste it (CSV and TSV files can be read too). If the header row has a column such as "name" or "speaker" and a column such as "text," those two columns are used. Rows with an empty name become narration.

The format is detected automatically. If it isn't detected correctly, choose "Text" or "Table" in "Format" at the top.

## Make it a new file

To bring the text into a new script file instead, enter a file name (letters, digits, `_` and `-`) in the field at the bottom of the right panel and click "Make a new file."

## Bring in scripts from other engines

Choose "Ink," "Yarn Spinner," "Ren'Py" or "Twine (Twee 3)" in "Format" at the top to convert that engine's script into lines with labels, choices, conditions and variables. You can also load `.ink`, `.yarn`, `.rpy` and `.twee` files by choosing them with "Choose a file…" at the top right or by dropping them on the field (the format is detected automatically).

![Ren'Py chosen in Format and a Ren'Py script pasted in. The result, converted into labels and choices, appears on the right.](/shots/en/h-import-text-renpy.webp)

The names of sprites shown with Ren'Py's `show` appear in the panel on the right, so add them on the "Characters" screen. Anything that can't be converted is kept as comment lines and listed in the panel on the right.

To bring in many files at once, such as a whole folder, use the commands.

```bash
lim import-ink story.ink
lim import-yarn dialogue/
lim import-renpy game/
lim import-twine story.twee
```

`lim import-renpy` also adds the names of sprites shown with `show` as characters. For Twine, it reads stories exported in the Twee 3 format (it doesn't read a published .html file).
