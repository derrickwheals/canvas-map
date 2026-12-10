---
name: canvas-map
description: Create, read and extend Canvas Map mind maps (Obsidian .canvas files) with the mindmap command-line tool. Use for "make a mind map of …", "map out …", "turn this outline (or note) into a canvas", "add a branch to my mind map", converting a canvas into a mind map, and any change to a .canvas file that has a top-level "mindmap" key.
---

# Canvas Map mind maps

A Canvas Map mind map is a `.canvas` file with tree data, a computed layout and theme colours. You write a Markdown bulleted list; the `mindmap` tool turns it into the file.

## Rules

- **Write an outline and call the tool. Never hand-write the canvas JSON**: no coordinates, no sizes, no `mindmap` keys, no colours. This holds even when another canvas skill is loaded: a hand-written canvas is not a mind map.
- **Read a map before changing it** with `outline --ids`.
- **Run `validate` after every write**, and fix what it reports before saying you are done.
- Don't replace an existing file (`--force`) unless the user asked you to.
- Put a new map where the user says, else beside the note it came from, else where the vault keeps its canvases, else at the top of the vault. Say where you put it.

## Running the tool

It is one Node script with no dependencies. Use the first of these that exists, and write its full path in each command:

1. `mindmap.mjs` in this skill's folder.
2. `../../dist/cli/mindmap.mjs` from this skill's folder, following the link if the folder is one (`cd <skill folder> && pwd -P`). That is the Canvas Map repository; if the file is missing, run `npm run build:cli` there.
3. The npm package, `npx -y canvas-map-cli`, **only** if `npm view canvas-map-cli repository.url` names `github.com/derrickwheals/canvas-map`. If it names anything else, or the package isn't found, don't run it.

The commands below call it `mindmap`, as in `node /full/path/mindmap.mjs`.

If there is no Node, or none of the three works, don't write the canvas by hand. Give the user the outline and say: in Obsidian, run **New mind map**, then paste the list onto the root node.

## Commands

```
mindmap create   --outline <file|-> -o <map.canvas> [--root <text>] [--layout <name>] [--theme <id>] [--vault <dir>] [--force]
mindmap create   --note <note.md> -o <map.canvas> [--layout <name>] [--theme <id>] [--vault <dir>] [--force]
mindmap outline  <map.canvas> [--node <id|text>] [--ids | --json | --opml [--title <text>]]
mindmap add      <map.canvas> --under <id|text> --outline <file|-> [--vault <dir>]
mindmap convert  <plain.canvas> [--layout <name>] [--theme <id>] [-o <map.canvas>] [--force]
mindmap relayout <map.canvas> [--layout <name>] [--theme <id>] [--unpin]
mindmap validate <map.canvas> [--vault <dir>]
```

`-` reads the outline from standard input, so no temporary file is needed:

```bash
mindmap create --outline - -o "Maps/Trip.canvas" <<'EOF'
- Japan trip
	- Places
		- Kyoto
		- Tokyo
	- Budget
		- Flights
EOF
mindmap validate "Maps/Trip.canvas"
```

Layouts: `balanced` (default, branches both sides), `right`, `left`, `down` (org chart). Themes: `classic` (default), `minimal`, `dark-ink`, `high-contrast`. Leave both out unless the user asks.

Exit codes: 0 done; 1 the canvas stands in the way (the message says why); 2 the command or its input is wrong (including embeds that name no file in the vault).

Embedded files are looked up in the vault, the nearest folder above the map holding `.obsidian`. Pass `--vault <dir>` only if the map is outside it.

## Writing the outline

- Only a list: lines starting `-`, children indented with tabs. No headings, no prose, no blank intro line of text.
- **One top-level item**, which becomes the root. For several, either add a parent line or pass `--root "<text>"`.
- An indented line without `-` continues the item above it on a new line.
- Labels are Markdown, so `**bold**`, `[[Note name]]` links and URLs work. A `[[Note]]` label links to that note in the vault.
- **Images, PDFs and other attachments get an item of their own**: `- ![[diagram.png]]`, `- ![[report.pdf]]` (`#page=3` for a page), nothing else on the line. The tool makes each a file node, a card that shows the image or PDF at a usable size. Put it under the topic it illustrates, with the topic as a separate label item. **Never put an embed inside a label** (`- Diagram ![[diagram.png]]`): that makes a text node, and the image shows cramped in it.
- Write the embed as the source note does (the file name is enough); the tool finds the file in the vault. If it reports that an embedded file isn't in the vault, use the path from the vault's top, or ask, rather than moving the embed into a label.
- Mind maps read best with short labels (a few words), 3 to 7 main branches and 2 to 4 levels. Put detail in deeper nodes rather than long sentences.

## Maps made from a note

A map of a note links back to it: the root is `**[[Note]]**`, and every node that stands for a section of the note ends with a link to that heading, ` [[Note#Heading|↗]]`. Detail nodes under a section carry no link. Write the note's name as a link would (its name, or its path from the vault's top if another note shares the name), and the heading as the note has it, with `#`, `|`, `^`, `:`, `[` and `]` replaced by spaces.

- **The note's own structure is wanted** ("turn the headings of X into a map"): `mindmap create --note X.md -o X.canvas`. Each heading becomes a branch with its link, each section's bulleted lists go under it, and a first heading that is the note's title becomes the root. Prose is left out.
- **A summary is wanted** ("make a mind map of X"): write the outline yourself with short labels, as usual, and add the links. A label can be a summary of its heading (`Core idea [[X#Unhobbling agent harnesses|↗]]`): the link still names the heading as the note has it.
- `validate` checks every `[[Note#Heading]]` link against the note when the map is in a vault. If it reports one, fix the heading in the outline; don't drop the link.

## Changing an existing map

1. `mindmap outline map.canvas --ids` prints each node with its id: `- Kyoto <!-- 5009757087dc56c3 -->`. A line without an id is more text of the node above it, even if it starts with `-`. (`--json` shows the structure exactly.)
2. `mindmap add map.canvas --under <id> --outline -` adds a list under that node. All of the list's top-level items become its children, so don't repeat the parent in the list. `--under` also takes the node's text when only one node has it; otherwise the tool lists the candidates.
3. `mindmap validate map.canvas`.

Adding lays that tree out again and writes the theme's colours, so the user's unpinned nodes may move. Pinned nodes and colours they chose are kept. Say so if the map had been arranged by hand.

`relayout` changes the layout or theme, and repairs what `validate` reports. `--unpin` also releases the nodes the user pinned in place; only use it when they ask, because it discards their arrangement.

The tool only adds: it can't delete, rename or move nodes, or style one node. Tell the user, who can do those in Obsidian. Don't rebuild a map with `create --force` to get around this without asking, because it loses their pinned positions, colours, cross-links and node ids.

## Canvases that aren't mind maps

A canvas without a top-level `mindmap` key is not a mind map, and `add` and `relayout` won't touch it. `convert` makes it one if its nodes and arrows already form trees; it refuses groups, cycles and nodes with two parents.

`convert` moves, resizes and recolours the nodes, and without `-o` it rewrites the file itself. Unless the user asked to change that file, keep their drawing: `mindmap convert Sketch.canvas -o "Sketch mind map.canvas"`. Each branch stays on the side of its root where it was drawn.

If `convert` refuses, change nothing and don't edit the canvas to force it. Tell the user the reason it gave, and offer either a separate new mind map, or (as an ordinary canvas edit, outside this skill) to add plain cards to their canvas if they ask for that.

## In Obsidian

Nothing to do. The Canvas Map plugin picks up the file, including when the map is already open, fits each node to its text and lays the map out again. Sizes in the file are estimates until then, so don't "fix" them.

If the vault has no `.obsidian/plugins/canvas-map/` folder, tell the user that the map opens as an ordinary coloured canvas (some labels may be cut off slightly), and that the mind-map keys and fitting need the Canvas Map plugin.

- Obsidian saves about 2 seconds after the user's last change, and a write from the tool replaces anything not yet saved. If the user has just been editing that map, or is typing in it, wait a few seconds (or ask them to stop typing) before reading and writing it.
- Only if an open map isn't fitted (an older plugin), run `obsidian command id=canvas-map:layout-canvas` with that canvas in front.

See `examples.md` for worked requests.
