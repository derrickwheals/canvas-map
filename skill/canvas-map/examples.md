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

The note's structure is what is wanted, so let the tool read the note. Each heading becomes a branch ending with a link back to its section, and each section's bulleted lists go under it.

```bash
mindmap create --note "Projects/Launch plan.md" -o "Projects/Launch plan.canvas"
mindmap outline "Projects/Launch plan.canvas"
# - **[[Launch plan]]**
# 	- Audience [[Launch plan#Audience|↗]]
# 	- Channels [[Launch plan#Channels|↗]]
# 		- Email [[Launch plan#Email|↗]]
# 		- Social [[Launch plan#Social|↗]]
# 	- Risks [[Launch plan#Risks|↗]]
mindmap validate "Projects/Launch plan.canvas"
```

If the note has nothing but prose under its title, the tool refuses; summarise it as in example 4 instead.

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

Read the note, summarise each section in short labels, and link each section's node back to its heading with ` [[Site redesign#Heading|↗]]`. Keep the note's embeds. Each image or attachment becomes an item of its own, holding only the embed, under the topic it belongs to. Don't put the embed in a label, and don't drop it.

For a note with `## Current site` and `![[homepage-2025.png]]`, `## New design` with `![[wireframe.png]]` and `![[mobile-wireframe.png|300]]`, and `## Brief` with `![[Redesign brief.pdf]]`:

```bash
mindmap create --outline - -o "Projects/Site redesign.canvas" <<'EOF'
- **[[Site redesign]]**
	- Current site [[Site redesign#Current site|↗]]
		- ![[homepage-2025.png]]
	- New design [[Site redesign#New design|↗]]
		- Desktop
			- ![[wireframe.png]]
		- Mobile
			- ![[mobile-wireframe.png|300]]
	- Brief [[Site redesign#Brief|↗]]
		- ![[Redesign brief.pdf]]
EOF
mindmap validate "Projects/Site redesign.canvas"
```

`validate` checks the ↗ links against the note's headings. The tool finds each file in the vault and makes it a file node, shaped like the image or as a page for the PDF. If it says a file isn't in the vault, check the name in the note; for a name two files share, use the path from the vault's top (`![[Projects/Assets/wireframe.png]]`).
