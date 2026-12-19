---
title: Show a character
order: 4
summary: Add a character, show a sprite and write dialogue
---

Now bring in Shiori, who looks after the library, and let her talk.

## Add a character

1. Click "Characters" at the top of the screen, then click "Add a character."
2. Type "Shiori" in both "Display name" and "Character ID," and press Enter. The display name is the name shown in the game as the speaker, and the character ID is the name you use to refer to Shiori in the script. (If you leave the character ID empty, it is made from the display name in lowercase, `shiori`.)

![The Characters screen. Click "Add a character."](/shots/en/t4-cast-empty.webp)

## Add expressions (variants)

Click "Add a variant" and select all 5 images in the `chara/shiori` folder of the assets. The file names (normal, smile, surprised, think, trouble) become the names of the variants.

![The character has been added. Click "Add a variant."](/shots/en/t4-cast-added.webp)

![Five variants added.](/shots/en/t4-variants.webp)

## Write the sprite and dialogue

Go back to "Script" and add the sprite and dialogue below the second narration line. Type `@chara ` to see suggestions for your characters and their variants.

```
@chara Shiori normal
Shiori "Hello. Is this your first time in the library?"
@chara Shiori smile
Shiori "I'm Shiori. I help keep the books in order here."
Shiori "Would you like to borrow a book before you go?"
```

- `@chara` shows a sprite or changes its expression. Add `at=left` to have the character stand on the left. Click the tag at the start of the line to pick the character, expression faces and standing position in the right panel.
- A line made of the speaker's name followed by text in quotation marks is dialogue. (In Japanese, dialogue is written with the corner brackets 「」 instead.) To change her expression partway through, put `@chara Shiori smile` before that line.

![The game.](/shots/en/g4-smile.webp)
