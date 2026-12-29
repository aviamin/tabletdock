# Setup help

[Back to the front page](../README.md)

- [Connect a tablet](#connect-a-tablet)
- [Start with Windows](#start-with-windows)
- [Update](#update)
- [Optional extras](#optional-extras)
- [Fix a problem](#fix-a-problem)
- [Uninstall](#uninstall)

Some steps below say "in the TabletDock folder". If you used the PowerShell line, that folder is `%LOCALAPPDATA%\TabletDock`. Paste that into the File Explorer address bar, then right-click an empty spot and choose **Open in Terminal**.

## Connect a tablet

1. Start TabletDock on the PC. A page with a QR code opens.
2. Put the tablet on the same Wi-Fi and scan the code. No camera? The page also shows an address to open and a code to type.
3. In the tablet's browser menu, choose **Add to Home screen**, so it opens like an app.
4. In the tablet's display settings, set the screen to stay on, or to its longest timeout. Leave it plugged in.

A code works once and runs out after 10 minutes. The page shows a new one by itself. You can connect several tablets and phones, each with its own look.

To see the code again later, start TabletDock again, or open `http://localhost:8916/#connect` on the PC.

## Start with Windows

Open Settings on the PC (click the clock) and turn it on there, or run this in the TabletDock folder:

```powershell
.\tabletdock startup            # turn on
.\tabletdock startup --remove   # turn off
```

## Update

Close the TabletDock window first. Your settings, photos and paired tablets are kept.

- **PowerShell line:** run the same line again.
- **ZIP:** download it again and use the new folder.
- **Git:** `git pull`, then double-click **Start TabletDock**. It rebuilds itself when something changed.

## Optional extras

### CPU temperature

Windows doesn't share it with normal apps. Run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) and turn on **Options, Remote Web Server, Run**. The temperature shows up within 30 seconds.

### Spotify queue and playlists

Play, skip and lyrics work without this. For the queue and playlists, install [Spicetify](https://spicetify.app), then run `npm run spotify` in the TabletDock folder.

### Claude Code sessions and usage

Run `npm run claude` in the TabletDock folder. It backs up `~/.claude/settings.json`, then adds a few hooks to it. Turn on the Claude panels in Settings afterwards. To undo it: `npm run claude -- --remove`

The tablet shows that a session is waiting for you. You still answer it on the PC.

## Fix a problem

| Problem | Try this |
|---|---|
| The tablet can't load the page | Check that both are on the same Wi-Fi, and not on a guest network. In Windows, open **Settings, Network & internet**, your Wi-Fi's properties, and choose **Private network**. Then allow Node.js in **Windows Security, Firewall, Allow an app through firewall**. |
| It says the code didn't work | Codes work once and run out after 10 minutes. Use the one on the PC right now. |
| The tablet goes to sleep | Set its screen timeout to never, or the longest it has. Browsers only let a page keep the screen on over `https`. |
| Spotify doesn't show | Use the desktop app, not the web player. |
| A song has no lyrics | Lyrics come from the free LRCLIB, which doesn't have every song. |
| No CPU temperature | It needs [one more program](#cpu-temperature). |
| Port already in use | In the TabletDock folder: `npm start -- --port 9000` |
| Windows blocks the downloaded file | Choose **More info**, then **Run anyway**. The file isn't signed. |
| Something else | Look in `%USERPROFILE%\.tabletdock\data\helper.log`, then [open an issue](https://github.com/aviamin/tabletdock/issues). |

## Uninstall

1. If you turned them on, run these in the TabletDock folder: `.\tabletdock startup --remove` and `npm run claude -- --remove`
2. Close the TabletDock window.
3. Delete the TabletDock folder and its shortcuts on the desktop and in the Start menu.
4. To remove your settings, photos and paired tablets too, delete `%USERPROFILE%\.tabletdock`.

Node.js stays, in case something else uses it. You can remove it in **Settings, Apps**.
