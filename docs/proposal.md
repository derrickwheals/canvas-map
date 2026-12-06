# Canvas Map: proposal

An Obsidian plugin that turns an ordinary `.canvas` file into a MindNode-style mind map: keyboard-first editing (Tab for a child, Enter for a sibling), automatic tree layout, and styling by level and by branch. The file stays a valid JSON Canvas 1.0 document that other apps can still open.

## 1. Guiding principles

1. **The canvas file is the source of truth.** No sidecar files. The mind map structure comes from the nodes and edges that are already in the file, plus a small namespaced block of extra data.
2. **Degrade gracefully.** A mind map opened in another JSON Canvas viewer, or in Obsidian without the plugin, should still look like a reasonable, coloured tree. Plugin-only features (rich styles, folding) add to that. Nothing depends on them.
3. **Mind-map canvases are dedicated.** A canvas is either a mind map or an ordinary canvas, never a mix. The plugin changes keyboard behaviour and moves nodes only in canvases marked as mind maps, and ordinary canvases behave exactly as before. In a mind-map canvas, every node belongs to a tree (see 2.1).
4. **Pure core, thin adapter.** All tree logic, layout and style resolution is plain TypeScript working on `CanvasData` JSON. It can be unit-tested without Obsidian. A thin adapter is the only code that touches Obsidian's undocumented canvas internals.

## 2. Data model

### 2.1 Deriving the tree from JSON Canvas

JSON Canvas has no notion of hierarchy, so the tree is defined by edges:

- A **tree edge** is an edge whose `fromNode` is the parent and whose `toNode` is the child. Each node has at most one incoming tree edge.
- A **root** is any node in the tree with no incoming tree edge. That covers a node with outgoing tree edges, a node explicitly marked as a root (which never gets a parent), a single node with no edges, and a node whose only edges are relations, so every node can grow with Tab.
- Any other edge is a **relation** (a cross-link). It is drawn as usual but ignored by layout and navigation.
- One canvas can hold several roots, and so several mind maps. Each tree is laid out on its own and anchored at its root's position.
- No free-form content in a mind-map canvas. A node with no edges at all is a new single-node tree (its own root), so it can grow with Tab. Groups aren't created or laid out in version 1. If a mind-map canvas is opened and contains a group, the plugin shows a notice and leaves the group untouched rather than guessing. Edges to and from groups are relations.

Sibling order is stored explicitly. Without that, order would fall back to sorting by `y` (or `x` in a downward layout), which is what a plain canvas implies.

### 2.2 Plugin data (namespaced extensions)

The spec doesn't forbid extra keys, and Obsidian has been observed to keep unknown properties when it saves (Advanced Canvas relies on this). **This must be verified in the first spike.** All plugin data lives under one `mindmap` key so it's easy to spot and strip:

```json
{
  "mindmap": {
    "version": 1,
    "theme": "mindnode-classic",
    "layout": "balanced",
    "styleRules": [
      { "match": { "depth": 0 }, "style": { "shape": "pill", "fontSize": 22, "fontWeight": 700 } },
      { "match": { "depth": 1 }, "style": { "fill": "branch", "fontSize": 16 } },
      { "match": { "depth": [2, null] }, "style": { "shape": "underline" } },
      { "match": { "branchOf": "n-research" }, "style": { "color": "#7C5CFF" } }
    ]
  },
  "nodes": [
    { "id": "n-root", "type": "text", "text": "Project", "x": 0, "y": 0, "width": 180, "height": 60, "color": "5",
      "mindmap": { "role": "root" } },
    { "id": "n-research", "type": "text", "text": "Research", "x": 260, "y": -80, "width": 140, "height": 40, "color": "6",
      "mindmap": { "order": 0, "side": "right", "collapsed": false } }
  ],
  "edges": [
    { "id": "e1", "fromNode": "n-root", "fromSide": "right", "toNode": "n-research", "toSide": "left", "toEnd": "none", "color": "6",
      "mindmap": { "tree": true } }
  ]
}
```

- **Top-level `mindmap`:** marks the canvas as a mind map and holds the theme, the layout mode, optional `spacing` overrides (`levelGap`, `siblingGap`) and the style rules.
- **Node `mindmap`:** sibling `order`, `side` (left or right in balanced layout), `collapsed`, an optional `style` override, `pinned` for a manual position and, on a root only, `layout` to override the canvas's layout for that tree.
- **Edge `mindmap.tree`:** tells tree edges apart from relations unambiguously. If it's missing, the plugin infers it once with the rules in 2.1 and then writes it.

### 2.3 Portable fallback ("baking")

After each change the plugin also writes the resolved style into the spec's own `color` fields on nodes and edges, using a preset where one is close enough or hex otherwise. When the canvas is opened without the plugin, whether in Obsidian with the plugin disabled or in another JSON Canvas viewer, it falls back to these baked colours. Shapes, font sizes and edge widths are plugin-only and simply disappear. This is the agreed level of support for viewing without the plugin; no CSS snippet export is planned. Tree edges are written with `fromSide`/`toSide` set and `toEnd: "none"`, so they look like mind-map branches rather than flowchart arrows.

## 3. Architecture

```
src/
  core/                 # pure TS, no Obsidian imports, fully unit-tested
    model.ts            # CanvasData -> Forest (trees, parent/children maps, depth, branch)
    ops.ts              # addChild, addSibling, delete, promote, demote, reorder, reparent, toggleCollapse
    layout/
      tidy.ts           # variable-size, non-layered tidy tree (contours include each parent's edge fan)
      modes.ts          # right, left, balanced (both sides), down (org chart); registry by name
      index.ts          # layoutCanvas: sizes, pinned anchors, folded subtrees, edge sides
    style/
      resolve.ts        # cascade: theme -> depth rules -> branch rules -> node override
      themes.ts         # built-in themes and palettes
      bake.ts           # resolved style -> JSON Canvas color fields
    diff.ts             # old CanvasData + new CanvasData -> minimal patch (moved/added/removed)
    keymap.ts           # actions, default bindings, parsing and matching key combos
    navigate.ts         # arrow-key navigation, with last-visited child memory
    actions.ts          # action + data + selected node -> new data, focus, start editing?
    drop.ts             # drop target under the pointer; drop -> reparent, reorder or pin; drawn edges
  adapter/              # the only code that touches Obsidian canvas internals
    canvas-bridge.ts    # find the active canvas, read data, apply patch, select, start editing, history
    controller.ts       # one action: read, measure, run, diff, apply as one undo step, focus
    keyboard.ts         # keydown interception (keymap scopes, window fallback)
    measure.ts          # fit text nodes to their rendered text, with a cache by text
    auto-layout.ts      # after editing ends: re-fit and re-lay out the tree, joining the last undo step
    dom-decorator.ts    # adds data-mm-* attributes and classes to node/edge elements
    drag.ts             # follows Obsidian's drags: drop-target highlight, drops, hand-drawn edges
  ui/
    settings-tab.ts     # key bindings, default layout, spacing, auto-fit
    layout-picker.ts    # the "Change layout" picker
    style-panel.ts      # per-canvas theme and rule editor (side view)
    mobile-toolbar.ts   # child/sibling/delete buttons for touch devices
  main.ts
```

Every user action runs the same loop: **read** the canvas data, apply a **pure operation**, run **layout**, resolve **styles**, **diff** against the current state, **apply the patch** through the bridge as one undo step, then **focus** the right node. Because everything up to the patch is pure, most bugs can be reproduced as a JSON fixture and a test.

### 3.1 Obsidian canvas integration

Obsidian has no public canvas editing API. Existing plugins (Canvas Mindmap, Advanced Canvas) reach the internal `Canvas` object through `view.canvas` and patch it with `monkey-around`. The bridge wraps exactly the surface we need:

Confirmed in the phase 0 spike on Obsidian 1.15.1 and in phases 2 to 4 on 1.16.0 (see `docs/spike-findings.md`):

| Need | Internal surface |
|---|---|
| Read state | `canvas.getData()`. Extension keys are in `node.unknownData` / `edge.unknownData`, and top-level ones in `canvas.data`. |
| Apply a patch (create, move, restyle) | `canvas.importData({ nodes, edges }, false)`: upserts by id and leaves everything else alone |
| Remove | `canvas.removeNode(node)` / `canvas.removeEdge(edge)` |
| Selection and editing | `canvas.selectOnly(node)`, `node.startEditing()` (deferred one tick, and retried until the node has rendered), `node.blur()` to end editing |
| Undo grouping | `canvas.requestSave()` then `canvas.requestPushHistory.run()`, which records the debounced push at once. **Never** call `pushHistory` as well, because that records a duplicate step. Text committed from the editor is recorded first, as its own step. |
| Persist | `canvas.requestSave()` |
| Measure a text node | `node.child.previewMode.renderer.previewEl`: with its height set to 1px, `scrollHeight` is the text's height (Obsidian's own double-click-to-fit does this). Clear the sizer's pinned `min-height` while measuring. After a resize through `importData`, call `renderer.onResize()` a frame later, or the text keeps its old-width heights and scrolls. |
| Notice the end of editing | `setIsEditing(false)` on the nodes' shared prototype. The rendered text catches up one animation frame later. |
| Amend the last undo step | When nothing is waiting to be recorded, replace `canvas.history.data[current]` after `requestSave()` and `requestPushHistory.cancel()`. |
| Keyboard | A catch-all handler at the front of `app.scope` and of each canvas view's `scope`, so it runs before Obsidian's hotkeys (F2 renames the file) and the canvas's own arrow keys. A capture-phase `keydown` on `window` as a fallback. Keys typed while editing arrive as untrusted events forwarded from the editor, so don't filter on `isTrusted`. |
| React to change | Wrap `requestSave` and `applyHistory` (undo and redo save through the view, not the canvas) on the canvases' shared prototype, then re-decorate in the next frame. `updateSelection` is the funnel for every selection change. |
| Top-level data | Replace `canvas.data` rather than changing it in place: once a step is recorded or undone, `canvas.data` *is* that history entry. |
| Edge drawing | `edge.updatePath()` draws `lineGroupEl`'s `canvas-display-path` and `canvas-interaction-path` from `edge.bezier` (`from`, `to`, `cp1`, `cp2`, `path`). Wrapping it on the edges' prototype lets the curve be swapped for a straight or elbow line. |

Keep this file small and typed with our own interfaces, so an Obsidian update breaks one module, not the whole plugin. Pin a minimum Obsidian version and run a smoke test on each new release.

## 4. Interaction design

The plugin listens for keydown on the canvas container during the capture phase. It acts only when the canvas is a mind map and a single node is selected. Anything it doesn't handle passes through to Obsidian.

### 4.1 Node selected, not editing

| Key | Action |
|---|---|
| Tab | New child, laid out, selected and in edit mode |
| Enter | New sibling below (on the root, a new child) |
| Shift+Enter | New sibling above |
| Shift+Tab | Promote: become a sibling of the parent |
| Space or F2 | Edit text (replaces Obsidian's Enter-to-edit, which Enter now overrides) |
| Arrow keys | Navigate. Towards the root goes to the parent, away from the root goes to the first or last-visited child, and up/down go to the previous/next sibling. Direction follows the side the branch is on. |
| Cmd/Ctrl+↑/↓ | Move the node up or down among its siblings |
| Cmd/Ctrl+. | Fold or unfold the subtree |
| Delete/Backspace | Delete the node and its whole subtree, as one undo step. The parent (or previous sibling) is selected next. |
| Cmd/Ctrl+D | Duplicate the subtree |
| Cmd/Ctrl+Shift+L | Re-run layout |

### 4.2 Editing text (MindNode-style)

| Key | Action |
|---|---|
| Enter | Save and create a sibling, so you can keep typing a list without leaving the keyboard |
| Tab | Save and create a child |
| Shift+Enter | New line inside the node |
| Esc | Save and return to the node being selected |

All bindings can be changed in settings. Each one is also registered as an Obsidian command, so hotkeys and the command palette work, and the mobile toolbar uses them.

### 4.3 Mouse and drag

- Drag a node onto another node to **reparent** it, with a drop-target highlight. Drop between siblings to **reorder**.
- Drag a subtree well away from the tree to **pin** it (manual position, `mindmap.pinned`). Layout then works around it, and a command un-pins it.
- Edges the user draws by hand stay **relations** unless Alt is held, which makes a tree edge (reparent).

### 4.4 Outline bridge

- Pasting a Markdown bulleted list onto a selected node creates the subtree.
- Commands copy a subtree as a Markdown outline and export the map to a note. Brainstorming in a list and in the map then become the same activity.

Decided while building phase 5:

- A paste is taken as an outline only when every line is a bullet (`-`, `*`, `+`, `1.` or `1)`) or is indented under one, which continues that item's text on a new line. Anything else, and any paste into text being edited, is left to Obsidian. The items are appended as the node's last children, as one undo step, and the first one is selected.
- A "Paste Markdown outline under selected node" command does the same from the clipboard, for the command palette and the mobile toolbar.
- Copy and export write tab-indented `- ` bullets, folded parts included. File nodes are written as `[[path]]`, link nodes as their URL and groups as their label. Export writes every tree to a new note named after the canvas, next to it.
- Pasted nodes are fitted to their text once they render. Nodes off screen aren't rendered, so they keep the default size until they are next edited or the tree is re-laid out while they're visible.
- Dragging follows Obsidian's own drag (`handleDragWithPan`, wrapped on the canvases' prototype), so the drag itself is unchanged and the plugin only adds to it. While one tree node is dragged, the node under the pointer is highlighted with where the drop would go. The middle of a node means "make it the last child", and the leading or trailing quarter along the siblings' axis (top and bottom, or left and right in the `down` layout) means "put it before or after". All of a root means "child", on the side of the root the pointer is on. Nodes in the dragged subtree and folded-away nodes are never targets.
- A drop with no target pins the node where it lands if it moved at least 40 units and ended up clear of the rest of its tree. Otherwise layout puts it back. A pinned node stays pinned wherever it is dropped in space, and dropping it onto a node unpins it. A dragged root just moves, and its tree follows it.
- Obsidian has saved the drag but not yet recorded its undo step when the drop is handled, so the reparent, pin or relayout amends that step: one undo reverses the drag and its result together. A drag with Obsidian's duplicate modifier (Alt on macOS, Ctrl elsewhere) copies nodes and is left alone. So are resizes, which also mark the node as dragging but change its size.
- An edge drawn between two existing nodes is marked a relation (`mindmap.tree: false`), so it never becomes a tree edge by inference. With Alt held as it is dropped, it is removed instead and the target moves under the source, with its subtree, unless that would make a cycle, in which case it stays a relation. An edge dropped in empty space, where Obsidian offers to create a card, is left to inference, which makes the new card a child of the source.
- The plugin is published as **Canvas Map** (id `canvas-map`): `canvas-mindmap` and "Canvas Mindmap" belong to the existing plugin. It is MIT-licensed. Releases are built by a GitHub Actions workflow from a tag that matches `manifest.json`'s version, and `npm version` keeps `manifest.json` and `versions.json` in step.
- Layout changes are animated FLIP-style: the canvas moves straight to the new positions, so the file, undo history and hit testing never see an in-between state, and each moved node is then drawn from its old place with an additive CSS `transform` that eases to nothing over 220 ms. Edges are redrawn at once, so the edges of moving nodes fade in rather than trail behind. Every change the plugin applies is animated (actions, refits, layout and style changes); Obsidian's own undo and redo are not. It is off when the system asks for reduced motion, when more than 400 nodes move, or when the "Animate layout changes" setting is off.

## 5. Automatic layout

- **Algorithm:** a tidy tree that handles variable node sizes (van der Ploeg's non-layered tidy tree). Parents are centred on their children and subtrees never overlap. It runs in linear time, which is fine for maps with thousands of nodes.
- **Modes:** `balanced` is the **default** (as in MindNode): first-level branches are split between left and right, weighed by subtree height, and each node keeps its `side` so branches don't flip as the map grows. Supporting several layouts is a requirement, not an extra. Version 1 ships `balanced`, `right`, `left` and `down` (org chart), and later modes can be added, such as `up`, a timeline, or a compact list-like outline layout.
- **Pluggable layouts:** each mode implements one interface, `layout(tree, sizes, options) -> positions + edge sides`, registered by name. Adding a mode doesn't touch the rest of the code.
- **Choosing a layout:** a plugin setting holds the default for new maps (`balanced` out of the box). `mindmap.layout` on the canvas overrides it for one file, and a per-root override (`mindmap.layout` on the root node) allows two trees in one canvas to differ. A "Change layout" command and a picker in the style panel switch modes, and the change is one undo step. Switching away from `balanced` keeps the stored `side` values, so switching back restores the original arrangement.
- **Node sizing:** text nodes auto-fit their content by measuring the rendered DOM, with a maximum width so long text wraps. Size changes after editing trigger a re-layout. The refit runs a frame after editing ends and joins the latest undo step, so one undo reverses an edit together with its refit. Auto-fit can be turned off in settings.
- **Spacing:** horizontal gap per level and vertical gap between siblings, both set in settings. They can be overridden per canvas.
- **Edge sides:** for tree edges, `fromSide` and `toSide` are recomputed from the side each branch is on.
- **Scope:** only the affected tree is re-laid out, and the root stays where it is so the map doesn't jump. Transitions are animated with CSS `transform` (a nice-to-have).
- **Pinning:** a pinned node keeps its position, and its subtree is laid out from it in its branch's direction. Its siblings close up as if it weren't there; layout doesn't steer the rest of the tree around it. A root always keeps its position, so it can't be pinned.
- **Folding:** collapsed descendants stay in the file and are hidden with a CSS class. Layout skips them and a badge on the parent shows the hidden count. Other viewers just see the whole tree, which is the right failure mode. Hidden descendants keep moving with their folded parent, so unfolding puts them back where they were relative to it. Edges that touch a hidden node are hidden too, relations included. The badge sits on the side the children grow from and counts every descendant hidden, not just the children.

## 6. Styling

### 6.1 What it can do

JSON Canvas itself can only store a `color` per node and edge. Everything else is done in two layers:

1. **Portable layer:** resolved colours are baked into `color` (section 2.3).
2. **Rich layer (Obsidian only):** the DOM decorator tags each node element with
   - `data-mm-depth="0..n"`
   - `data-mm-role="root | main | sub | leaf"`
   - `data-mm-branch="<id of the first-level ancestor>"`
   - `data-mm-collapsed`

   It also sets CSS custom properties resolved for that node (`--mm-fill`, `--mm-stroke`, `--mm-font-size`, `--mm-font-weight`, `--mm-radius`, `--mm-edge-width`). One stylesheet then turns those into the visible look. Edge SVG paths get the same tags, so branch lines can be thicker near the root and change colour by branch.

### 6.2 Style rules and the cascade

A style is resolved for each node through a CSS-like cascade, where later layers win:

1. **Theme defaults:** a theme is a palette plus a default style for each role.
2. **Depth rules:** `{ depth: 1 }`, or ranges such as `{ depth: [2, null] }`.
3. **Branch rules:** `{ branchOf: <nodeId> }` applies to that node and its whole subtree. This is how you give one hierarchy its own look.
4. **Node override:** `node.mindmap.style`.

Decided while building phase 4:

- A branch rule that sets a concrete `color` starts a new branch colour at the node it names. That node takes the colour, and its descendants take it wherever their style says `"branch"`, tinted by their distance from that node. Every other property of a branch rule applies to the whole subtree as written.
- Colours set by hand with Obsidian's colour picker are kept. Before each change, a tree node or edge whose `color` differs from what baking would write has that colour adopted as the node's own override (`style.color`, `style.fill` or `style.edgeColor`). A colour removed by hand isn't adopted: baking puts it back. Converting a canvas keeps its colours the same way.
- The theme is written into the file the first time a map is styled, so changing the default theme in settings never restyles existing maps.

**Branch colouring** is a theme option. Each first-level branch takes the next colour from the palette and passes it down, with lighter tints at deeper levels. This is MindNode's signature look and costs nothing to configure.

Style properties for version 1: `color`/`fill` (with `"branch"` meaning "inherit the branch colour"), `textColor`, `shape` (`rect | rounded | pill | underline | none`), `borderWidth`, `fontSize`, `fontWeight`, `edgeWidth`, `edgeColor`, `edgeStyle` (`curve | straight | elbow`). Tapered branches like MindNode's would need a custom SVG overlay instead of Obsidian's edge paths, so they're a stretch goal.

### 6.3 Where styles live

- **Built-in themes** ship with the plugin (Classic, Minimal, Dark Ink, High Contrast).
- **User themes** live in plugin settings and can be reused across canvases.
- **Per-canvas** `mindmap.theme` and `mindmap.styleRules` live in the file, so a shared canvas carries its look with it.
- A **style panel** (side view) edits rules for the selected node's level or branch, e.g. "apply to all nodes at this level" or "apply to this branch". Power users can still write a CSS snippet against the `data-mm-*` attributes.

## 7. Edge cases to design for

- **Non-text nodes** (file, link, group) can be tree nodes. They get layout and borders, but Tab/Enter always create text nodes.
- **Groups** are ignored by layout in version 1. A group that wraps a subtree could be resized to fit it later.
- **Cycles or several parents** in hand-drawn edges: the first tree edge wins and the rest are downgraded to relations, with a notice.
- **Creating and converting:** "New mind map" creates a fresh mind-map canvas with a root node. "Convert canvas to mind map" works only when the whole canvas is already a tree, or several trees. If anything doesn't fit, it offers "Copy selection into a new mind map" instead. That command picks the root, infers the tree, lays it out once and leaves the original canvas untouched, so content is never mixed.
- **Undo:** each operation is one history entry, layout moves included.
- **External edits and sync:** when the file changes on disk, re-derive the tree. Never rewrite unless the user acts.
- **Performance:** batch DOM writes and re-decorate only changed nodes. Test with a map of about 2,000 nodes.
- **Mobile:** there is no Tab key on iOS, so the toolbar (child, sibling, delete, fold) shows when a mind-map node is selected. Built in phase 5 with six buttons: add child, add sibling, edit, move up a level (promote), fold and delete. Each runs the same action as its key, so it is one undo step. A setting shows it on phones and tablets (the default), always, or never. It sits at the bottom of the canvas and keeps taps from reaching the canvas, so pressing a button doesn't clear the selection or end editing.
- **Other plugins:** Advanced Canvas and Canvas Mindmap patch the same internals. Detect them and warn, or test them together.

## 8. Prior art, and build vs. contribute

- **Canvas Mindmap** (Quorafind) already has Tab and Enter node creation on canvases. It is light on layout and styling.
- **Advanced Canvas** has node styling attributes, stores extra properties in the canvas JSON, and has a well-trodden internal-API layer worth studying.
- **Enhancing Mindmap / Markmap** do Markdown-based mind maps, not canvas.

Recommendation: build a new plugin around the pure core described here. Layout, the styling cascade and the data model are the parts that make it MindNode-like, and they don't exist elsewhere. Read the source of both canvas plugins before writing the adapter, so we copy patterns that are already proven against Obsidian updates.

## 9. Delivery plan

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Spike** (1–2 days) | Prove the risky assumptions: unknown `mindmap` keys survive a save; keydown can be intercepted before Obsidian's handling; we can create a node and edge, select it and enter edit mode; operations can be grouped into one undo step | A throwaway plugin where Tab makes a child on one canvas |
| **1. Core** | `model`, `ops`, `diff`, test fixtures from `sample.canvas` and hand-built trees | Unit tests for every operation, including cycle and orphan handling |
| **2. Keyboard editing** | Bridge, keyboard map, navigation, commands, settings for bindings | Building a 3-level map entirely from the keyboard |
| **3. Layout** | Tidy tree, the four modes, auto-sizing, pinning | No overlaps on 500 random trees (property test). The root doesn't move. |
| **4. Styling** | Cascade, themes, branch colouring, DOM decorator, baking, style panel | Level and branch rules visible in Obsidian, and colours visible in a plain JSON Canvas viewer |
| **5. Polish** | Folding, drag to reparent and reorder, outline paste/export, mobile toolbar, animation | Community plugin submission checklist |

Stack: TypeScript, the official Obsidian sample-plugin esbuild template, `monkey-around` for patching, and Vitest for the core (which has no Obsidian imports, so tests run in Node).

## 10. Decisions

Settled on 2026-12-06:

1. **Deleting a node deletes its whole subtree,** as one undo step (section 4.1).
2. **The default layout is `balanced`,** and supporting several layouts is a requirement: pluggable modes, chosen per plugin, per canvas and per tree (section 5).
3. **Mind maps and free-form content are not mixed.** A mind-map canvas holds only trees; ordinary canvases are untouched (sections 1, 2.1 and 7).
4. **Viewing without the plugin uses the baked colours.** No other fallback, such as a CSS snippet export, is planned (section 2.3).
