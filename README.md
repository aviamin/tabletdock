<p align="center"><img src="web/public/icon-192.png" width="76" alt="TabletDock icon"></p>

<h1 align="center">TabletDock</h1>

<p align="center"><b>Turn an old tablet into a desk display for your Windows PC.</b><br>
Live PC graphs, Spotify with lyrics, volume and shortcut buttons, your calendar, a focus timer and photos.<br>
Nothing to install on the tablet. No account. No cloud.</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="docs/GUIDE.md"><b>Everything it does</b></a> ·
  <a href="docs/SETUP.md"><b>Setup help</b></a> ·
  <a href="docs/HOW-IT-WORKS.md"><b>How it works</b></a>
</p>

<p align="center">
  <a href="https://github.com/aviamin/tabletdock/actions/workflows/test.yml"><img src="https://github.com/aviamin/tabletdock/actions/workflows/test.yml/badge.svg" alt="Test status"></a>
  <img src="https://img.shields.io/badge/PC-Windows%2010%20%2F%2011-2b6cb0" alt="For Windows 10 and 11">
  <img src="https://img.shields.io/badge/tablet-Chrome%20111%2B%20or%20Safari%2016.4%2B-2f855a" alt="Tablet: Chrome 111 or Safari 16.4, or newer">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555" alt="MIT license"></a>
</p>

<p align="center"><img src="docs/hero.jpg" width="900" alt="A tablet on a desk showing the time, weather, calendar and to-dos, next to a monitor and keyboard"><br>
<sub>The desk is a 3D render. The tablet's screen is the real app, with demo data.</sub></p>

## See it move

<p align="center"><a href="docs/launch.mp4"><img src="docs/tour.gif" width="780" alt="A tablet on a desk: the album changes and its colors follow, then the themes change"></a><br>
<sub><a href="docs/launch.mp4"><b>Watch the video with sound</b></a> (34 seconds). The desk is a 3D render; the screens are the real app with demo data.</sub></p>

## Quick start

You need a Windows 10 or 11 PC, a tablet with a fairly recent browser, and both on the same Wi-Fi.

**1. Install it on the PC.** Paste this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/aviamin/tabletdock/main/setup.ps1 | iex
```

It needs no administrator rights for TabletDock itself, adds a desktop shortcut, and starts it. If Node.js is missing, it installs that too, and Windows may ask you to allow it. Run the same line again to update. You can [read the script first](setup.ps1).

**2. Scan the QR code** that opens on your PC, with the tablet's camera.

**3. That's it.** Tap the clock to pick a theme and a layout. In the browser menu, choose **Add to Home screen** so it opens full screen.

<details>
<summary><b>Rather not use PowerShell?</b></summary>

- **Download it:** click the green **Code** button, then **Download ZIP**. Right-click the ZIP and choose **Extract All**, then double-click **Start TabletDock** in the new folder. Windows may warn you because the file came from the internet; choose **More info**, then **Run anyway**.
- **With Git and [Node.js](https://nodejs.org) 22.13 or newer:**

  ```sh
  git clone https://github.com/aviamin/tabletdock.git
  cd tabletdock
  npm install
  npm start
  ```

</details>

**Just looking?** `npm run demo` in the TabletDock folder runs it with made-up data and doesn't read or change anything on your PC.

**Page won't load on the tablet?** Set your Wi-Fi to **Private** in Windows network settings, then allow Node.js through the firewall. [More fixes](docs/SETUP.md#fix-a-problem)

## What you can do with it

| | |
|---|---|
| **See your PC** | Half an hour of live graphs for CPU, memory, GPU, network, disk and ping. What is using it most. A banner when it runs low on something. |
| **Control your PC** | Volume for the PC and for each app, screen brightness, mic mute, and your own buttons: open a site, press a shortcut, type a line, lock the PC. |
| **Play music** | What Spotify is playing, with its cover, controls and synced lyrics. Works with the desktop app, free or Premium. |
| **Open apps** | Tap any app from your Start menu and it opens on the PC. |
| **Plan your day** | Next events from a calendar link, a month view, the forecast, to-dos, notes, countdowns, habits, world clock and headlines. |
| **Focus** | A focus timer shared by every screen, plus rain, waves and noise. |
| **Show photos** | A photo frame. Add pictures from your phone; they stay on your PC. |
| **Keep an eye on work** | Your GitHub graph, slow commands you're waiting for, and Claude Code sessions. |

There are 26 panels and 15 ready-made layouts. Swipe between up to six pages, and hold a finger on any panel to move or resize it. **[See everything it does](docs/GUIDE.md)**

| Everyday | PC monitor |
|---|---|
| ![Clock, weather, to-dos, PC stats, music with lyrics and apps](docs/everyday.png) | ![Live graphs, the apps using the PC, sliders and an app dock](docs/pc-monitor.png) |
| **Control deck** | **Planner** |
| ![Volume sliders for each app, and a grid of shortcut buttons](docs/control-deck.png) | ![Month, next events, forecast, countdowns, to-dos and notes](docs/planner.png) |
| **Study** | **Builder** |
| ![Focus timer, events, background sounds and habits](docs/study.png) | ![GitHub graph, Claude Code sessions, jobs and live graphs](docs/builder.png) |

<p align="center"><sub>Screenshots use demo data.</sub></p>

## 43 themes that aren't just recolors

![Six of the themes: Synthwave, Market, Hi-Fi, Turntable, RPG and Swiss](docs/themes.png)

Market draws your CPU as candlesticks. Turntable spins the album as a record. Hi-Fi turns your stats into knobs, and Chrono is a watch.

- **Colors from the album.** Bars, graphs and glows can take the cover's colors while music plays.
- **Your weather behind the desk.** When it rains outside, it can rain on the tablet.
- **Pages that follow you.** Pick the apps for each page, so opening your photo editor brings up your buttons for it.
- **Day and night themes** that switch at your city's sunset.
- **A look for every tablet.** The one by your bed can be dim and amber. Share a look with a short code.

## Is it safe?

It can open apps on your PC, so it's careful about who gets in.

- A tablet pairs with a one-time code that only your PC shows, and you can remove a tablet at any time.
- Tablets can press your buttons, but can't see or change what they do. They can never send a command to run.
- It never reads window titles or what you type.
- Everything stays on your PC and tablet. Only a few lookups, such as lyrics and weather, go online.

It uses plain `http` on your home network, so use it on Wi-Fi you trust and never open its port to the internet. The [security page](SECURITY.md) has the details, including exactly what leaves your PC.

## Good to know

- **Windows first.** On macOS and Linux only the basics work, and they're untested.
- **Very old tablets may not work.** It needs about Chrome 111 or Safari 16.4.
- **It's new.** It has been tested in PC browsers at tablet sizes, but not on many real tablets yet. If yours has a problem, please [open an issue](https://github.com/aviamin/tabletdock/issues).
- **The tablet falls asleep?** Set its screen timeout to never, or to the longest it has. Browsers don't let a page like this keep the screen on.
- **CPU temperature** needs a free helper program. [How to turn it on](docs/SETUP.md#cpu-temperature)

## More

| | |
|---|---|
| [Setup help](docs/SETUP.md) | Start with Windows, updates, optional extras, fixing problems, uninstalling |
| [Guide](docs/GUIDE.md) | Every panel, layout, theme and command |
| [How it works](docs/HOW-IT-WORKS.md) | The parts, how they talk, and the harder problems |
| [Security](SECURITY.md) | Who can do what, and what leaves your PC |
| [Contributing](CONTRIBUTING.md) | Run it from source, test it, add a theme or a panel |
| [Changelog](CHANGELOG.md) · [Credits](CREDITS.md) | What changed, and the work this builds on |

MIT licensed. Not affiliated with Spotify, Anthropic, GitHub or Microsoft.
