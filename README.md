# TabletDock

**Turn an old tablet into a smart desk display for your PC.** Clock, Spotify with live lyrics, PC stats, app launcher, weather, to-dos and your Claude Code sessions, on the tablet that's been sitting in a drawer.

![TabletDock on a tablet: clock, to-do list, PC stats, Spotify with lyrics, and an app dock](docs/desk.png)

No account, no cloud, no app to install on the tablet. If it has a modern browser, it works.

## Start

You need a Windows PC and [Node.js](https://nodejs.org) 22.13 or newer.

```sh
git clone https://github.com/aviamin/tabletdock.git
cd tabletdock
npm install
npm start
```

A QR code opens. Scan it with the tablet, on the same Wi-Fi, and you're done.

Just looking? `npm run demo` runs it with made-up data and touches nothing on your PC.

## What it shows

| | |
|---|---|
| **Music** | What Spotify is playing, with cover, controls and synced lyrics. Works with the normal Spotify desktop app, free or Premium. |
| **PC stats** | CPU, memory, disk, network, battery and temperature. |
| **Apps** | Tap to open any app from your Start menu on the PC. |
| **Claude Code** | What each session is doing, which one needs your approval, and how much of your limit is used. |
| **Everyday** | Clock, weather and a to-do list shared by all your screens. |

Hold a finger on any panel to move or resize it. Tap the clock for settings.

## Four themes, seven layouts

![The four themes: Studio, Instrument, Editorial and Ember](docs/themes.png)

Each tablet keeps its own theme and layout, so the one by your bed can be dim and amber while the one on your desk shows everything.

![The full-screen music view with lyrics](docs/music.png)

## Optional extras

**Claude Code sessions and usage**

```sh
npm run claude
```

This adds a few hooks to `~/.claude/settings.json`, after backing it up. To undo it: `npm run claude -- --remove`. Then turn on the Claude panels in Settings.

**Spotify queue and playlists**

Install [Spicetify](https://spicetify.app), then run `npm run spotify`. Everything else about music works without it.

**CPU temperature**

Windows doesn't share it with normal apps. Run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) and turn on Options, Remote Web Server, Run. It shows up within 30 seconds.

## Is it safe?

TabletDock can open apps on your PC, so it is careful about who gets in.

- A tablet must be paired with a one-time code that only your PC can show. It runs out after 10 minutes.
- Tablets can only open apps from your Start menu, or ones you add to `~/.tabletdock/data/desk-apps.json`. They can never send a command to run.
- Other websites can't reach it, even from a paired tablet's browser.
- You can remove a tablet at any time from the PC.

It uses plain `http` on your home network, so use it on Wi-Fi you trust and don't open its port to the internet.

What leaves your PC: the song's artist, title, album and length go to [LRCLIB](https://lrclib.net) for lyrics, and your city goes to [Open-Meteo](https://open-meteo.com) if you set one. That's all.

## If something's wrong

| Problem | Try this |
|---|---|
| The tablet can't load the page | Check both are on the same Wi-Fi. Then allow Node.js on private networks in Windows Firewall. Guest Wi-Fi often blocks this. |
| The tablet goes to sleep | Set its screen timeout to never, or the longest it has. Browsers only let a page keep the screen on over `https`. |
| Spotify doesn't show | Use the desktop app, not the web player. |
| Port already in use | `npm start -- --port 9000` |
| Something else | Look in `~/.tabletdock/data/helper.log`. |

## Limits

- Opening apps, Spotify, battery and network stats need Windows. On macOS and Linux only the basics work, and they're untested.
- Very old tablets may not work: it needs roughly Chrome 111 or Safari 16.4.

## Development

`npm test` runs the tests, `npm run check` checks types, and `npm run build` rebuilds. Everything it saves is in `~/.tabletdock`.

TabletDock grew out of the desk mode in [ARIA](https://github.com/aviamin/aria-assistant).

MIT licensed. Not affiliated with Spotify or Anthropic.
