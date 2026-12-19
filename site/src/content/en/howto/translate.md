---
title: Translate into other languages
category: system
order: 6
summary: Add languages players can play in on the Project screen, and translate speaker names, text and choices
---

You can add translations into other languages while leaving the original scenario as it is. You enter translations under "Translation" on the Project screen, and players choose the language to play in from the in-game Settings screen.

## Add a language

1. Click the project button at the top left of the screen, and click "Translation" at the top right.
2. Check that "Source language" is the language you wrote the scenario in.
3. Under "Languages to translate into," choose a language with "＋ Add a language" (Japanese here).

![Translation on the Project screen. Adding a language.](/shots/en/h-translate-open.webp)

## Enter translations

Once you add a language, translation fields for that language appear.

1. In "Speaker names," enter the translations of the characters' names.
2. In the list below, enter the translation in the field under the original text. It's saved as soon as you enter it.

![Translations of the speaker names and the text. The number of lines translated appears next to Japanese.](/shots/en/h-translate-lines.webp)

At first, the list shows only lines that aren't translated yet ("Not translated"). To review the translated lines too, click "All." Text lines and choice text are listed, and choice lines show "Choice" on the right. Next to the language, the number of lines translated and the total appear.

Besides text lines and choice text, the list also includes text written in commands (sound captions, confirmation screen text, text input headings and so on) and text in the project settings (chapter titles, the titles and descriptions of CGs and achievements in Extras, item names and so on).

When you add lines to the scenario, the next time you open this screen, the added lines appear as lines waiting for a translation. For lines whose original text was changed only slightly, "Earlier translation" appears; click "Use" to put the earlier translation in the field.

Lines whose original text also appears in other scenes, such as "Yes" or "...", share a single translation. To translate one differently in a particular scene, enter that scene's translation in the field that appears below the line, such as "Translation for scene shop." If it's left empty, the translation above is used.

To have someone else translate, use "Export as CSV" or "Export as XLIFF" under "Import and export" to export the translation file to the project's `exports/translation` folder. Load the file with the translations filled in with "Import translations."

## Switch languages in the game

Players choose the language to play in under "Language" on the "Text" tab of the Settings screen. When a language is chosen, the text of the system screens, such as Settings, also changes to that language. Japanese and English text for the system screens is built in.

![Japanese chosen in the Settings screen. The Settings screen itself is now in Japanese.](/shots/en/h-translate-config.webp)

![Playing in Japanese. The speaker names and text change to the translation.](/shots/en/h-translate-game.webp)

## Change the font and text size per language

To change the font and text size per language, such as using a Japanese font for Japanese text, click "Add language" under "Text per language" in "Game settings," choose the language, and enter the fonts and text sizes for the text, name box, choices and so on. Only the items you fill in are replaced while the game is played in that language.

## Change the title logo per language

The text of the project's title on the title screen isn't translated. To change it per language, prepare a title logo for each language (for how to set a title logo, see [Customize the title screen](/en/howto/title-custom/)).

1. Add the original logo (`title_logo.png` here) to "Images" on the "Assets" screen.
2. Click "New folder" to make a folder named `@ja`, and add the Japanese logo to it under the same name.

![A folder named @ja inside Images in the assets, with the Japanese logo in it under the same name.](/shots/en/h-translate-logo.webp)

3. In "Title image" in "Game settings," choose the original logo (`title_logo.png`).

When the game is played in Japanese, the image with the same name in the `@ja` folder is used instead. The folder name is `@` followed by the language code.

![The title screen when playing in Japanese, showing the Japanese logo.](/shots/en/h-translate-title.webp)

## Check for text overflow and overlapping ruby

Translated lines often run longer than the source language and can overflow the message window, the name box, or a choice button. Run `lim overflow` on the command line to render each language in headless Chromium and check every page automatically.

```bash
lim overflow --lang en
lim overflow --text-scale 130
```

Leaving out `--lang` checks the source language and every language configured in the project in turn. Add `--text-scale` to verify that lines still fit when a player enlarges the text size in Settings. Collisions between adjacent ruby annotations or the line above are reported at the same time.
