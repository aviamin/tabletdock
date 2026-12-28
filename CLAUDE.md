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
