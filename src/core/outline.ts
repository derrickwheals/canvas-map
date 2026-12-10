/**
 * The outline bridge (proposal section 4.4): Markdown bulleted lists in and out of a mind map.
 *
 * - `parseOutline` reads a bulleted list (`-`, `*`, `+` or `1.`/`1)`, nested by indentation) into
 *   items. A line indented under a bullet that isn't itself a bullet continues that item's text on
 *   a new line. Anything else (prose, a heading) means the text isn't an outline, and it returns null
 *   so a paste can fall through to Obsidian.
 * - `subtreeOutline` and `canvasOutline` write a subtree or every tree as a bulleted list, indented
 *   with tabs, that `parseOutline` reads back to the same tree.
 */

import { embedText } from "./media";
import { buildForest, type Forest } from "./model";
import type { CanvasData, CanvasNode } from "./types";

export interface OutlineItem {
	text: string;
	children: OutlineItem[];
}

const BULLET = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;

/** Indentation width, with a tab counting as four spaces. */
function indentOf(whitespace: string): number {
	let width = 0;
	for (const ch of whitespace) width += ch === "\t" ? 4 - (width % 4) : 1;
	return width;
}

/** Parse a Markdown bulleted list. Returns null if the text isn't one (or has no items). */
export function parseOutline(markdown: string): OutlineItem[] | null {
	const roots: OutlineItem[] = [];
	const stack: Array<{ indent: number; item: OutlineItem }> = [];
	for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
		if (line.trim() === "") continue;
		const bullet = BULLET.exec(line);
		if (bullet) {
			const indent = indentOf(bullet[1] ?? "");
			const item: OutlineItem = { text: (bullet[2] ?? "").trimEnd(), children: [] };
			while (stack.length > 0 && (stack.at(-1) as { indent: number }).indent >= indent) stack.pop();
			const parent = stack.at(-1);
			(parent ? parent.item.children : roots).push(item);
			stack.push({ indent, item });
			continue;
		}
		const indent = indentOf(/^[ \t]*/.exec(line)?.[0] ?? "");
		const owner = stack.at(-1);
		if (!owner || indent <= owner.indent) return null;
		// Continuation of the deepest open item that this line is indented under.
		while (stack.length > 1 && (stack.at(-1) as { indent: number }).indent >= indent) stack.pop();
		const item = (stack.at(-1) as { item: OutlineItem }).item;
		item.text = item.text === "" ? line.trim() : `${item.text}\n${line.trim()}`;
	}
	return roots.length > 0 ? roots : null;
}

/** The text a node contributes to an outline. */
export function nodeOutlineText(node: CanvasNode): string {
	switch (node.type) {
		case "text":
			return node.text ?? "";
		case "file":
			// As an embed, so that pasting the outline back makes a file node again.
			return node.file ? embedText(node.file, node.subpath) : "";
		case "link":
			return node.url ?? "";
		default:
			return node.label ?? "";
	}
}

function writeItem(forest: Forest, nodes: Map<string, CanvasNode>, id: string, depth: number, out: string[]): void {
	const node = nodes.get(id);
	const tree = forest.nodes.get(id);
	if (!node || !tree) return;
	const indent = "\t".repeat(depth);
	const [first = "", ...rest] = nodeOutlineText(node).split("\n");
	out.push(`${indent}- ${first}`.trimEnd());
	for (const line of rest) out.push(line.trim() === "" ? "" : `${indent}  ${line.trim()}`);
	for (const child of tree.children) writeItem(forest, nodes, child, depth + 1, out);
}

/** A node and its whole subtree (folded parts included) as a Markdown bulleted list. */
export function subtreeOutline(data: CanvasData, id: string, forest: Forest = buildForest(data)): string {
	const out: string[] = [];
	writeItem(forest, new Map(data.nodes.map((n) => [n.id, n])), id, 0, out);
	return out.join("\n");
}

/** Every tree in the canvas, one top-level bullet per root, in file order. */
export function canvasOutline(data: CanvasData, forest: Forest = buildForest(data)): string {
	return forest.roots.map((root) => subtreeOutline(data, root, forest)).join("\n");
}
