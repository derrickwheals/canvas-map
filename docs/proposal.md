# Canvas Mindmap: proposal

An Obsidian plugin that turns an ordinary `.canvas` file into a MindNode-style mind map: keyboard-first editing (Tab for a child, Enter for a sibling), automatic tree layout, and styling by level and by branch. The file stays a valid JSON Canvas 1.0 document that other apps can still open.

## 1. Guiding principles

1. **The canvas file is the source of truth.** No sidecar files. The mind map structure comes from the nodes and edges that are already in the file, plus a small namespaced block of extra data.
2. **Degrade gracefully.** A mind map opened in another JSON Canvas viewer, or in Obsidian without the plugin, should still look like a reasonable, coloured tree. Plugin-only features (rich styles, folding) add to that. Nothing depends on them.
3. **Opt-in per canvas.** The plugin changes keyboard behaviour and moves nodes only in canvases marked as mind maps, so ordinary canvases behave as before.
4. **Pure core, thin adapter.** All tree logic, layout and style resolution is plain TypeScript working on `CanvasData` JSON. It can be unit-tested without Obsidian. A thin adapter is the only code that touches Obsidian's undocumented canvas internals.

## 2. Data model

### 2.1 Deriving the tree from JSON Canvas

JSON Canvas has no notion of hierarchy, so the tree is defined by edges:

- A **tree edge** is an edge whose `fromNode` is the parent and whose `toNode` is the child. Each node has at most one incoming tree edge.
- A **root** is a node with no incoming tree edge and at least one outgoing tree edge, or a node explicitly marked as a root.
- Any other edge is a **relation** (a cross-link). It is drawn as usual but ignored by layout and navigation.
- One canvas can hold several roots, and so several mind maps. Each tree is laid out on its own and anchored at its root's position.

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

- **Top-level `mindmap`:** marks the canvas as a mind map and holds the theme, the layout mode and the style rules.
- **Node `mindmap`:** sibling `order`, `side` (left or right in balanced layout), `collapsed`, an optional `style` override, and `pinned` for a manual position.
- **Edge `mindmap.tree`:** tells tree edges apart from relations unambiguously. If it's missing, the plugin infers it once with the rules in 2.1 and then writes it.

### 2.3 Portable fallback ("baking")

After each change the plugin also writes the resolved style into the spec's own `color` fields on nodes and edges, using a preset where one is close enough or hex otherwise. Other viewers then show branch colours even though they ignore everything else. Tree edges are written with `fromSide`/`toSide` set and `toEnd: "none"`, so they look like mind-map branches rather than flowchart arrows.

## 3. Architecture

```
src/
  core/                 # pure TS, no Obsidian imports, fully unit-tested
    model.ts            # CanvasData -> Forest (trees, parent/children maps, depth, branch)
    ops.ts              # addChild, addSibling, delete, promote, demote, reorder, reparent, toggleCollapse
    layout/
      tidy.ts           # variable-size tidy tree (van der Ploeg / Reingold-Tilford variant)
      modes.ts          # right, left, balanced (both sides), down (org chart)
    style/
      resolve.ts        # cascade: theme -> depth rules -> branch rules -> node override
      themes.ts         # built-in themes and palettes
      bake.ts           # resolved style -> JSON Canvas color fields
    diff.ts             # old CanvasData + new CanvasData -> minimal patch (moved/added/removed)
  adapter/              # the only code that touches Obsidian canvas internals
    canvas-bridge.ts    # find the active canvas, read data, apply patch, select, start editing, history
    keyboard.ts         # keydown interception on the canvas container
    dom-decorator.ts    # adds data-mm-* attributes and classes to node/edge elements
  ui/
    settings-tab.ts     # key bindings, default theme, layout spacing
    style-panel.ts      # per-canvas theme and rule editor (side view)
    mobile-toolbar.ts   # child/sibling/delete buttons for touch devices
  main.ts
```

Every user action runs the same loop: **read** the canvas data, apply a **pure operation**, run **layout**, resolve **styles**, **diff** against the current state, **apply the patch** through the bridge as one undo step, then **focus** the right node. Because everything up to the patch is pure, most bugs can be reproduced as a JSON fixture and a test.

### 3.1 Obsidian canvas integration

Obsidian has no public canvas editing API. Existing plugins (Canvas Mindmap, Advanced Canvas) reach the internal `Canvas` object through `view.canvas` and patch it with `monkey-around`. The bridge wraps exactly the surface we need:

| Need | Internal surface, to confirm in the spike |
|---|---|
| Read state | `canvas.getData()` |
| Create a node or edge | `canvas.createTextNode(...)`, or `importData` with new entries |
| Move or resize | `node.moveAndResize(...)` |
| Selection and editing | `canvas.selectOnly(node)`, `node.startEditing()` |
| Undo grouping | `canvas.history` / `pushHistory`, so one Tab is one undo step |
| Persist | `canvas.requestSave()` |
| React to change | patch `canvas.requestSave` or the node change hooks, then re-decorate |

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
| Delete/Backspace | Delete the node. Children are re-attached to the parent (Shift+Delete removes the whole subtree; configurable) |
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

### 4.4 Outline bridge (later phase)

- Pasting a Markdown bulleted list onto a selected node creates the subtree.
- Commands copy a subtree as a Markdown outline and export the map to a note. Brainstorming in a list and in the map then become the same activity.

## 5. Automatic layout

- **Algorithm:** a tidy tree that handles variable node sizes (van der Ploeg's non-layered tidy tree). Parents are centred on their children and subtrees never overlap. It runs in linear time, which is fine for maps with thousands of nodes.
- **Modes:** `right` (classic), `balanced` (MindNode's default: first-level branches alternate or are weighed by subtree height, and each node's `side` is kept so they don't flip), `left`, `down`.
- **Node sizing:** text nodes auto-fit their content by measuring the rendered DOM, with a maximum width so long text wraps. Size changes after editing trigger a re-layout.
- **Spacing:** horizontal gap per level and vertical gap between siblings, both set in settings. They can be overridden per canvas.
- **Edge sides:** for tree edges, `fromSide` and `toSide` are recomputed from the side each branch is on.
- **Scope:** only the affected tree is re-laid out, and the root stays where it is so the map doesn't jump. Transitions are animated with CSS `transform` (a nice-to-have).
- **Folding:** collapsed descendants stay in the file and are hidden with a CSS class. Layout skips them and a badge on the parent shows the hidden count. Other viewers just see the whole tree, which is the right failure mode.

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
- **Converting an existing canvas:** a "Make mind map from selection" command picks the root, infers the tree and lays it out once.
- **Undo:** each operation is one history entry, layout moves included.
- **External edits and sync:** when the file changes on disk, re-derive the tree. Never rewrite unless the user acts.
- **Performance:** batch DOM writes and re-decorate only changed nodes. Test with a map of about 2,000 nodes.
- **Mobile:** there is no Tab key on iOS, so the toolbar (child, sibling, delete, fold) shows when a mind-map node is selected.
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

## 10. Open questions

1. When a node is deleted, should its children be re-attached to the parent (safer) or removed with it (MindNode's behaviour)?
2. Should the default layout be `balanced` (like MindNode) or `right` (easier to read in a narrow pane)?
3. Should one canvas be able to mix mind-map trees and free-form content, or should mind-map mode take over the whole canvas?
4. How far should we go for other viewers: bake colours only, or also write a CSS snippet export?
