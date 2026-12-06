# Agent tooling: proposal

Status: implemented, following [the implementation plan](agent-tooling-plan.md), which records the decisions taken on section 4 and what changed along the way. The tool is in `src/cli/`, the skill in `skill/`, and the npm package is not published yet. Written 2026-12-06.

A command-line tool and a matching skill that let an AI agent create, read and extend Canvas Mindmap canvases, producing files the plugin opens as proper mind maps rather than flat canvases.

## 1. Problem

Agents can already write `.canvas` files (for example with a JSON Canvas skill), but what they produce is an ordinary canvas. A correct Canvas Mindmap file also needs:

- the top-level `mindmap` block (version, theme, layout);
- `mindmap.tree` on every tree edge, with `fromSide`/`toSide` set and `toEnd: "none"`;
- sibling `order` and, in balanced layout, `side` on each node;
- a tidy-tree layout with no overlaps;
- baked `color` fields so the map still reads without the plugin (proposal 2.3).

Writing all of this by hand as raw JSON is error-prone, and models are poor at choosing coordinates. The result is either a broken map or one that the plugin has to repair with `normalize` on open.

## 2. Key observation

Everything needed already exists in `src/core`, which has no Obsidian imports (enforced by `test/purity.test.ts`):

| Need | Existing function |
|---|---|
| Outline text → tree | `parseOutline` (`core/outline.ts`) |
| Empty mind map | `newMindmap` (`core/ops.ts`) |
| Graft a tree under a node | `pasteOutline` |
| Mark an existing canvas as a mind map | `convertToMindmap` |
| Repair and infer tree edges | `normalize` |
| Positions | `layoutCanvas` (`core/layout/index.ts`) |
| Layout mode | `setLayout` |
| Theme and portable colours | `setTheme`, `restyle`, `bakeColors` (`core/style`) |
| Tree → outline text | `canvasOutline`, `subtreeOutline` |

So the whole pipeline (outline → valid, laid-out, styled `.canvas`) runs headless, with Obsidian closed.

Agents work naturally in nested bullet lists, which they write well, so the outline is the right interface. Exporting back to an outline also gives agents a cheap way to read a map someone else made.

## 3. Proposal

### 3.1 Command-line tool

A small Node script (`scripts/mindmap-cli.ts`), bundled by esbuild into a single file alongside the plugin, so it has no dependencies at run time.

```
mindmap create  --outline <file.md|-> [--layout balanced|right|left|down] [--theme <id>] -o <map.canvas>
mindmap outline <map.canvas> [--node <id>]          # print the map (or a subtree) as a bulleted list, with node ids
mindmap add     <map.canvas> --under <id|text> --outline <file.md|->
mindmap convert <plain.canvas> [--layout …]         # wraps convertToMindmap
mindmap relayout <map.canvas> [--layout …] [--theme …]
mindmap validate <map.canvas>                        # runs normalize; reports issues, non-zero exit if any
```

- Every write goes through the same core sequence as the plugin's controller: operation, then `layoutCanvas`, then `restyle`/`bakeColors`. The output is what the plugin itself would write.
- `outline` can optionally print node ids (for example as a trailing `<!-- id -->` or a `--json` mode) so that `add --under` can address a node exactly. `--under` also accepts text when it uniquely matches one node.
- Writes are atomic (write a temp file, then rename) and preserve unknown keys, as the plugin does.
- Reading `-` means stdin, so an agent can pipe an outline straight in without a temp file.

### 3.2 Skill

A `SKILL.md` (shipped in the repo under `skill/`, installable into `~/.claude/skills/`) that tells an agent:

- when to use it: "make a mind map of …", "map out …", "turn this outline into a canvas", or any edit to a `.canvas` that has a top-level `mindmap` key;
- to write an outline and call the tool, and never to hand-write coordinates or `mindmap` keys;
- to read an existing map with `mindmap outline` before changing it;
- to run `validate` after any change;
- how to refresh the map in a running Obsidian (see 4.1).

### 3.3 Not an MCP server (for now)

An MCP server was considered and rejected for the first version:

- Nothing needs a live connection. Writing the file is enough, and the plugin picks it up when the canvas is opened.
- Driving an open canvas would go through the undocumented internals in `adapter/canvas-bridge.ts` (`importData`, history amendment), the most fragile layer of the plugin, and would only work while Obsidian is running.
- It would wrap the same core functions as the command-line tool, and add a long-running process to install and maintain.

Revisit this only if live, watch-it-happen editing of an open map becomes a real need. If so, the MCP server should still call the command-line tool's functions, not reimplement them.

## 4. Gaps and decisions to make

### 4.1 Text measurement

The core layout uses each node's stored `width`/`height`. In the plugin those come from `adapter/measure.ts`, which needs Obsidian's rendered text. Without Obsidian the tool must estimate sizes from the text length, line breaks and resolved font size (from the style cascade).

Options, not mutually exclusive:

1. **Estimate and accept it.** Good enough for short labels; long or Markdown-heavy text may not fit its box.
2. **Re-lay out in Obsidian afterwards.** The skill runs `obsidian command id=canvas-mindmap:layout-canvas` when the canvas is open. This needs the canvas to be the active view.
3. **Flag and re-fit on open.** The tool writes `mindmap.estimated: true` on nodes it sized. When the plugin opens a canvas with flagged nodes, it measures them, re-lays out once and clears the flag, recorded as its own undo step. This is the most robust option and the recommended one, but it needs a small plugin change.

Decision needed: the default, and whether option 3 goes into the plugin.

### 4.2 Node addressing

Agents need a stable way to say "under this node". Ids are exact but opaque; text is friendly but can be ambiguous. Proposal: accept both, fail with a list of candidates on an ambiguous text match.

### 4.3 Scope of edits

Version 1 covers create, read, add and relayout. Delete, move, reparent and per-node styling are all in `core/ops.ts` and `core/style`, and can be exposed later if agents need them. Keep the first surface small.

### 4.4 Distribution

The bundled command lives in the plugin repo and is built with it. Open question: publish it to npm (`npx canvas-mindmap …`), or have the skill call the copy inside the vault's plugin folder (`.obsidian/plugins/canvas-mindmap/cli.js`). The second needs no install, but only works where the plugin is installed.

## 5. Delivery plan

1. **Tool core:** `create`, `outline`, `validate`, with size estimation. Tests: outline → canvas → outline round-trips to the same text; output passes `normalize` with no issues; output matches what the plugin's controller produces for the same operations (shared fixtures).
2. **Edits:** `add`, `convert`, `relayout`.
3. **Skill:** `SKILL.md` with examples; try it with a fresh agent on three or four realistic prompts.
4. **Optional plugin change:** re-fit estimated nodes on open (4.1, option 3).

## 6. Proof

- Unit tests above pass under `npm run check`.
- A canvas made by the tool opens in Obsidian as a mind map with no `normalize` notice. After any re-fit, its layout matches what the plugin produces when the same outline is pasted (`paste-outline`).
- The same canvas opened without the plugin shows a coloured tree (baked colours).
