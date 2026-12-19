---
title: Upload to Steam
category: release
order: 5
summary: Prepare a Steam build and optionally add in-game achievements and DLC
---

You can distribute a game on Steam without connecting to Steam in the game. Run `lim publish steam` to generate upload settings (VDF files) and upload with SteamCMD.

## Set the App ID and achievements

1. Click the project button at the top left of the screen, and choose "Export" at the top right.
2. Scroll down to "Steam," and enter your Steamworks app ID in "App ID."
3. For distribution and Auto-Cloud only, leave “Use Steam achievements and DLC in the game” off. Select “Non-Steam build” only when exporting for another store.

## Enable achievements and DLC

Steam partners can turn on “Use Steam achievements and DLC in the game” and select “Install on this computer” in the Steam integration row in Export. The equivalent command is `lim plugin install steam`. It downloads steamworks.js from npm to this computer. Check [Valve’s integration documentation](https://partner.steamgames.com/doc/sdk/api) and your Steamworks agreement before distributing the libraries.

Use “Achievement names” to map game achievement IDs to Steamworks API names and “Stats for counted achievements” to track progress.

![Steam achievement settings](/shots/en/h-steam-settings.webp)

The example below is for distribution only. Set `integration` to `true` for in-game integration. Existing projects that omit this option still use in-game integration. Install it before the first export on each computer.

## Write the depots

In Steamworks, create a depot for each OS under "Depots" in "SteamPipe," and write their IDs in `build.steam.depots` in `liminalia.json`. Only the OSes you write here are uploaded.

```json
"build": {
  "steam": { "appId": 1234560, "integration": false, "depots": { "windows": 1234561, "mac": 1234562, "linux": 1234563 } }
}
```

## Set up cloud saves (Auto-Cloud)

In "Steam Cloud" in Steamworks, configure Auto-Cloud with the pattern `*.json` and the following root and subdirectory for each OS (when using the default save location).

| OS | Root | Subdirectory |
|---|---|---|
| Windows | `WinAppDataRoaming` | `<title>/saves` |
| Mac | `Mac Application Support` | `<title>/saves` |
| Linux | `LinuxHome` | `.config/<title>/saves` |

Desktop builds keep the previous valid file as `.bak` on every write and restore from it automatically at startup if an interrupted write leaves a file corrupted. Read history and unlocked extras (CGs, replays, music, archive entries, endings, and counted achievement progress) are also written to per-device `*.json` shards and merged monotonically on startup and save, so switching between a PC and a Steam Deck never overwrites unlocked progress with an older device's state.

## Export and upload

```bash
lim build mac,windows,linux
lim publish steam --dry-run
```

With `--dry-run`, it makes the VDF without uploading and shows the command it would run. Check the contents, then upload with your account name.

![The output of lim publish steam --dry-run (in Japanese), with the VDF it made and the folders to upload.](/shots/en/h-steam-dry-run.webp)

```bash
lim publish steam --login my_steam_builder
```

steamcmd asks for the password and the Steam Guard code. lim never receives the password. It's safer to create an account just for uploading builds and give it only the permission to edit builds.

| Option | What it does |
|---|---|
| `--branch beta` | After uploading, makes the build live on that branch (if you leave it out, the build isn't made live) |
| `--desc "1.2.0"` | The build description |
| `--build windows=<folder>` | Chooses the export to upload (the newest export if you leave it out) |
| `--preview` | Makes only the list of what would be uploaded, without uploading |

steamcmd is in `tools/ContentBuilder` in the Steamworks SDK. If it can't be found, check how to install it with `lim doctor --target steam`.
