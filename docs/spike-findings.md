# Phase 0 spike: findings

Run on 2026-12-06 against Obsidian 1.15.1 (macOS, desktop). The spike plugin is in `spike/` and builds into `test-vault/.obsidian/plugins/canvas-mindmap-spike/`. Every result below was observed in the running app, driven through `obsidian eval` and real key events sent with Chrome DevTools Protocol (`Input.dispatchKeyEvent`). None of it is inferred from reading code.

## Results

| # | Assumption | Result |
|---|---|---|
| 1 | Unknown `mindmap` keys survive Obsidian's own save | **Pass** |
| 2 | Tab/Enter can be intercepted before Obsidian handles them | **Pass** |
| 3 | We can create a node and edge, select the node and enter edit mode | **Pass** |
| 4 | One operation can be one undo step | **Pass**, with one gotcha (below) |

### 1. Extension data persists

- After Obsidian rewrote the file, the top-level `mindmap` object, every node's `mindmap` and every edge's `mindmap` were all still there. Obsidian reformats the file and reorders keys, but keeps them.
- In memory, unknown keys live in `node.unknownData` and `edge.unknownData`. `canvas.data` also keeps the top-level `mindmap` key.
- Nodes and edges created through `importData` with `mindmap` keys are written to disk with those keys.

### 2. Keyboard interception

- A `keydown` listener on `window` in the capture phase receives a real Tab before Obsidian does. `preventDefault()` + `stopImmediatePropagation()` stops Obsidian's own handling: the event never reached a bubble-phase listener on `document`.
- **While a text node is being edited**, keys come from the CodeMirror editor (`.cm-content`). Obsidian forwards them to the main window as **untrusted** events (`isTrusted: false`). Cancelling that forwarded copy is enough: Enter while editing saved the typed text and created a sibling, with no newline added to the text.
- Shift+Enter passes through, and the editor adds a newline as expected.
- Don't filter on `isTrusted`, or every key typed in the editor will be ignored.

### 3. Create, select, edit

- `canvas.importData({ nodes: [...], edges: [...] }, false)` **upserts by id**: existing ids get `setData(...)`, new ids are created, and with `clear = false` everything else is untouched. If `fromSide`/`toSide` are left out of an edge, Obsidian works them out.
- This is what the planned "diff → patch" bridge needs: import only the changed nodes and edges. Removals still need `canvas.removeNode` / `canvas.removeEdge`, or an import with `clear = true`.
- `canvas.nodes.get(id)` returns the live node straight after the import. `canvas.selectOnly(node)` followed by `node.startEditing()` (deferred with `setTimeout(0)`) left the new node selected and in edit mode with keyboard focus. Typing went straight into it.
- `node.blur()` ends editing, keeps the node selected and keeps its text. The plugin can use it to implement Esc itself if needed.

### 4. Undo

- `canvas.requestSave()` is `this.data = this.getData(); this.requestPushHistory(this.data); this.view.requestSave()`. `requestPushHistory` is **debounced**.
- **Gotcha:** calling `canvas.pushHistory(...)` as well records a duplicate entry, so one undo steps back to an identical state and appears to do nothing. With `importData` followed by `requestSave()` only, the add-child operation was exactly one undo step (4→5→4 nodes, 3→4→3 edges).
- History is `canvas.history = { data, current, max: 100 }`, and `canvas.undo()` calls `applyHistory`, which re-imports a full snapshot with `clear = true`.
- Because the push is debounced, several operations in quick succession (for example, add child then layout) will combine into one undo step. That's what we want, but it also means an undo pressed within the debounce window could miss the latest change.
- **Measured in phase 1** (read from the running app's code, 1.15.1): the canvas constructor sets `this.requestPushHistory = debounce(this.pushHistory.bind(this), 250, true)`, so the push happens 250 ms after the last call, and every call restarts the timer. `canvas.undo()` is `history.canUndo() && this.applyHistory(history.undo())`: it does **not** flush a pending push, so Cmd+Z within 250 ms of an operation undoes the step before it. The debouncer exposes `run()` and `cancel()`. Because the core produces a whole operation (layout included) as one patch, the bridge can call `canvas.requestSave()` and then `canvas.requestPushHistory.run()` to record the step at once. Verify in phase 2 that this records exactly one step.

## Confirmed internal surface (Obsidian 1.15.1)

- **Canvas:** `getData`, `setData`, `importData(data, clear)`, `requestSave(pushHistory = true)`, `pushHistory`, `undo`, `redo`, `applyHistory`, `history`, `nodes` (Map), `edges` (Map), `selection` (Set), `selectOnly`, `deselectAll`, `panIntoView`, `zoomToSelection`, `zoomToFit`, `removeNode`, `removeEdge`, `getEdgesForNode`, `onKeydown`, `wrapperEl`, `view.file`.
- **Node:** `id`, `x`, `y`, `width`, `height`, `text`, `color`, `isEditing`, `unknownData`, `nodeEl`, `getData`, `setData`, `moveTo`, `moveAndResize`, `resize`, `startEditing`, `blur`, `setColor`, `getBBox`.
- **Edge:** `from` / `to` (`{ node, side, end }`), `unknownData`, `path`, `lineGroupEl`, `getData`, `setData`, `setColor`, `updatePath`.

## Things the spike surfaced for the real plugin

- **Don't override `Component` methods by accident.** `Plugin` extends `Component`, which already has `addChild`. The spike's first draft named an operation `addChild`, and TypeScript caught it. Overriding it would have broken the plugin's lifecycle. Keep tree operations in the pure core, not as methods on the plugin class.
- **Check which view is active by type.** `getActiveViewOfType(ItemView)` returns the file explorer when it has focus, so test for `getViewType() === "canvas"` explicitly. Only handle keys when a canvas is the active view, so Enter in the file explorer can't create nodes.
- **Detecting a mind-map canvas** by reading the file for the top-level `mindmap` key on `file-open` works. `canvas.data.mindmap` is also available in memory and avoids the file read.

## Found in phase 2 (Obsidian 1.16.0)

Observed while building the real keyboard layer, in the running app, with real key events sent through the DevTools Protocol (`scripts/e2e/run.mjs`).

### Obsidian's keymap runs before a plugin's window listener

- Obsidian's keymap listens for `keydown` on `window` in the capture phase. It registers at startup, so it runs before any listener a plugin adds there. It passes each key to the current scope, then up the scope's `parent` chain to the root scope, `app.scope`.
- When a scope handler claims a key, by returning `false`, the keymap calls `preventDefault()` and `stopPropagation()`. It doesn't call `stopImmediatePropagation()`, so a plugin's window listener still runs, but it sees `defaultPrevented`, and by then Obsidian has already acted.
- Keys claimed before a plugin sees them include **F2**, a global hotkey in `app.scope` that renames the file, and the **arrow keys** (plain and with Shift) bound in the canvas view's own `scope`. The view scope also binds Mod+Z/Shift+Z/Y/A and Shift+1/2. Tab, Enter, Space, Delete/Backspace and Mod+. aren't claimed, which is why the spike's window listener worked for Tab and Enter.
- **What works:** register a catch-all (`scope.register(null, null, fn)`) and move it to the front of the scope's internal `keys` array. Handlers run in order. A catch-all that returns `undefined` lets the key go on to the next handler, and returning `false` claims it. The plugin does this for `app.scope` and for each canvas view's `scope`, and keeps the window listener as a fallback. `app.scope` is the keymap's root scope. Its only handler was a single catch-all that dispatches the hotkeys.
- Which scope is current depends on focus history. After some interactions an empty pushed scope sat above the root, with the view scope not in the chain at all. So intercepting only the view scope isn't enough.
- While a node is being edited, the editor is in an iframe (`.embed-iframe`). The scope chain is the editor's scope, then the root scope. Enter, Tab and Escape aren't claimed there, so they reach the catch-all.

### Editing needs a rendered node

- `node.startEditing()` silently does nothing until the canvas has rendered the node: the markdown child that hosts the editor is created on render. Straight after a canvas file is opened, the first call can come too early, so the bridge retries for up to a second and stops if the selection changes.
- The canvas renders in animation frames. When the window is covered by other windows, macOS reports the page as hidden, Chromium stops the frames, and nothing renders, so `startEditing` never takes effect. This matters only for automation. The e2e run calls `webContents.setBackgroundThrottling(false)` to keep the page rendering, and `Emulation.setFocusEmulationEnabled` because `document.hasFocus()` is false while the window isn't focused. It restores both afterwards.
- After `startEditing`, `isEditing` is true at once, but the editor iframe takes focus about 20 ms later. Text typed in that gap is lost, which matters only to scripts.

### Confirmed

- `requestSave()` followed by `requestPushHistory.run()` records exactly one undo step per operation: add, promote, duplicate and delete each undo with one Cmd+Z. `run()` only fires a pending push, and `history.push` doesn't de-duplicate, so the bridge pushes the committed text first only when the state differs from the latest entry.
- Enter while editing, then Cmd+Z, removes the new sibling and keeps the text that was typed. The text was its own step.
- Edge `setData` rewires `fromNode`/`toNode`, so promote and reparent can go through `importData` without removing the edge.
- `getData()` returns `{ ...canvas.data, nodes, edges }`. To change the top-level `mindmap` key, set `canvas.data.mindmap` and then call `requestSave()`. "Convert canvas to mind map" does this.
- `Plugin` has a `settings?: unknown` member since 1.13. A subclass has to redeclare it with `override` and its own type.
- Pressing Enter on a selected node in an ordinary canvas didn't start editing under CDP even with the plugin disabled. So whether Obsidian has a native Enter-to-edit that the plugin replaces is still unconfirmed.

## Found in phase 3 (Obsidian 1.16.0)

Observed while building layout and auto-fit, in the running app.

### Measuring a text node

- A text node's rendered Markdown is `node.child.previewMode.renderer.previewEl`. Obsidian's own double-click-to-fit (`onResizeDblclick`) sets that element's height to `1px` and reads `scrollHeight` for the text's height, and binary-searches the width with `resize()` and `render()`. The plugin does the same, but sets the node element's inline width (and `--canvas-node-width`) directly and restores it within the same task, so nothing is painted and the node isn't changed.
- The renderer pins `min-height` on `.markdown-preview-sizer` to the height of its last render. Left in place, it hides any rewrapping, so a long text measured at 57px wide and 1466px high. Clear it while measuring.
- Offset and scroll sizes ignore the canvas zoom, so measuring works at any zoom.

### Resizing through `importData`

- A size change through `importData` updates the node, but the text renderer keeps the section heights it worked out for the old width (`renderer.renderedWidth` stays at the old value). The text then overflows its node and the preview scrolls, which shows as a blank or half-empty node. `node.render()` only tells the renderer when `resizeDirty` is set, and `importData` doesn't set it.
- Calling `renderer.onResize()` straight after `importData` is too early: the canvas applies the new size to the DOM in an animation frame. Calling it in a frame requested after the import works, because that frame runs after the canvas's. The bridge does this, and resets the preview's `scrollTop`.

### When editing ends

- While text is typed, the canvas calls `requestSave()` on each change. When editing ends (`blur()`), it doesn't call it again.
- Ending the edit calls `setIsEditing(false)`, which lives on the prototype shared by every canvas node. The plugin wraps it to learn that an edit ended, whether by a key or a click elsewhere.
- Straight after `blur()`, the rendered text can still show the old text. It catches up by the next animation frame. The re-fit waits two frames.
- To join that re-fit to the latest undo step: if `history.data[current]` already equals the canvas's data, apply the patch, call `requestSave()`, then `requestPushHistory.cancel()`, and replace `history.data[current]` with `getData()`. If changes are still waiting to be recorded (typed less than 250 ms ago), record them and the re-fit as one new step instead. Either way one Cmd+Z reverses the edit and its re-fit, which the e2e run checks.

## Found in phase 4 (Obsidian 1.16.0)

Observed while building styling, in the running app.

### Rendering a node and an edge

- A node element is `.canvas-node` > `.canvas-node-container` > `.canvas-node-content`. A coloured node gets `is-themed` and `mod-canvas-color-N` (or an inline `--canvas-color` for hex). The container has a 1px border, but the visible coloured outline is an inset `box-shadow` in the canvas colour, so restyling the border means turning that shadow off (except on a selected or focused node, where it is the selection ring).
- An edge has `lineGroupEl` (an SVG `g` holding `path.canvas-interaction-path` and `path.canvas-display-path`) and `lineEndGroupEl` for its arrow ends. `render()` toggles `is-themed` on both from the edge's colour, then `updatePath()` writes the same `d` to both paths: a stub from each node to the curve, then `edge.bezier.path` between them.
- Nodes and edges render lazily: straight after a canvas is opened, a node element can be an empty `div` until the canvas has drawn a frame.

### Knowing when to re-decorate

- `requestSave()` is on the shared canvas prototype (not per instance), and runs after every change, the plugin's own included. Undo and redo don't call it: `undo()` calls `applyHistory(entry)`, which runs `importData(entry, true)`, sets `this.data = entry` and calls `view.requestSave()`. The plugin wraps both.
- `updateSelection(fn)` is the funnel for every selection change (`select`, `selectOnly`, `deselectAll` and the rest).

### Undo and the top-level `mindmap` key

- After a step is recorded, and after an undo, `canvas.data` is the very object stored in `history.data`. Changing `canvas.data.mindmap` in place therefore rewrote the step that undo goes back to: style rules survived their own undo while the node colours reverted. Phases 2 and 3 had the same latent bug, unseen because the layout picker was the only top-level change and it was never followed by a second one before an undo. The bridge now replaces `canvas.data` with a new object.

## Found while adding agent tooling (Obsidian 1.16.0)

Observed in the running app while building the re-fit of maps written by the command-line tool.

### A canvas file changed outside Obsidian

- Replacing an open canvas's file with a write and a rename (as the tool does) fires one vault `modify` event, not a delete and a create. The leaf stays open and the view reloads.
- The reload, like opening a file, goes through `canvas.setData(parsed)`, and adds one undo step. Undo and redo don't call `setData`, so wrapping it on the canvas prototype tells a load from an undo.
- The file wins. A change made in Obsidian but not yet saved (the view saves about 2 s after a change), including text still being typed in a node, is replaced by what is on disk. Obsidian's pending save doesn't overwrite the outside write.
- So a tool that reads a map within about 2 s of an edit in Obsidian reads, and then writes back, the map without that edit.

### Rendering nodes that aren't on screen

- Only nodes in the viewport are attached to the page (`canvas.virtualize`, at most 10 new ones a frame), and below `canvas.zoomBreakpoint` (-1.7) their content is replaced by a placeholder. A large map opened zoomed to fit has no text to measure at all.
- `node.attach()`, `node.render()` and `node.mountContent()` render one anyway. `detach()` and `unmountContent()` put it back.
- The text renderer draws nothing while its element isn't showing, and doesn't try again by itself: call `renderer.queueRender()` once the content is mounted. It has drawn when `renderer.lastText === renderer.text` and `renderer.rendered` is empty.
- Measuring a node before its text is drawn gives a plausible-looking but wrong size (40 × 9), which would be cached. Check first.
- Sizes measured this way are the same as those measured on screen.
- A canvas in a background tab can't be measured: `canvas.wrapperEl.isShown()` is false.

### The padding around a node's text depends on the node's height

- `.markdown-preview-view` in a canvas node has `::before` and `::after` spacers with `min-height: min(calc(var(--canvas-node-height) * .1 - 3px), var(--size-4-4))`.
- Measuring with the variable left at the node's current height therefore gave different heights for the same text (a leaf 24 or 27 high), and cut the last lines off a tall node fitted from the default height (13 px of a 9-line node). `measureTextNode` now sets the variable to the height it is trying, from 0 upwards, until it settles.
- Horizontally, the text has 16 px of padding on each side and a 15 px gutter kept for a scrollbar.
- A long word breaks only after `-` and `?`, and otherwise wherever the line ends (`overflow-wrap: break-word`), not after `/`.

## Found while fixing preset colours (Obsidian 1.16.0)

Observed in the running app.

- The node colour menu (the palette button, `button:has(.lucide-palette)`, in `canvas.menu.menuEl`, labelled "Set colour") opens swatches `.canvas-color-picker-item.mod-canvas-color-1` to `-6` and a custom one. Picking a swatch sets `node.color` and the saved `color` to the bare preset, `"1"` to `"6"`.
- `--canvas-color-1` to `-6` on `body` are hex in the light theme (`#e93147`, `#ec7500`, `#e0ac00`, `#08b94e`, `#00bfbc`, `#7852ee`), the same as `PRESETS` in `src/core/style/color.ts`. The dark theme wasn't checked.
- A preset passed straight into a CSS variable (`--mm-stroke: 4`) is not a colour: the border fell back to the text colour (`rgb(34, 34, 34)`) and `background: var(--mm-fill)` to transparent. The decorator now writes presets as hex.

## Found while making elbows Classic's default (Obsidian 1.16.0)

Observed in the running app, on the 81-edge calibration canvas.

- An edge outside the view has `lineGroupEl` (not attached to the document) but no `path` until it is first drawn: 12 of 81 edges right after opening. Calling `updatePath()` on such an edge throws `Cannot read properties of undefined (reading 'interaction')` from inside Obsidian.
- When the edge scrolls into view, Obsidian draws it with its own `updatePath()`, so a `data-mm-edge-style` set on `lineGroupEl` beforehand is picked up then: the edge came out as an elbow with no error. The decorator therefore calls `updatePath()` only on edges that have a `path`.
- A throw in the plugin's `onunload` leaves it half unloaded: `plugin:reload` then fails with `Attempting to register an existing view type "canvas-map-style"` until the vault is reloaded.

## Found while adding file nodes for embeds (Obsidian 1.15.1)

Observed in the running app through the media scenario of the e2e run.

- A `file` node created through the plugin's paste (the canvas `importData` path) renders an image file as an `<img>` inside `node.nodeEl`. An 800 by 400 PNG loaded with `naturalWidth` 800.
- The internal node for a file node has no string `text`, so the `Sizer` passes it over and layout keeps its size.
- `node.resize({ width, height })` on an internal node, followed by `canvas.requestSave()`, changes its size in `getData()` the way a drag on the corner does. A file node resized like that, and a text node holding `![[image.png]]`, both kept the new size through "Lay out every tree".
- `app.metadataCache.getFirstLinkpathDest(name, "")` finds a file written into the vault from outside within a moment of it appearing in `app.vault`.

## Found while linking maps made from notes (Obsidian 1.15.1)

- A heading's text is in `app.metadataCache.getFileCache(file).headings[i].heading` as written, `#`, `[[ ]]`, `|`, `^` and `:` included.
- A link to a heading resolves with those characters replaced by spaces (and runs of spaces collapsed): `## Foo: bar` opens from `#Foo bar`, `## A #tag and [[Link]]` from `#A tag and Link`, `## Pipe | here` from `#Pipe here`, `## Caret ^ x` from `#Caret x`. The raw `#Foo: bar`, a lower-case `#foo bar`, other punctuation and accents (`#Ünïcode & stuff?`) and a nested `#Top#Foo bar` all resolve too. Checked by opening the note with `openFile(file, { eState: { subpath } })` and reading the editor's cursor line.
- In a canvas text node, `[[Note#Heading|↗]]` renders as `a.internal-link` with `data-href="Note#Heading"`.

## Not tested yet (needs a person at the keyboard)

1. Typing by hand rather than through CDP. The e2e run now sends real key events through Chromium's input pipeline, including Tab, Enter, Shift+Enter and Escape while editing, and they all behave as designed. Esc keeps the node selected. A person still needs to try it.
2. IME composition (e.g. Japanese input): Enter that confirms a composition must not create a node. The handler checks `e.isComposing`, but this is untested.
3. Mobile, and how the plugin behaves alongside Advanced Canvas and the Canvas Mindmap plugin.
4. ~~How long the `requestPushHistory` debounce is.~~ 250 ms, measured in phase 1 (see Undo above).

## How to rerun

```bash
cd spike && npm install && npm run build        # builds into test-vault
obsidian vault=test-vault plugin:reload id=canvas-mindmap-spike
obsidian vault=test-vault eval code="mmSpike.persistenceCheck().then(JSON.stringify)"
obsidian vault=test-vault eval code="mmSpike.undoCheck().then(JSON.stringify)"
cp test-vault/spike.original.canvas test-vault/spike.canvas   # reset the fixture
```

Manual: open `spike.canvas`, click a node, then press Tab for a child or Enter for a sibling, and type.
