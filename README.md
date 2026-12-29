# TabletDock

**Turn an old tablet into a smart desk display for your PC.** Live graphs, Spotify with lyrics, volume sliders, shortcut buttons, your calendar, a focus timer, a photo frame and more, in 43 themes, on the tablet that's been sitting in a drawer.

![TabletDock on a tablet: clock, PC stats, live graphs, running apps, volume sliders and an app dock](docs/desk.png)

No account, no cloud, no app to install on the tablet. If it has a modern browser, it works.

## Start

On Windows: download this repo as a ZIP (the green Code button), unzip it, and double-click **Start TabletDock**. If Node.js is missing, it installs that first.

Or with [Node.js](https://nodejs.org) 22.13 or newer:

```sh
git clone https://github.com/aviamin/tabletdock.git
cd tabletdock
npm install
npm start
```

A QR code opens. Scan it with the tablet, on the same Wi-Fi, and you're done. To have it start with Windows, flip the switch in Settings on your PC.

Just looking? `npm run demo` runs it with made-up data and touches nothing on your PC.

## What it shows

| | |
|---|---|
| **Music** | What Spotify is playing, with cover, controls and synced lyrics. Works with the normal Spotify desktop app, free or Premium. |
| **Your PC** | Half an hour of live graphs for CPU, memory, GPU, network, disk, temperature and ping. What's using it most. A banner when it runs hot or low on something. |
| **Controls** | Volume for the PC and for each app, screen brightness, mic mute. Buttons you make yourself: open a site, press a shortcut, type a line, lock the PC. |
| **Apps** | Tap to open any app from your Start menu on the PC. |
| **Your day** | Next events from any calendar link, month view, hourly and 6-day forecast, to-dos, notes, countdowns, habits, world clock, headlines. |
| **Focus** | A focus timer shared by every screen, rain and noise made on the tablet, and screen time per app if you turn it on. |
| **Photos** | A photo frame. Add pictures straight from your phone; they stay on your PC. |
| **Coding** | Claude Code sessions and usage, your GitHub graph, and any slow command you're waiting for. |

Swipe between up to six pages. Hold a finger on any panel to move or resize it. Tap the clock for settings.

## 43 themes, 15 layouts

![Nine of the themes: Synthwave, Nightfall, Brutalist, Market, Bento, Hi-Fi, RPG, Chrono and Turntable](docs/themes.png)

They aren't just recolors: Market draws your CPU as candlesticks, Turntable spins the album as a record, Hi-Fi turns your stats into knobs, and Chrono is a watch.

- **Colors from the album.** Bars, graphs and glows take the cover's colors while music plays.
- **Real weather behind your desk.** It rains on the tablet when it rains outside.
- **Day and night themes** that switch at your city's sunset.
- **Clocks** with digits, hands, flip cards, a day ring, plain words ("quarter past eight") or binary.
- **Share codes.** Copy a short code and a friend gets your look and page layout.
- **Pages that follow you.** Pick the apps that bring a page up, so opening Photoshop can bring up your buttons and opening a game your graphs.

Each tablet keeps its own look, so the one by your bed can be dim and amber while the one on your desk shows everything.

## Send things to the tablet

```sh
node bin/tabletdock.mjs run npm test        # shows it running, then a banner: Done or Failed
node bin/tabletdock.mjs say "Dinner's ready"
```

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
- Tablets can press your buttons but can't see or change what they do. Buttons, calendar links and your own news feeds are set on the PC only.
- It knows the name of the app in front, never window titles or what you type. Screen time is off until you turn it on, and never leaves the PC.
- Other websites can't reach it, even from a paired tablet's browser.
- You can remove a tablet at any time from the PC.

It uses plain `http` on your home network, so use it on Wi-Fi you trust and don't open its port to the internet.

What leaves your PC: the song's artist, title, album and length go to [LRCLIB](https://lrclib.net) for lyrics, and your city goes to [Open-Meteo](https://open-meteo.com) if you set one. It pings `1.1.1.1` for the ping graph. If you turn them on, it also fetches your calendar link, your news source, and your public GitHub page.

## If something's wrong

| Problem | Try this |
|---|---|
| The tablet can't load the page | Check both are on the same Wi-Fi. Then allow Node.js on private networks in Windows Firewall. Guest Wi-Fi often blocks this. |
| The tablet goes to sleep | Set its screen timeout to never, or the longest it has. Browsers only let a page keep the screen on over `https`. |
| Spotify doesn't show | Use the desktop app, not the web player. |
| Port already in use | `npm start -- --port 9000` |
| Something else | Look in `~/.tabletdock/data/helper.log`. |

## Limits

- Opening apps, Spotify, graphs beyond CPU and memory, volume and buttons need Windows. On macOS and Linux only the basics work, and they're untested.
- Very old tablets may not work: it needs roughly Chrome 111 or Safari 16.4.

## Development

`npm test` runs the tests, `npm run check` checks types, `npm run build` rebuilds, and `npm run build:demo` makes the demo website in `dist/demo`. Everything it saves is in `~/.tabletdock`.

TabletDock grew out of the desk mode in [ARIA](https://github.com/aviamin/aria-assistant).

MIT licensed. Not affiliated with Spotify or Anthropic.
