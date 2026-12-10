# Development

## Layout

- `src/core/` is pure TypeScript with no Obsidian imports. It holds the data model, the operations, the diff, drag and drop (`drop.ts`), the key bindings (`keymap.ts`), arrow-key navigation (`navigate.ts`), the action dispatcher (`actions.ts`), the outline bridge (`outline.ts`: Markdown lists in and out), maps made from a note (`note.ts`: a branch per heading with a `[[Note#Heading|↗]]` link to its section, the section's lists under it, and the headings that `validate` checks such links against), embeds that become file nodes (`media.ts`: reading `![[file]]` items, image sizes from their headers, the size a new file node gets), OPML export (`opml.ts`), layout (`layout/`) and, from phase 4, styling (`style/`: themes, the cascade, baking colours into `color`, and the style edits), the write sequence the plugin and the command-line tool share (`pipeline.ts`) and the size estimates used where there is no Obsidian to measure text (`estimate.ts`). It is unit-tested in Node.
- `src/adapter/` is the only code that touches Obsidian's canvas internals. `canvas-bridge.ts` reads and patches the canvas, `controller.ts` runs one action (read, measure, operate and lay out, diff, apply, focus), `keyboard.ts` decides which keys are the plugin's, `measure.ts` fits text nodes to their text, `auto-layout.ts` re-fits a tree after an edit ends, and measures the nodes the command-line tool sized by estimate when their canvas is loaded, `drag.ts` follows Obsidian's drags to reparent, reorder and pin nodes and to classify hand-drawn edges, `animate.ts` glides moved nodes into place and `dom-decorator.ts` tags node and edge elements with `data-mm-*` attributes and CSS variables, which `styles.css` (at the repository root, copied into the build) turns into the look.
- `src/main.ts` is the plugin: key interception, commands, "New mind map", "Create mind map from this note" (written with estimated sizes, as the tool writes a map, so it is fitted when it opens), "Convert canvas to mind map", the layout commands (with `src/ui/layout-picker.ts`), the theme command (`src/ui/theme-picker.ts`), the touch toolbar (`src/ui/mobile-toolbar.ts`), the style panel (`src/ui/style-panel.ts`) and the settings tab (`src/ui/settings-tab.ts`).
- `src/cli/` is the `mindmap` command-line tool: `commands.ts` is what each command does, as pure functions over canvas data, `media.ts` finds the vault, the files that embeds name, the link text for a note and the headings of the notes that links name, and `main.ts` handles arguments and files. Any new styling or layout step belongs in `core/pipeline.ts`, not in `Plugin.change`, so that the plugin and the tool keep writing the same maps.
- `skill/canvas-map/` is the skill that tells an AI agent to use the tool.

## Commands

```bash
npm test                    # unit tests (Vitest)
npm run typecheck
npm run build               # typecheck, then bundle into test-vault/.obsidian/plugins/canvas-map/, and the tool into dist/cli/
npm run build:cli           # typecheck, then only the tool: dist/cli/mindmap.mjs
npm run build:cli-package   # the tool, packaged for npm in dist/cli/
npm run build:release       # typecheck, then a minified bundle in dist/ (main.js, manifest.json, styles.css)
npm run dev                 # rebuild on change (styles.css is copied once, at start)
obsidian vault=test-vault plugin:reload id=canvas-map
node scripts/e2e/run.mjs    # end-to-end check in the running app (see below)
node scripts/e2e/run.mjs --calibrate   # record measured node sizes (see below)
node scripts/e2e/run.mjs --only=note   # only the map made from a note (see below)
```

## End-to-end check

`scripts/e2e/run.mjs` checks the phase 2 to 5 exit criteria in the real app. It needs Obsidian running with `test-vault` open and the plugin built. It reloads the plugin, creates a new mind map and builds a 3-level map with real key events sent through the Chrome DevTools Protocol. It then exercises the other node keys and undo, checks that an ordinary canvas is left alone until it is converted, and checks the file written to disk. A second map checks layout in the app: no overlaps, a root that doesn't move, nodes fitted to their text, one undo for an edit and its refit, Mod+Shift+L, pinning, switching to the `down` layout through the picker, and unpinning every node and laying out again (undone with one Cmd+Z). A map made from a note runs **Create mind map from this note** on a note written for the run, and checks the branches and their ↗ links, that the map is fitted when it opens, that the links render as internal links and one opens the note at its heading, and that the command isn't offered with a canvas in front. `--only=note` runs just that scenario, which is useful while the known issues below stop the full run early. A media map pastes a list with an image embed on its own item and one inside a label: the first becomes a file node shaped like the image (a real 800 by 400 PNG the run writes into the vault) that shows it, and both keep a size set by hand through a re-layout. Another map checks drag and drop with real mouse events: the drop target highlighted mid-drag, a node dropped onto another becoming its child and undone with one Cmd+Z, a node dropped on a sibling's top edge moving above it, a node dropped in empty space pinned there through a re-layout, an edge drawn with Alt making a tree edge, and one drawn without Alt staying a relation. Nodes are deselected before each drag, because Obsidian's menu for the selected node floats above it and can cover the node to be dragged. A further map checks styling and folding: nodes tagged by depth, role and branch, text sized and branches coloured by the theme, Mod+. hiding a subtree and its branch lines behind a count badge (undone with one Cmd+Z), a bulleted list pasted onto a node becoming its subtree (fitted to its text, undone with one Cmd+Z), exporting the map to a note and as OPML, the touch toolbar (forced on for the run: shown for a selected node, Add child and Delete through its buttons, hidden with nothing selected), a level rule, a branch rule and curved branch lines for one branch (Classic draws elbows by default) set through the style panel (each undone with one Cmd+Z), switching theme through the picker, and the baked colours in the file on disk. The styling checks expect the `classic` theme, so the run sets the default theme to `classic` while it builds that map and restores the vault's setting afterwards. A small map then picks preset colours with Obsidian's own colour menu, an outline in `classic` and a fill in `dark-ink`, and checks that each shows as that colour on the page while the file keeps the preset. It prints one PASS/FAIL line per check and exits non-zero on failure.

Maps written by the command-line tool are checked too (the run builds the tool first). Opening one measures every estimated node, with nothing overlapping and the same geometry as the same outline pasted into a new map, and one Cmd+Z restores the estimated layout. Editing a still-estimated node measures it, `mindmap add` on the open map reloads and fits it, a big map with most of its nodes off screen is fitted too, no fitted node cuts off its text, and the plugin's saved maps pass `mindmap validate`.

`--calibrate` runs none of those checks. It renders a fixed set of labels at every depth of the `classic` theme and records their measured sizes in `test/fixtures/measured-sizes.json`, which `test/estimate.test.ts` holds the estimates to: never smaller than measured, and at most about 25% larger. Run it again after changing how nodes are measured or styled, or the Obsidian version.

The phase 3 exit criterion, no overlaps on 500 random trees with the root never moving, is a property test in `test/layout.test.ts`, run for each of the four layouts.

The run uses whichever vault Obsidian has open as `test-vault`, asking the app for its folder. From a git worktree that is usually the main checkout's `test-vault`, while `npm run build` writes into the worktree's: copy `main.js`, `manifest.json` and `styles.css` into the open vault's `.obsidian/plugins/canvas-map/` before the run, and put the old ones back after.

### Known issues

Found on 2026-12-07, and present before 0.2.0 (they fail the same way with 0.1.1's code):

- The run stops in the drag and drop map, straight after the edge drawn with Alt from Pack to Budget: Obsidian no longer has a canvas as the active view, so `state()` has no history and `steps()` throws. Nothing after it runs (styling, preset colours, maps written by the tool), and because results are printed only at the end, no PASS/FAIL lines are printed at all.
- "Shift+Enter adds a line while editing" fails: the node's text comes back empty.

- In Obsidian 1.15.1 (found on 2026-12-10, at 0.2.0's commit as well), the run stops even earlier, in the first map: after the arrow-key steps `canvas.selection` holds `undefined`, and `state()` throws reading its `id`. The media scenario passes when run on its own.

Both of the first two involve a modifier key sent through the Chrome DevTools Protocol (Alt on a drag, Shift on Enter), while Shift+Tab, Mod+Up and Mod+Shift+L pass. Whether the plugin or the test driver is at fault hasn't been worked out. Until it is, run the scenarios before the drag and drop map on their own to see their results.

The Obsidian window doesn't need to be in front. During the run, background throttling is turned off and focus is emulated, and both are restored afterwards. Files the run creates are deleted at the end, pass or fail. Pass `--keep` to keep the mind map, or `--verbose` to print the selection and undo history after each step.

## Releasing

1. `npm version patch` (or `minor`, `major`, or an exact version). This bumps `package.json`, copies the version into `manifest.json`, records it in `versions.json` against the manifest's `minAppVersion`, commits, and tags it with the bare version (no `v`, as Obsidian requires; see `.npmrc`).
2. `git push && git push origin <version>`. The `Release` workflow checks that the tag matches the manifest, runs the type check and unit tests, builds, and opens a draft GitHub release with `main.js`, `manifest.json` and `styles.css`.
3. Review the draft and publish it.

The command-line tool is a separate npm package, `canvas-map-cli`, with the plugin's version. Publish it by hand the first time: `npm run build:cli-package && npm publish ./dist/cli`. After that, give the repository an `NPM_TOKEN` secret and the `Release` workflow publishes each tagged version. That happens as soon as the tag is pushed, not when the draft release is published. Once the package is on npm, `npx canvas-map-cli` can be added to the README (the skill already uses it, after checking that the package is this repository's).

To list the plugin in Obsidian's community directory the first time, open a pull request on [obsidianmd/obsidian-releases](https://github.com/obsidianmd/obsidian-releases) adding an entry to `community-plugins.json` with the id `canvas-map`, the name, author, description (as in `manifest.json`) and the GitHub `owner/repo`. The repository must be public and have a published release, a `README.md` and a `LICENSE`.
