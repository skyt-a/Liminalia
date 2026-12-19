---
title: Check the tools needed for export
category: release
order: 7
summary: Use lim doctor to see at once whether you have the tools for exporting the Mac, Windows and smartphone versions, uploading to Steam and more
---

Different export formats need different tools: a tool to build the Windows installer, the Android SDK, Xcode, steamcmd for uploading to Steam and so on. Run `lim doctor` to check at once whether this computer has them. For anything missing, it shows how to install it.

## Check

In the project folder, run the following command.

```bash
lim doctor
```

![The output of lim doctor (in Japanese). Tools are listed under common, desktop, Mac, Windows, Android, iOS and Steam.](/shots/en/h-doctor-all.webp)

| Mark | Meaning |
|---|---|
| ○ | Installed |
| × | Missing, and needed to export this project |
| △ | Missing, but not used with this project's current settings (needed when you use it) |

Under each missing tool, how to install it appears after `→`. The last line shows whether you have everything needed to export this project. The output is in Japanese.

## Narrow down the export formats

Pass export formats with `--target` to check only what those formats need. Separate several with commas.

```bash
lim doctor --target android,ios
```

![The output of lim doctor --target android,ios (in Japanese). Only the Android and iOS tools are listed.](/shots/en/h-doctor-target.webp)

The formats you can pass are `mac`, `windows`, `linux`, `android`, `ios`, `steam` and `update`.

## If you keep tools in your own locations

If you keep tools somewhere other than the usual place, run it with the same environment variables you use for exporting (`LIMINALIA_STEAMCMD`, `LIMINALIA_BUNDLETOOL` and so on), and it checks in that place.
