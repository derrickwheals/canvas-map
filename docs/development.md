# Development

## Layout

- `src/core/` is pure TypeScript with no Obsidian imports. It holds the data model, the operations, the diff, drag and drop (`drop.ts`), the key bindings (`keymap.ts`), arrow-key navigation (`navigate.ts`), the action dispatcher (`actions.ts`), the outline bridge (`outline.ts`: Markdown lists in and out), layout (`layout/`) and, from phase 4, styling (`style/`: themes, the cascade, baking colours into `color`, and the style edits). It is unit-tested in Node.
- `src/adapter/` is the only code that touches Obsidian's canvas internals. `canvas-bridge.ts` reads and patches the canvas, `controller.ts` runs one action (read, measure, operate and lay out, diff, apply, focus), `keyboard.ts` decides which keys are the plugin's, `measure.ts` fits text nodes to their text, `auto-layout.ts` re-fits a tree after an edit ends, `drag.ts` follows Obsidian's drags to reparent, reorder and pin nodes and to classify hand-drawn edges, `animate.ts` glides moved nodes into place and `dom-decorator.ts` tags node and edge elements with `data-mm-*` attributes and CSS variables, which `styles.css` (at the repository root, copied into the build) turns into the look.
- `src/main.ts` is the plugin: key interception, commands, "New mind map", "Convert canvas to mind map", the layout commands (with `src/ui/layout-picker.ts`), the theme command (`src/ui/theme-picker.ts`), the touch toolbar (`src/ui/mobile-toolbar.ts`), the style panel (`src/ui/style-panel.ts`) and the settings tab (`src/ui/settings-tab.ts`).

## Commands

```bash
npm test                    # unit tests (Vitest)
npm run typecheck
npm run build               # typecheck, then bundle into test-vault/.obsidian/plugins/canvas-mindmap/
npm run dev                 # rebuild on change (styles.css is copied once, at start)
obsidian vault=test-vault plugin:reload id=canvas-mindmap
node scripts/e2e/run.mjs    # end-to-end check in the running app (see below)
```

## End-to-end check

`scripts/e2e/run.mjs` checks the phase 2 to 5 exit criteria in the real app. It needs Obsidian running with `test-vault` open and the plugin built. It reloads the plugin, creates a new mind map and builds a 3-level map with real key events sent through the Chrome DevTools Protocol. It then exercises the other node keys and undo, checks that an ordinary canvas is left alone until it is converted, and checks the file written to disk. A second map checks layout in the app: no overlaps, a root that doesn't move, nodes fitted to their text, one undo for an edit and its refit, Mod+Shift+L, pinning, and switching to the `down` layout through the picker. Another map checks drag and drop with real mouse events: the drop target highlighted mid-drag, a node dropped onto another becoming its child and undone with one Cmd+Z, a node dropped on a sibling's top edge moving above it, a node dropped in empty space pinned there through a re-layout, an edge drawn with Alt making a tree edge, and one drawn without Alt staying a relation. Nodes are deselected before each drag, because Obsidian's menu for the selected node floats above it and can cover the node to be dragged. A further map checks styling and folding: nodes tagged by depth, role and branch, text sized and branches coloured by the theme, Mod+. hiding a subtree and its branch lines behind a count badge (undone with one Cmd+Z), a bulleted list pasted onto a node becoming its subtree (fitted to its text, undone with one Cmd+Z), exporting the map to a note, the touch toolbar (forced on for the run: shown for a selected node, Add child and Delete through its buttons, hidden with nothing selected), a level rule, a branch rule and elbow branch lines set through the style panel (each undone with one Cmd+Z), switching theme through the picker, and the baked colours in the file on disk. The styling checks expect the `classic` theme, so the run sets the default theme to `classic` while it builds that map and restores the vault's setting afterwards. It prints one PASS/FAIL line per check and exits non-zero on failure.

The phase 3 exit criterion, no overlaps on 500 random trees with the root never moving, is a property test in `test/layout.test.ts`, run for each of the four layouts.

The Obsidian window doesn't need to be in front. During the run, background throttling is turned off and focus is emulated, and both are restored afterwards. Files the run creates are deleted at the end, pass or fail. Pass `--keep` to keep the mind map, or `--verbose` to print the selection and undo history after each step.
