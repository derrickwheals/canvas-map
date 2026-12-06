# Agent tooling: implementation plan

Implements `docs/agent-tooling-proposal.md`. Written 2026-12-07, after phase 5.

## 0. Findings that change the proposal

- **Plugin id.** The plugin's id is `canvas-map`, not `canvas-mindmap`. The re-layout command is `canvas-map:layout-canvas`, and the installed folder is `.obsidian/plugins/canvas-map/`. The skill and docs must use these.
- **Distribution (4.4).** Obsidian's community installer downloads only `main.js`, `manifest.json` and `styles.css` from a release. A `cli.js` beside them would reach only people who build from source or install by hand, so "call the copy in the plugin folder" doesn't work for ordinary users. See decision D2.
- **The plugin's write path is already almost pure.** `Plugin.change` in `src/main.ts` runs `adoptColors` → edit → `restyle` → measure → `layoutCanvas`. Only the measuring step needs the DOM. Pulling the rest into a core function lets the plugin and the tool share one pipeline, which is the cheapest way to meet "the output is what the plugin itself would write".
- **A re-fit mechanism already exists.** `AutoLayout.refitSoon` in `src/adapter/auto-layout.ts` measures nodes once they render and re-lays out their trees, amending the latest undo step. Option 3 of 4.1 (re-fit estimated nodes on open) can reuse it instead of adding new measuring code.
- **Where the source goes.** `tsconfig.json` covers only `src/` and `test/`, so the tool goes in `src/cli/` (type-checked and tested like the rest), not `scripts/mindmap-cli.ts`.

## 1. Decisions to confirm before starting

| | Decision | Recommendation |
|---|---|---|
| D1 | Sizing without Obsidian (4.1) | Estimate sizes, generously, **and** flag estimated nodes so the plugin re-fits them on open (option 3). Estimating alone leaves long text clipped, and the `obsidian command` step only works with the canvas open in front. |
| D2 | Distribution (4.4) | Publish to npm as `canvas-map-cli` (bin `mindmap`), so the skill runs `npx -y canvas-map-cli …`. Until it is published, run the repo build with `node dist/cli/mindmap.mjs`. Attaching `cli.js` to the GitHub release doesn't help, because the installer ignores it. |
| D3 | An outline with several top-level items given to `create` | Fail with a clear message unless `--root "<text>"` is given, in which case the items go under that new root. A file can hold several trees, but an agent asking for "a mind map" almost always means one. |
| D4 | How `outline` shows node ids | Plain text by default, so it round-trips through `parseOutline`. `--ids` adds a trailing ` <!-- id -->` to each line. `--json` prints `{ id, text, children }`. |

## 2. Work, in order

Each step ends with `npm run check` green and is committed on its own.

### Step 1. Shared pipeline in the core

- New `src/core/pipeline.ts`: `commit(data, edit, { roots?, sizes?, spacing?, style? })` returns the laid-out data. It runs `adoptColors`, then the edit, then `restyle`, then `layoutCanvas` over the given roots (all by default). It takes sizes from the caller, as `layoutCanvas` already does.
- `Plugin.change` in `src/main.ts` calls it, measuring between the styling and the layout as now. Splitting `commit` into `prepare` (adopt, edit, restyle) and `place` (layout) gives the plugin a place to decorate and measure in between. No behaviour change: the existing unit tests and `node scripts/e2e/run.mjs` must pass unchanged.
- Test: `test/pipeline.test.ts` checks that `commit` produces the same data as the steps called one by one, on the existing fixtures.

### Step 2. Size estimation (pure)

- New `src/core/estimate.ts`: `estimateSizes(data, ids, { minWidth, maxWidth, style })` returns `Map<id, Size>`. Per text node: the resolved `fontSize`, `fontWeight` and `borderWidth` from `resolveStyles`; an average glyph width of about 0.6 × fontSize (more for bold); word wrapping at `maxWidth`, which defaults to the plugin's 360; line height of about 1.5 × fontSize; Obsidian's text padding plus border. Markdown is stripped first (`**`, `[[…|alias]]`, links, inline code) so markup doesn't count towards width. Headings and list lines count as their own lines. Empty text gets the plugin's 80-wide empty node.
- Calibration: add a step to the e2e run that renders a fixed set of labels (short, long, multi-line, bold, a link, each at every role in the `classic` theme), records the measured sizes to `test/fixtures/measured-sizes.json`, and stops there. A unit test then checks that estimates never come out narrower or shorter than measured, and are no more than about 25% larger. Over-estimating is the safe direction: a box slightly too big looks fine, while a box too small clips text.
- It goes in `src/core` so the purity test guards it. It has no DOM and no `canvas` dependency.

### Step 3. The tool: `create`, `outline`, `validate`

- `src/cli/commands.ts`: pure functions from inputs to `{ data?, stdout, exitCode }`, with no file system access, so they unit-test directly:
  - `create(outlineText, { layout, theme, root })`: `parseOutline` (fails with a usage message if it isn't a list), then `newMindmap({ text: root text, layout })`, `setTheme`, and `pasteOutline` of the children under the root, all through `commit`, with sizes from `estimateSizes`. Nodes whose size was estimated get `mindmap.estimated: true` (D1).
  - `outline(data, { node, ids, json })`: `canvasOutline` or `subtreeOutline`, with the D4 id formats.
  - `validate(data)`: `buildForest(data).issues`, plus whether `normalize` would change anything, whether `layoutCanvas` would move anything, and whether `bakeColors` would change anything, each reported as a line. Exits 1 if anything is reported, and 2 if the file isn't a mind map at all.
- `src/cli/main.ts`: argument parsing with `node:util`'s `parseArgs` (no dependencies), reading `-` as stdin, and atomic writes: write `<file>.<pid>.tmp` in the same folder, then `rename`. Output is `JSON.stringify(data, null, "\t")`, as the plugin writes it. `create` refuses to overwrite an existing file unless given `--force`.
- Build: a second esbuild context in `esbuild.config.mjs` (`platform: "node"`, `format: "esm"`, a `#!/usr/bin/env node` banner) writes `dist/cli/mindmap.mjs`, plus an `npm run build:cli` script. `dist/` is already gitignored.
- Tests, `test/cli.test.ts`:
  - outline → `create` → `outline` gives back the same text (tabs, multi-line items, numbered lists normalised to `-`);
  - `validate` reports nothing on `create`'s output;
  - `create` gives the same data as the plugin's paste path for the same outline: `newMindmap`, then `pasteOutline` through `commit`, with the same sizes and fixed ids from `sequentialIds`;
  - one smoke test runs the bundled file on stdin input in a temp folder and checks the exit code and file.

### Step 4. Edits: `add`, `convert`, `relayout`

- `add(data, under, outlineText)`: `under` is an id, or text that matches exactly one node. Text is compared after trimming and ignoring case. An exact id match wins. With no match, it fails and lists the nearest texts; with several matches, it fails and lists each with its id and its path from the root. Then `normalize`, `pasteOutline` and `commit`, laying out only that tree, as the plugin's paste does.
- `convert(data, { layout, theme })`: `convertToMindmap`. On blocking issues it prints them and exits 1, leaving the file alone. Otherwise it themes the result and runs `adoptColors`, as `Plugin.convert` does. It writes in place, or with `-o` to another file.
- `relayout(data, { layout, theme })`: `setLayout` and/or `setTheme`, then `commit` with fresh estimates for flagged nodes only. Measured sizes from Obsidian are kept.
- Tests for each: ambiguous and missing `--under`; converting a canvas with a cycle fails and leaves the file untouched; `relayout --layout down` gives the same result as the plugin's `setLayout` path.

### Step 5. Plugin: re-fit estimated nodes on open (D1)

- When a mind-map canvas is opened, or reloaded because the file changed on disk, any node with `mindmap.estimated` is measured and its tree re-laid out once, with the flag cleared, as a single undo step of its own. This reuses `Sizer` and the `AutoLayout.refitSoon` flush, but with a new step instead of amending the latest one, so the user can undo it on its own.
- Hook: the existing `file-open` handler (`reportIssuesSoon`) covers opening. Before building on it, check in the app whether Obsidian reloads an open canvas when the file changes on disk, and what event marks that, because an agent writing to a map that is already open is the common case. If no usable event exists, fall back to the skill running `obsidian command id=canvas-map:layout-canvas`.
- `normalize` leaves `estimated` alone, and `diffCanvas` and `adoptColors` need no change. Check that a manual edit to a flagged node clears the flag, because the plugin measures it then.
- e2e: write a map with the bundled tool into `test-vault`, open it, and check that every flag is cleared, that nothing overlaps, that the sizes match a map made by pasting the same outline, and that one Cmd+Z restores the estimated layout.

### Step 6. Skill

- `skill/canvas-map/SKILL.md`, plus `examples.md` with three worked prompts. It covers:
  - triggers: "make a mind map of …", "map out …", "turn this outline into a canvas", and any edit to a `.canvas` that has a top-level `mindmap` key;
  - rules: write an outline and call the tool; never hand-write coordinates, `mindmap` keys or colours; read the map with `mindmap outline --ids` before changing it; run `validate` after every write;
  - the D2 invocation, and what to do if Node isn't available;
  - refreshing in Obsidian: nothing to do when step 5 works; otherwise the `obsidian command` fallback.
- Install: a line in the README on copying or linking `skill/canvas-map` into `~/.claude/skills/`.
- Trial: a fresh agent with only the skill gets four prompts: a new map from a topic, a map from an existing note's headings, adding a branch to the `test/fixtures/sample.canvas` map, and converting a hand-drawn canvas. Record the transcripts' failures and fix the skill text, not the tool, unless the tool is at fault.

### Step 7. Docs and release

- `docs/development.md`: `src/cli/`, `src/core/pipeline.ts` and `estimate.ts` in the Layout section; `npm run build:cli` in Commands; the new e2e checks.
- `README.md`: an "Agents and scripts" section with the commands and the skill.
- If D2 is npm: a `package.json` `bin` and `files` setup for a separate `canvas-map-cli` package, built from `dist/cli/`. The root package stays `private`. Publish by hand the first time, then from the `Release` workflow next to the plugin release.
- Set the proposal's status to "implemented" and link it to this plan.

## 3. Risks

- **Estimate accuracy across themes and fonts.** Users' fonts differ from the calibration vault. Step 5 is what makes this safe. Without it, keep the estimates on the generous side.
- **External file changes to an open canvas.** If Obsidian's canvas overwrites the tool's write from its in-memory state (on its own next save, say), the agent's change is lost. Test this early in step 5. If it happens, the skill must tell the agent to close the canvas first, or to use the `obsidian` CLI.
- **Drift between plugin and tool.** Step 1's shared `commit` and step 3's equivalence test are the guard. Any new styling or layout step must go into `commit`, not into `Plugin.change`.
- **The `estimated` flag in files without the plugin.** It is a namespaced `mindmap` key, so other viewers ignore it, which is harmless.

## 4. Proof

- `npm run check` passes with the new pipeline, estimate, CLI and equivalence tests.
- `node scripts/e2e/run.mjs` passes, including the re-fit-on-open checks.
- A map made by `mindmap create` opens in Obsidian with no issues notice, its layout matches a pasted copy of the same outline once re-fitted, and viewed without the plugin (with the plugin disabled) it shows a coloured tree.
- The skill trial: all four prompts produce valid maps (`validate` exits 0) with no hand-written coordinates.

## 5. As built

Added after the work, 2026-12-07. The decisions in section 1 were all taken as recommended. Where the work differs from the plan:

- **Estimates** use a table of character widths rather than one average, which couldn't stay within 25% for both narrow and wide text. `add` and `relayout` also re-estimate nodes whose font or border changed with the theme or their depth, and `convert` estimates every text node.
- **Calibration** is its own mode, `node scripts/e2e/run.mjs --calibrate`, and runs no other checks.
- **Re-fit on open** wraps `canvas.setData`, which runs on opening a canvas and on an outside change to its file, and not on undo. So a map the tool changes while it is open is fitted too, and an undone fit stays undone. It uses its own pass rather than `refitSoon`, because most nodes of a large map have to be rendered before they can be measured.
- **Auto-fit was wrong in the plugin** before this work: Obsidian pads a node's text by more the taller the node is, so fitted heights varied and a tall node lost its last lines. Fixed in `measure.ts`; see `spike-findings.md`.
- **The skill** only runs `npx` after checking that the npm package is this repository's, because the name is unclaimed until it is published.
- **npm** has not been published to. The `Release` workflow publishes only when the repository has an `NPM_TOKEN` secret.

### Skill trial

A fresh agent with only the skill was given the four prompts. `test/fixtures/sample.canvas` isn't a mind map (it has a group, so `convert` refuses it), so adding a branch was tried on a copy of `spike.canvas`, and `sample.canvas` was given as a fifth prompt. All four maps passed `validate`, with no hand-written canvas JSON, and `sample.canvas` was left unchanged.

Gaps it reported, now covered in the skill: what to offer when `convert` refuses; that `add` and `convert` move and recolour existing nodes; whether `convert` replaces the file; where to put a new map; reading multi-line text in `outline`; and a vault without the plugin. Two messages from the tool were also fixed: the reason given for refusing a canvas with a group, and the suggestion to `convert` a canvas without saying it must be a set of trees.

A map opened without the plugin shows a coloured tree, but the smallest nodes cut off the end of their text, because Obsidian draws it at 16 px and the `classic` theme sizes them for 14 px. Maps the plugin fits itself do the same, so this was left as it is.
