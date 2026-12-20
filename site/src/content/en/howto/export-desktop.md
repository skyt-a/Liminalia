---
title: Export for Windows and Mac
category: release
order: 1
summary: Export apps that run on Windows and Mac from the desktop version of Studio
---

You can export the finished game as an app that runs on Windows and Mac. Exporting is done in the desktop version of Studio (Studio opened in a browser can't export).

## Export

1. Click "Export" at the top of the screen (⌘⇧E). The export screen opens in a separate window.
2. Under "Platforms," check "Mac" and "Windows."
3. Click "Export."

![The export screen. Choose Mac and Windows and click "Export."](/shots/en/h-export-desktop-targets.webp)

While it exports, the current stage appears at the bottom of the screen. Open "Log" to see the progress in detail. When it's done, "Exported" appears and the exported items are listed. Click one to open it in Finder or File Explorer. To stop partway, click "Stop."

The first time you export for an OS, it downloads the files the app is built from, so it takes a while.

## What you get

The exported items go into the folder shown as "Output folder" on the screen (the project's `dist` folder). Each export creates a new folder named with the date and time.

| Platform | What you get |
|---|---|
| Mac | An app in `dist/mac/`. It runs on both Apple silicon and Intel Macs |
| Windows | A folder and a zip in `dist/windows/` (for 64-bit Windows) |

You can export the Windows version on a Mac too. The Mac version can be exported only on a Mac. To distribute them, hand out the zip for the Windows version, and a zip or dmg for the Mac version.

When you choose "Mac," "Also make a zip" and "Also make a dmg" appear on the "Mac" row of the export screen. Check them to also make a zip or dmg next to the app (a dmg is installed by opening it and dragging the app to "Applications"). Your choice is kept in the project settings, and the same ones are made from then on.

The app and folder are named after the game's title. If the title has characters the OS can't use, an "Executable name" field appears on the export screen. Enter a name that can be used, then export.

## Export settings

"Project settings" on the export screen shows the current version, icon, signing (when the Mac or Windows version is chosen), encryption, save location and save protection. Click one to open that field in Studio's project settings.

You can also open the project settings by clicking the project button at the top left of the screen (the cover image and the project name) and choosing "Export" at the top right.

![The "Export" section of the project settings, with the executable name and encryption fields.](/shots/en/h-export-desktop-project.webp)

- **Encrypt assets and scenario (desktop)**: when checked, the assets and scenario go into the app in a form that can't be taken out as is.
- **Executable name**: sets the name of the app or folder separately from the title.
- **Icon (PNG)**, **Windows icon (ICO)**: the app's icon. If you don't set a Windows icon, it's made from the PNG.

## Signing and notarization

Without any settings, the Mac version is exported with only a simple signature for running it on your own Mac, and the Windows version without a signature. That's fine if you're only trying it yourself or giving it to people you know. On other people's computers, though, the OS may block it the first time it's opened.

To distribute it widely, such as when you sell it, sign it with a developer certificate. Set this up under "Signing and notarization" in the "Export" section of the project settings.

![The signing and notarization fields.](/shots/en/h-export-desktop-signing.webp)

- **Mac**
  - Enter the name of your Apple Developer ID certificate in "Mac signing certificate," and it signs the app and goes through Apple's notarization (a procedure in which Apple checks the app).
  - For notarization, enter the name of the keychain profile you made with `xcrun notarytool store-credentials` in "Notarization keychain profile."
  - Signing and notarization can only be done on a Mac, and notarization takes a few minutes.
- **Windows**
  - Put your code signing certificate (PFX) file in "Windows signing certificate," and pass the password in an environment variable (write only the variable's name in the field).
  - To sign the Windows version on a Mac, you need osslsigncode (`brew install osslsigncode`).
  - If the certificate is on a token or in the cloud and can't be given as a PFX, write your signing tool's command in "External Windows signing command."

Don't write passwords or private keys in the project settings.

To include an installer (Setup.exe) with the Windows version, check "Create an installer" under "Installer (Windows)" on the same screen (you need NSIS's makensis).

The detailed settings and the list of environment variables are in [the distribution documentation](/en/docs/distribution/).
