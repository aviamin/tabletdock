# TabletDock

An old tablet as a desk display for a PC. Split out of ARIA's desk mode on 2026-12-28; ARIA itself stays separate and unchanged.

- **Parts:** `server/` (Hono, bundled to `dist/server.mjs`), `helper/` (plain Node, runs on the PC: stats, apps, Spotify, Claude Code hooks), `web/` (React), `shared/` (types and guards both sides use), `bin/tabletdock.mjs` (the command).
- **Run:** `npm start`, `npm run demo` (made-up data). After changes: `npm run build`, `npm test`, `npm run check`.
- **Ports:** 8916 web, 8917 Claude Code hooks, 8918 Spotify add-on. ARIA uses 8787, 8796 and 8797, so both can run at once.
- **Saved data:** `~/.tabletdock` (set `TABLETDOCK_HOME` to use another folder when testing).

Decisions:
- Must start with one install and one command, with no accounts or keys. Spicetify and Claude Code are optional extras.
- Default layout is Everyday, with no Claude panels, because most people don't use Claude Code.
- Access rules are in `server/app.ts`, `pairing.ts` and `net.ts`, with tests in `test/access.test.ts`. Never loosen them to fix a connection problem.
- Hide controls that can't work (queue and playlists without Spicetify); never show a broken button.
- No emoji. Icons are in `web/src/ui/icons.tsx`.
- Windows first.
- **New panels** (`web/src/desk/panels.tsx`, `server/extras.ts`): a new one needs `DESK_PANELS`, a default place and a preset in `shared/desk.ts`, `PANEL_TABS` in DeskGrid, `panel()` in Desk.tsx, and `PANELS`/`SHORT` in Settings.tsx. Each asks for what it needs inside the panel.
- **Live PC data and controls** come from `helper/pc-controls.ps1`, run by `server/pc.ts` (not by desk-helper). Never read window titles.
- **Tablets press buttons by id only.** Definitions, calendar and custom feed links and startup are PC-only (`/api/setup/*`). A tablet must never pick an address the PC fetches, or keys it presses.
- **Themes**: `web/src/desk/designs/`, one `.ts` and one `.css` each, scoped to `[data-design]`, plus a row in `DESIGN_INFO` (group, card padding, clock face, meters, graph, backdrop). Most come from Avi's own Claude Design files. Backdrops animate only transform and opacity, and stop when Movement is off.
- **Online demo:** `npm run build:demo` writes a static site to `dist/demo` (the real app with a pretend PC in the page, `web/src/demo/main.ts`). A new API route needs an answer there too. Pictures go through `asset()` so it works in a sub-folder.
- Text contrast is tested for every theme (`test/contrast.test.ts`), and tests run on every push.
- Not done on purpose: approving Claude Code prompts from the tablet. It needs its own security design first.
- **Setup:** `setup.ps1` (one PowerShell line, installs or updates in `%LOCALAPPDATA%\TabletDock`), `Start TabletDock.cmd`, and `bin/ready.mjs`, which rebuilds when sources are newer than `dist`. The one-line install and ZIP links work only while the repo is public.
- **Docs:** README is the front page; details go in `docs/SETUP.md`, `docs/GUIDE.md` and `docs/HOW-IT-WORKS.md`. The README shows `docs/tour.gif`, which opens `docs/launch.mp4`. Only claim what the app really does.
