/**
 * OPML export: a mind map as an OPML 2.0 outline, for outliners and other mind map apps.
 *
 * Every node becomes an `<outline>` element whose `text` is what it contributes to a Markdown
 * outline (`nodeOutlineText`), with line breaks kept as `&#10;`. A link node also gets
 * `type="link"` and its `url`. Folded subtrees are written in full, as in the Markdown outline.
 */

import { buildForest, type Forest } from "./model";
import { nodeOutlineText } from "./outline";
import type { CanvasData, CanvasNode } from "./types";

export interface OpmlOptions {
	/** The document title, written to `<head><title>`. Defaults to the first root's first line. */
	title?: string;
	/** Only these nodes and their subtrees. Defaults to every tree in the canvas, in file order. */
	roots?: string[];
}

/** Characters XML 1.0 doesn't allow at all, even escaped. */
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** Text escaped for a double-quoted XML attribute, with tabs and line breaks kept. */
function attribute(text: string): string {
	return text
		.replace(FORBIDDEN, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/\r\n?|\n/g, "&#10;")
		.replace(/\t/g, "&#9;");
}

/** Text escaped for XML element content. */
function content(text: string): string {
	return text.replace(FORBIDDEN, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function writeOutline(forest: Forest, nodes: Map<string, CanvasNode>, id: string, depth: number, out: string[]): void {
	const node = nodes.get(id);
	const tree = forest.nodes.get(id);
	if (!node || !tree) return;
	const indent = "\t".repeat(depth);
	let attrs = `text="${attribute(nodeOutlineText(node))}"`;
	if (node.type === "link" && node.url) attrs += ` type="link" url="${attribute(node.url)}"`;
	if (tree.children.length === 0) {
		out.push(`${indent}<outline ${attrs}/>`);
		return;
	}
	out.push(`${indent}<outline ${attrs}>`);
	for (const child of tree.children) writeOutline(forest, nodes, child, depth + 1, out);
	out.push(`${indent}</outline>`);
}

/** The canvas's trees (or the given subtrees) as an OPML 2.0 document. */
export function canvasOpml(data: CanvasData, options: OpmlOptions = {}, forest: Forest = buildForest(data)): string {
	const nodes = new Map(data.nodes.map((n) => [n.id, n]));
	const roots = options.roots ?? forest.roots;
	const first = roots[0] === undefined ? undefined : nodes.get(roots[0]);
	const title = options.title ?? (first ? (nodeOutlineText(first).split("\n")[0] ?? "") : "");
	const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">', "\t<head>", `\t\t<title>${content(title.trim())}</title>`, "\t</head>", "\t<body>"];
	for (const root of roots) writeOutline(forest, nodes, root, 2, out);
	out.push("\t</body>", "</opml>");
	return `${out.join("\n")}\n`;
}
