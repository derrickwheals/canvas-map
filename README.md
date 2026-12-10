# Canvas Map

Turn an Obsidian canvas into a keyboard-first mind map. Press Tab for a child and Enter for a sibling, and the map lays itself out as you type, coloured by branch. The file stays an ordinary `.canvas` (JSON Canvas 1.0), so it still opens without the plugin and in other JSON Canvas apps.

![A mind map in Obsidian, built with Canvas Map](docs/images/mindmap.png)

## Getting started

- Run **New mind map** from the command palette. It creates a canvas with a root node, ready to type in.
- Or, with a note open, run **Create mind map from this note**. It makes a map next to the note, named after it: the root links to the note, each heading becomes a branch that ends with a ↗ link back to its section (`Places [[Trip#Places|↗]]`), and each section's bulleted lists hang under its heading. Prose, tables, quotes and code are left out. A first heading that is the note's title is the root, not a branch.
- Or open an existing canvas and run **Convert canvas to mind map**. This works when the canvas is already one or more trees. Ordinary canvases are never changed unless you convert them.

A mind-map canvas holds only trees. Every node belongs to one, and a node with no edges is a tree of its own that you can grow with Tab.

## Keys

With a node selected:

| Key | Action |
|---|---|
| Tab | Add a child and start typing |
| Enter | Add a sibling below |
| Shift+Enter | Add a sibling above |
| Shift+Tab | Move up a level |
| Space or F2 | Edit the text |
| Arrow keys | Move the selection: towards the root, out to a child, or between siblings |
| Cmd/Ctrl+↑ and ↓ | Move the node among its siblings |
| Cmd/Ctrl+. | Fold or unfold the subtree |
| Delete or Backspace | Delete the node and its subtree |
| Cmd/Ctrl+D | Duplicate the subtree |
| Cmd/Ctrl+Shift+L | Lay out the tree again |

While editing text, Enter saves and adds a sibling, Tab saves and adds a child, Shift+Enter adds a new line, and Esc saves and selects the node.

Every action is one undo step, and every binding can be changed in the plugin's settings. Each action is also a command, so it can take a hotkey and run from the command palette.

## Mouse

- Drag a node onto another node to make it that node's child. Drop it on the top or bottom edge of a node to put it above or below that node instead (left or right edge in the top-down layout). The target is highlighted while you drag.
- Drag a node into empty space, clear of its tree, to pin it there. Layout then grows its subtree from where you left it. **Pin or unpin position** releases it, and **Unpin every node and lay out this mind map** releases them all at once.
- Edges you draw by hand are cross-links, which layout ignores. Hold Alt (Option) as you finish drawing one to make it a branch instead: the node it points to moves under the node it starts from.

## Layout

Four layouts are built in: **balanced** (branches on both sides, the default), **right**, **left** and **down** (an org chart). **Change layout of this mind map** switches the whole canvas, and **Change layout of the selected tree** switches one tree. **Lay out every tree in this mind map** lays it out again, keeping pinned nodes where they are, and **Unpin every node and lay out this mind map** puts pinned nodes back into their trees first (one Cmd+Z restores them). Text nodes are fitted to their text, up to a maximum width. The spacing, the maximum width and the default layout are in settings, and changes glide into place unless you turn animation off or your system asks for reduced motion.

## Styling

Each map has a theme: Classic, Minimal, Dark Ink or High Contrast. By default every first-level branch takes its own colour, passed down in lighter tints. Classic draws branch lines as square elbows; the other themes keep Obsidian's curves. No built-in theme uses the underline shape, though the style panel still offers it. **Open style panel** sets the shape, font weight, colour and branch line style for a level or for a branch, and colours chosen with Obsidian's own colour picker are kept.

The colours are also written into the file's standard `color` fields, so the map is still coloured without the plugin. Shapes, text sizes and line styles show only with it.

## Outlines

- Paste a Markdown bulleted list onto a selected node to add it as a subtree.
- **Copy selected subtree as Markdown outline** copies a branch as a list.
- **Export mind map to a note** writes every tree to a new note next to the canvas.
- **Export mind map as OPML** writes every tree to an OPML file next to the canvas, named after it, for outliners and other mind map apps. Each node becomes an `outline` element whose `text` is the node's text (a file node as its `![[embed]]`, a link node as its URL, with `type="link"`), and folded branches are included.

## Images, PDFs and other files

A list item that is only an embed, such as `- ![[diagram.png]]`, `- ![[report.pdf#page=3]]` or `- ![](Attachments/photo.jpg)`, becomes a file node: a standard canvas card that shows the image, the PDF or the note. Its children hang under it like any other node's. An image's card takes the image's shape, 400 wide (`![[diagram.png|250]]` asks for 250), and a PDF's is a page, 400 by 520. Resize a file node and it keeps that size; the plugin only fits text nodes to their text. When you paste a list in Obsidian, each file is found as Obsidian finds the embed's link from the canvas.

Keep the embed on its own item. `- Diagram ![[diagram.png]]` stays a text node with the image inside its text. The plugin leaves such a node the size it is rather than fitting it, because the image loads after the text and fitting would shrink the node, but a file node is the better choice. Exported outlines write file nodes as `![[embeds]]`, so pasting an export back gives the same file nodes.

## Agents and scripts

The `mindmap` command creates, reads and extends mind maps from Markdown bulleted lists, without Obsidian. It needs Node 18.3 or later. Build it from this repository with `npm ci && npm run build:cli`, which writes a single file with no dependencies, `dist/cli/mindmap.mjs`. To set it up for an AI agent, see [Setting up an AI agent](#setting-up-an-ai-agent).

```bash
node dist/cli/mindmap.mjs create --outline plan.md -o Plan.canvas      # a new map from a list ("-" reads standard input)
node dist/cli/mindmap.mjs create --note Trip.md -o Trip.canvas         # a new map from a note's headings, linking back to them
node dist/cli/mindmap.mjs outline Plan.canvas --ids                    # print a map as a list, with node ids
node dist/cli/mindmap.mjs outline Plan.canvas --opml > Plan.opml       # print a map as OPML (--title sets its title)
node dist/cli/mindmap.mjs add Plan.canvas --under "Budget" --outline - # add a list under a node, by text or id
node dist/cli/mindmap.mjs convert Sketch.canvas                        # make a canvas of trees a mind map
node dist/cli/mindmap.mjs relayout Plan.canvas --layout right          # lay out again, or change layout or theme
node dist/cli/mindmap.mjs relayout Plan.canvas --unpin                 # lay out again, releasing pinned nodes
node dist/cli/mindmap.mjs validate Plan.canvas                         # check the map; exits non-zero on problems
```

`validate` also checks links to a note's heading, such as `[[Trip#Places|↗]]`, when the map is in a vault: it reports a link whose note isn't in the vault, or whose heading the note no longer has (renamed headings are the usual cause).

`node dist/cli/mindmap.mjs help` lists every option. The command only adds to a map: delete, rename and move nodes in Obsidian.

Embeds in the list become file nodes, as above. The command looks each file up in the vault, the nearest folder above the map that holds `.obsidian` (or the folder `--vault` names), and refuses a list whose embeds name no file there, so a map never has a card that shows "not found". Outside a vault, it writes links as they are and says so.

Only Obsidian can measure text, so the command guesses node sizes. When you open such a map, or when it changes while open, the plugin fits those nodes to their text and lays the map out again, as an undo step of its own. This needs the setting that fits nodes to their text to be on. A change you made in the last couple of seconds, which Obsidian hasn't saved yet, is lost if the command writes the same file.

### Setting up an AI agent

An agent needs two things: the `mindmap` command, and the [canvas-map skill](skill/canvas-map/SKILL.md), which tells it when to use the command and how. The skill also tells it never to write the canvas JSON by hand. The command isn't on npm yet, so build it from this repository.

1. **Install the plugin in Obsidian** (optional, but recommended). The command can't measure text, so it estimates node sizes. The plugin fixes them when you open the map. Leave **Fit nodes to their text** on in the plugin's settings (it is on by default). Without the plugin, a map still opens as a coloured canvas, but long labels can be cut off.
2. **Install Node 18.3 or later.** Check with `node --version`.
3. **Build the command:**

   ```bash
   git clone https://github.com/derrickwheals/canvas-map.git
   cd canvas-map
   npm ci && npm run build:cli
   node dist/cli/mindmap.mjs help    # check that it runs
   ```

4. **Install the skill** for agents that read skills, such as Claude Code. From the repository folder, link it into your skills folder:

   ```bash
   mkdir -p ~/.claude/skills
   ln -s "$PWD/skill/canvas-map" ~/.claude/skills/canvas-map
   ```

   The skill follows the link back to the repository to find `dist/cli/mindmap.mjs`, so the repository has to stay where it is. To install it for one vault only, link it into `<vault>/.claude/skills/` instead. If you'd rather copy the skill than link it, put the command in the same folder, where the skill looks first:

   ```bash
   cp -R skill/canvas-map ~/.claude/skills/ && cp dist/cli/mindmap.mjs ~/.claude/skills/canvas-map/
   ```

5. **For agents without skills**, add a line to the instructions file the agent reads (such as `AGENTS.md` or `CLAUDE.md` in your vault) that points to both files by their full paths. For example: "To create or change a mind map (a `.canvas` file with a `mindmap` key), follow `/path/to/canvas-map/skill/canvas-map/SKILL.md`, and run the tool as `node /path/to/canvas-map/dist/cli/mindmap.mjs`."
6. **Try it.** Start a new agent session in your vault and ask it to "make a mind map of planning a trip to Japan in Maps/Trip.canvas". The agent should write an outline, run `create`, and then run `validate`. Open the canvas in Obsidian to see the result.

To update, run `git pull && npm ci && npm run build:cli` in the repository. A linked skill picks up the changes. A copied one needs copying again, with the command.

## Phones and tablets

A toolbar at the bottom of the canvas adds children and siblings, edits, moves up a level, folds and deletes, because there is no Tab key on a touch keyboard. Settings can show it always, only on phones and tablets (the default), or never. Dragging to reparent needs a mouse.

## How it stores the map

The tree is the canvas's own nodes and edges. The plugin adds a few extra properties, all under a `mindmap` key: the theme and layout for the canvas, and for each node its order among its siblings, its side, whether it is folded and whether it is pinned. JSON Canvas allows extra properties, and Obsidian keeps them when it saves.

## Compatibility

Obsidian has no public API for editing canvases, so this plugin relies on the canvas's internal methods, like other canvas plugins do. All of that code is in one module, but a future Obsidian update could still break it until the plugin is updated. It needs Obsidian 1.15.1 or later. Other plugins that change canvas editing, such as Advanced Canvas or Canvas Mindmap, may conflict with it.

The plugin makes no network requests, collects no data and needs no account.

## Development

See [docs/development.md](docs/development.md) for building, testing and releasing, and [docs/proposal.md](docs/proposal.md) for the design.

## License

[MIT](LICENSE)
