# How it works

[Back to the front page](../README.md)

```mermaid
flowchart LR
  subgraph PC[Your Windows PC]
    W[Windows<br>sound, graphics, processes] --> C[PC controls<br>PowerShell and C#]
    S[Spotify, Start menu, stats] --> H[Helper<br>Node.js]
    C <--> V[Server<br>Hono and SQLite]
    H <--> V
  end
  V <-- "Wi-Fi: web page and live socket" --> T[Tablet's browser<br>React]
```

| Part | Where | What it does |
|---|---|---|
| Server | [`server/`](../server) | Serves the page, pairs tablets, keeps settings, and passes live data on |
| Helper | [`helper/`](../helper) | Reads PC stats, Spotify and the Start menu, and opens apps |
| PC controls | [`helper/pc-controls.ps1`](../helper/pc-controls.ps1) | Sound, brightness, GPU, busiest programs and key presses |
| Tablet page | [`web/`](../web) | The desk itself: panels, layouts and themes |
| Shared types | [`shared/`](../shared) | What the parts may say to each other, checked on both sides |

The tablet runs nothing but a web page, which is why there is nothing to install on it.

## Problems worth a look

**Per-app volume without a native module.** Windows only offers this through Core Audio, a set of COM interfaces. TabletDock declares the ones it needs by hand in C# inside a PowerShell script, so there is nothing to compile when you install it. See [`pc-controls.ps1`](../helper/pc-controls.ps1).

**GPU load.** Windows has no single number for it. There is a raw counter for each program on each engine of the graphics card. TabletDock compares two samples, adds the programs up per engine, and reports the busiest engine.

**Letting a tablet in, and nobody else.** A one-time code is traded for a long random token, and only its hash is saved. Wrong guesses are limited. Requests to an unexpected address are refused, which blocks DNS rebinding, and other websites can't post to it even from a paired tablet. The rules are tested in [`access.test.ts`](../test/access.test.ts).

**Buttons that can't be abused.** A tablet sends only a button's id. What the button does is set on the PC and stays there.

**43 themes that stay readable.** Text contrast in every theme except the plain default is measured by a [test](../test/contrast.test.ts) that runs on every push.

**Recovering on its own.** If the helper stops, the server starts it again, waiting a little longer each time.

**A demo with no PC.** The demo website is the real page with a pretend PC inside it, so it can be hosted anywhere as plain files.

## Where it came from

TabletDock began as the desk mode of ARIA, a personal assistant project, and was split out so anyone could use it.
