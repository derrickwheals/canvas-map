# CLAUDE.md

Layout, commands, the end-to-end check and the release steps are in `docs/development.md`. Design intent is in `docs/proposal.md`. Read those rather than re-deriving them; this file holds only what they and the code don't say.

## Obsidian's canvas internals

- The canvas API the adapter uses is private and undocumented. `docs/spike-findings.md` is the record of what has been confirmed, and in which Obsidian version. Treat anything not in it as unknown.
- Confirm behaviour of the internals in the running app (`obsidian eval`, real key or mouse events over the Chrome DevTools Protocol), never by reading minified code or guessing. Add what you find to `docs/spike-findings.md` under the version it was observed in.
- Anything that touches Obsidian belongs in `src/adapter/` or `src/main.ts`. `src/core/` stays free of Obsidian and the DOM; `test/purity.test.ts` enforces it.

## Checking a change

- `npm run check` covers the core. Changes under `src/adapter/`, `src/main.ts`, `src/ui/` or `styles.css` also need `npm run build`, `obsidian vault=test-vault plugin:reload id=canvas-map` and `node scripts/e2e/run.mjs`, which need Obsidian open on `test-vault`. If the app isn't running, say the end-to-end check was not run rather than reporting the change as verified.
- New behaviour visible in the app gets a check in `scripts/e2e/run.mjs`, and new core behaviour gets unit tests.

## Docs

- Keep `README.md` (user-facing) and `docs/development.md` current in the same commit as the change they describe.
- The file format is a promise: a mind map must stay a valid JSON Canvas 1.0 file that opens without the plugin, with plugin data only under `mindmap` keys and colours baked into the standard `color` fields.
