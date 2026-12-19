---
title: Publish
order: 10
summary: Put the exported game on the web or distribute it as a zip, so others can play it
---

Publish the game you exported in chapter 9 so that others can play it. Put the browser version on the web, and distribute the Mac and Windows versions as zips.

## Put the browser version on the web

For the browser version, the exported folder (`dist/browser/library_shiori`) is the whole game. Open the `index.html` inside, and it starts from the title screen. Put the folder on the web as it is, without splitting up its contents.

| Where to publish | What to do |
|---|---|
| itch.io | Select "Also make a zip" on the Browser row and export. Create a game page and upload `dist/browser/library_shiori.zip`. Select "This file will be played in the browser" and set the size to 1280 × 720. |
| GitHub Pages | Put the contents of the exported folder at the root of your publishing branch. Play the game at `https://(user name).github.io/(repository name)/`. |
| Your own site | Upload the whole folder to your server. Play the game at a URL such as `https://(site)/library_shiori/`. |

Check before and after publishing:

1. On the export screen, select "Open in browser." Double-clicking your local `index.html` doesn't work.
2. Select "Run a playthrough" to check that the game reaches the end.
3. Once uploaded, open the published URL and make sure the game plays.

How to upload to itch.io, and how to put the game on GitHub Pages automatically, are also covered under "itch.io" and "GitHub Pages" in [the distribution documentation](/en/docs/distribution/).

## Distribute the Mac and Windows versions

On the export screen, check "Mac" and "Windows" and export.

- The Windows version is made as a folder and a zip.
- For the Mac version, check "Also make a zip" on the "Mac" row, and a zip is made next to the app as well. "Also make a dmg" makes a dmg. The Mac version can only be exported on a Mac.

The exported files go into folders named with the date and time inside `dist/mac/` and `dist/windows/`. What you distribute is this zip (or the dmg for the Mac version). Put it on itch.io, BOOTH, your own site and so on. On itch.io, you can put the Windows and Mac zips on the same game page as the browser version.

## Files to distribute with the game

### License notices

Every export includes `THIRD_PARTY_LICENSES.txt` with copyright and MIT license notices for the Liminalia runtime and the loading code added by Vite. In the browser version it's at the top of the folder and the zip, so keep it and put the whole folder up.

The Mac and Windows versions also include components such as Electron. Besides `THIRD_PARTY_LICENSES.txt`, the export folder gets `LICENSE` and `LICENSES.chromium.html`, the license notices for those components, so distribute all three with the game. For the Windows version they're inside the game folder, and for the Mac version they're next to the app.

The zip and dmg made by the export include these three files, so distributing them as they are is enough. If you make your own zip, don't forget to put these three in.

Whether you mention that the game was made with Liminalia is up to you ([License and terms](/en/license/#credit)).

### If you use the sample assets

The assets for this tutorial and the assets in "A sample story" in New Project are provided under CC0 1.0. You can put them in your own game and distribute it, or sell it.

The asset zip includes a file explaining this, 素材について.txt ("About the assets"), and the sample project includes the same explanation in English, SAMPLE-ASSETS.txt. These files aren't included in the exported game. Because the assets are CC0, you don't need to distribute these files with the game or credit where the assets came from.

### If you use the AI-generated art

The sample backgrounds and sprites were made with OpenAI's image generation. If you distribute a game that uses them, disclose the AI-generated assets according to [the store's rules](/en/faq/#ai-sell).

### Replace them with your own assets

It can't be completely ruled out that AI-generated art resembles other works. For games you publish, replacing the sample assets with ones you prepare yourself is recommended.

- For backgrounds and sounds, add your own assets and choose them again where the script uses them.
- For sprites, select a variant on the Characters screen and use "Replace the image."
- For the app icon, set your own picture (a 1024px PNG) under "Icon (PNG)" in the "Export" section of the project settings.

How the sample assets can be used is summarized in [License and terms](/en/license/#samples).

## Help players open an unsigned app

Mac and Windows versions exported without setting up signing don't have a developer signature. The first time a player opens one, the OS may stop it with a message such as "not opened" or "can't verify the developer." Write the following steps on the game's page or in the notes you distribute with the zip.

**Mac**

1. Unzip the zip (or open the dmg), and move the app into the Applications folder.
2. Open the app. When a warning appears, press Done.
3. Open Apple menu → System Settings → Privacy & Security and, near the bottom, press Open Anyway. Enter your password if asked, and press Open Anyway again.

On macOS 14 (Sonoma) or earlier, you can also control-click the app in Finder and choose Open. From the second time on, it opens normally.

**Windows**

1. Right-click the zip and choose Extract All. The game won't start from inside the zip.
2. Open the `.exe` in the extracted folder.
3. If "Windows protected your PC" appears, press More info, then Run anyway.

To distribute widely, such as when you sell the game, sign it with a developer certificate ("Signing and notarization" in [Export for Windows and Mac](/en/howto/export-desktop/)).

## Distribute updates

When you fix typos or add scenes after publishing, export again and distribute the game again. For the browser version, replace the folder on the web with the new one.

For how to make a patch with only the changes, and how to let players know about a new version from inside the game, see [Distribute updates](/en/howto/patch/). To release on Steam or smartphone app stores, see [Upload to Steam](/en/howto/steam/) and [Release on smartphone app stores](/en/howto/store-mobile/).

## Well done

"Shiori of the Library" is finished. You can play the finished game on the [first page of the tutorial](/en/tutorial/).

Next, see the [Studio guide](/en/guide/) for what each screen can do, or look for other effects in the [command reference](/en/reference/).
