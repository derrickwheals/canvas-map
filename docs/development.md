# Development

## Layout

- `src/core/` is pure TypeScript with no Obsidian imports. It holds the data model, the operations, the diff, and for phase 2 the key bindings (`keymap.ts`), arrow-key navigation (`navigate.ts`) and the action dispatcher (`actions.ts`). It is unit-tested in Node.
- `src/adapter/` is the only code that touches Obsidian's canvas internals. `canvas-bridge.ts` reads and patches the canvas, `controller.ts` runs one action (read, operate, diff, apply, focus) and `keyboard.ts` decides which keys are the plugin's.
- `src/main.ts` is the plugin: key interception, commands, "New mind map", "Convert canvas to mind map" and the settings tab (`src/ui/settings-tab.ts`).

## Commands

```bash
npm test                    # unit tests (Vitest)
npm run typecheck
npm run build               # typecheck, then bundle into test-vault/.obsidian/plugins/canvas-mindmap/
npm run dev                 # rebuild on change
obsidian vault=test-vault plugin:reload id=canvas-mindmap
node scripts/e2e/run.mjs    # end-to-end check in the running app (see below)
```

## End-to-end check

`scripts/e2e/run.mjs` checks the phase 2 exit criterion in the real app. It needs Obsidian running with `test-vault` open and the plugin built. It reloads the plugin, creates a new mind map and builds a 3-level map with real key events sent through the Chrome DevTools Protocol. It then exercises the other node keys and undo, checks that an ordinary canvas is left alone until it is converted, and checks the file written to disk. It prints one PASS/FAIL line per check and exits non-zero on failure.

The Obsidian window doesn't need to be in front. During the run, background throttling is turned off and focus is emulated, and both are restored afterwards. Files the run creates are deleted at the end, pass or fail. Pass `--keep` to keep the mind map, or `--verbose` to print the selection and undo history after each step.
