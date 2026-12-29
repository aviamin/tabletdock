# Everything it does

[Back to the front page](../README.md)

## Getting around

- **Swipe** between pages. You can have up to six.
- **Tap the clock** for settings.
- **Hold a finger on a panel** to move it or change its size.
- Each tablet keeps its own theme, layout and pages.

## Panels

There are 26. Turn them on and off in Settings, under Layout.

| Your PC | |
|---|---|
| **PC stats** | CPU, memory, GPU, disk, network, battery, and CPU temperature with [one more program](SETUP.md#cpu-temperature) |
| **Graphs** | Half an hour of live history for CPU, memory, GPU, network, disk, temperature and ping |
| **What is using the PC** | The busiest programs, by CPU or memory |
| **Sound and screen** | Volume for the PC and for each app, brightness, and mic mute |
| **Buttons** | Your own shortcut buttons. Set them up on the PC |
| **Apps** | Open any app from your Start menu |
| **Screen time** | Time per app. Off until you turn it on, and it never leaves the PC |

| Music | |
|---|---|
| **Music** | Cover, controls and synced lyrics from the Spotify desktop app. Tap it for a full-screen view |

![The full-screen music view with lyrics](music.png)

| Your day | |
|---|---|
| **Clock** | Digits, hands, flip cards, a day ring, plain words or binary |
| **Weather** and **Forecast** | Now, by the hour, and the next six days |
| **Next up** and **Month** | Events from any calendar link (`.ics`), such as Google Calendar's private link |
| **To do**, **Notes**, **Habits**, **Countdown** | Saved on your PC and shared by your screens |
| **World clock**, **News** | Cities you pick, and headlines from a source you pick |

| Focus and home | |
|---|---|
| **Focus timer** | One timer shared by every screen |
| **Background sounds** | Rain, waves, noise and a fan, made on the tablet |
| **Photos** | A photo frame. Add pictures from your phone |

| Work | |
|---|---|
| **GitHub graph** | Your public contributions |
| **Jobs** | Slow commands you started with `tabletdock run` |
| **Claude Code sessions**, **Claude usage** | What each session is doing, and how much of your limit is left. [Turn it on](SETUP.md#claude-code-sessions-and-usage) |

## Layouts

Everyday, Coding, Music on the side, Command, Focus, Classic, Glance, PC monitor, Control deck, Study, Planner, Builder, Morning, Evening and Photo frame. Start from one, then move things around.

**Pages that follow you.** In Settings, type which apps belong to a page. When one of them comes to the front on your PC, the tablet turns to that page.

## Themes

| Group | Themes |
|---|---|
| Calm | Studio, Ambient, Nightfall, Editorial, Ember, Zen, Chrono |
| Cards | Bento, Control, Timeline, Transit, Turntable |
| Light | Swiss, Broadsheet, Brutalist, Hi-Fi, E-ink |
| Technical | Instrument, Console, Terminal, DevOps, IDE, Market, Mission, Scope, Circuit board, Modular |
| Neon and retro | Synthwave, Cyberpunk, HUD, Radar, Code rain, RPG |
| Space | Night sky, Orbital |
| Editor colors | Catppuccin, Dracula, Nord, Gruvbox, Tokyo Night, Rosé Pine, Solarized, Latte |

![The theme page in Settings](settings.png)

You can also turn on colors from the album cover, your weather behind the panels, and a second theme for the night. **Share codes** copy your look and page layout to another tablet or a friend.

## Send things to the tablet

Run these in the TabletDock folder on your PC:

```powershell
.\tabletdock say "Dinner's ready"   # a banner on the tablet
.\tabletdock run npm test           # shows it running, then Done or Failed
```

`.\tabletdock --help` lists every command.
