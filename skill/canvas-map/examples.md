# Worked examples

`mindmap` stands for the tool's full command, as SKILL.md describes.

## 1. "Make me a mind map about planning a home renovation"

Write the outline yourself, keep labels short, and create the map where the user keeps such files (ask only if you can't tell).

```bash
mindmap create --outline - -o "Home renovation.canvas" <<'EOF'
- Home renovation
	- Scope
		- Kitchen
		- Bathroom
		- Must haves vs nice to haves
	- Budget
		- Quotes (get 3)
		- Contingency 15%
	- Permits
		- Council approval
		- Heritage rules
	- Trades
		- Builder
		- Electrician
		- Plumber
	- Timeline
		- Design
		- Demolition
		- Fit-out
EOF
mindmap validate "Home renovation.canvas"
```

Then tell the user the file's path.

## 2. "Turn the headings of Projects/Launch plan.md into a mind map"

Read the note. Make each heading an item, nested by heading level, under one root for the note. Headings aren't a list, so don't pass the note to the tool as it is. Drop the `#` marks, and add nothing the note doesn't say unless asked.

For a note with `# Launch plan`, `## Audience`, `## Channels`, `### Email`, `### Social` and `## Risks`:

```bash
mindmap create --outline - -o "Projects/Launch plan.canvas" <<'EOF'
- [[Launch plan]]
	- Audience
	- Channels
		- Email
		- Social
	- Risks
EOF
mindmap validate "Projects/Launch plan.canvas"
```

If the note has several top-level headings and no title, use `--root "<note name>"`.

## 3. "Add a branch about accommodation to my trip map"

Read the map first, so you add to the right node and don't repeat what is there.

```bash
mindmap outline "Trip.canvas" --ids
# - Japan trip <!-- 1a2b3c4d5e6f7a8b -->
# 	- Places <!-- 2b3c4d5e6f7a8b9c -->
# 		- Kyoto <!-- 3c4d5e6f7a8b9c0d -->
# 	- Budget <!-- 4d5e6f7a8b9c0d1e -->

mindmap add "Trip.canvas" --under 1a2b3c4d5e6f7a8b --outline - <<'EOF'
- Accommodation
	- Ryokan in Kyoto
	- Capsule hotel in Tokyo
EOF
mindmap validate "Trip.canvas"
```

A new main branch goes under the root. To add to an existing branch, name that node instead and leave the branch's own label out of the list.

## 4. "Make a mind map of Projects/Site redesign.md, with its images and the PDF"

Read the note and keep its embeds. Each image or attachment becomes an item of its own, holding only the embed, under the topic it belongs to. Don't put the embed in a label, and don't drop it.

For a note with `## Current site` and `![[homepage-2025.png]]`, `## New design` with `![[wireframe.png]]` and `![[mobile-wireframe.png|300]]`, and `## Brief` with `![[Redesign brief.pdf]]`:

```bash
mindmap create --outline - -o "Projects/Site redesign.canvas" <<'EOF'
- [[Site redesign]]
	- Current site
		- ![[homepage-2025.png]]
	- New design
		- Desktop
			- ![[wireframe.png]]
		- Mobile
			- ![[mobile-wireframe.png|300]]
	- Brief
		- ![[Redesign brief.pdf]]
EOF
mindmap validate "Projects/Site redesign.canvas"
```

The tool finds each file in the vault and makes it a file node, shaped like the image or as a page for the PDF. If it says a file isn't in the vault, check the name in the note; for a name two files share, use the path from the vault's top (`![[Projects/Assets/wireframe.png]]`).
