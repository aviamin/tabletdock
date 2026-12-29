# Contributing

Bug reports, themes and fixes are welcome. For something big, open an issue first so we can agree on it.

```sh
git clone https://github.com/aviamin/tabletdock.git
cd tabletdock
npm install
npm run demo          # made-up data
```

| Command | What it does |
|---|---|
| `npm test` | Runs the tests |
| `npm run check` | Checks types |
| `npm run build` | Rebuilds after a change |
| `npm run build:demo` | Makes the demo website in `dist/demo` |

Set `TABLETDOCK_HOME` to another folder while testing, so your own settings stay as they are.

**Add a theme.** Copy a pair of files in [`web/src/desk/designs`](web/src/desk/designs), keep every rule inside `[data-design="yours"]`, and add it to the list in `index.ts`. The contrast test tells you if text is hard to read.

**Please keep these:**

- One install and one command, with no accounts or keys.
- Never loosen the access rules to fix a connection problem.
- Hide a control that can't work, and don't show a broken one.
- No emoji in the app. Icons are in `web/src/ui/icons.tsx`.
