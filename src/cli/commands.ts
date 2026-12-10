/**
 * What each command of the `mindmap` tool does, as pure functions from inputs to a result, so they
 * are tested directly. Reading arguments and files is `main.ts`.
 *
 * Every write goes through the core's `commit`, the same steps the plugin takes, with sizes
 * estimated where the plugin would measure.
 */

import { estimateSizes } from "../core/estimate";
import { layoutCanvas, layoutNames } from "../core/layout";
import { buildForest, isMindmap, subtreeIds, type Forest } from "../core/model";
import type { EmbedResolver } from "../core/media";
import { convertToMindmap, newMindmap, normalize, pasteOutline, setLayout, unpinAll, type OpOptions, type PasteOptions } from "../core/ops";
import { canvasOpml } from "../core/opml";
import { hasHeading, noteOutline, sectionLinks, type NoteHeading } from "../core/note";
import { nodeOutlineText, parseOutline, type OutlineItem } from "../core/outline";
import { commit, type Edit } from "../core/pipeline";
import { adoptColors, bakeColors, BUILTIN_THEMES, DEFAULT_THEME, resolveStyles, setTheme, textMetrics, themeOf } from "../core/style";
import { DEFAULT_LAYOUT, type CanvasData, type CanvasNode } from "../core/types";

export interface Result {
	/** The canvas to write. Absent when nothing is to be written. */
	data?: CanvasData;
	stdout: string;
	stderr: string;
	/** 0: done. 1: the canvas stands in the way. 2: the command or its input is wrong. */
	exitCode: number;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const done = (parts: Partial<Result> = {}): Result => ({ stdout: "", stderr: "", exitCode: 0, ...parts });
const failed = (stderr: string, exitCode = 1): Result => ({ stdout: "", stderr, exitCode });

export interface StyleChoice {
	layout?: string;
	theme?: string;
}

/** An unknown layout or theme name would be written and then silently ignored, so refuse it. */
function badChoice({ layout, theme }: StyleChoice): Result | null {
	if (layout !== undefined && !layoutNames().includes(layout)) {
		return failed(`Unknown layout "${layout}". Layouts: ${layoutNames().join(", ")}.`, 2);
	}
	const themes = BUILTIN_THEMES.map((t) => t.id);
	if (theme !== undefined && !themes.includes(theme)) return failed(`Unknown theme "${theme}". Themes: ${themes.join(", ")}.`, 2);
	return null;
}

// ---------------------------------------------------------------------------
// Writing

/** The ids `outline --ids` prints, in case a list is fed back with them still on. */
const ID_COMMENT = /[ \t]*<!--[ \t]*[0-9a-f]{16}[ \t]*-->(?=\n|$)/g;

function readItems(text: string): OutlineItem[] | Result {
	const items = parseOutline(text.replace(/^﻿/, "").replace(ID_COMMENT, ""));
	return (
		items ??
		failed(
			"The outline isn't a Markdown bulleted list. Every item starts with `-`, children are indented under their parent, and there are no headings or paragraphs around the list.",
			2,
		)
	);
}

/**
 * Commit an edit, estimating sizes for the nodes that have none to trust: new ones, ones still
 * marked as estimates, and ones whose style now draws text differently. Sizes Obsidian measured
 * are otherwise kept. With `all`, every text node is estimated.
 */
export function write(input: CanvasData, edit: Edit, options: { roots?: string[]; all?: boolean } = {}): CanvasData {
	const before = new Map([...resolveStyles(input)].map(([id, info]) => [id, textMetrics(info.style)]));
	const marked = new Set(input.nodes.filter((n) => n.mindmap?.estimated === true).map((n) => n.id));
	return commit(input, edit, {
		roots: options.roots,
		estimated: true,
		sizes: (data, ids) => {
			const styles = resolveStyles(data);
			const stale = (id: string) => {
				const style = styles.get(id)?.style;
				return marked.has(id) || (style !== undefined && before.get(id) !== textMetrics(style));
			};
			return estimateSizes(data, options.all ? ids : ids.filter(stale));
		},
	});
}

/**
 * Wrap a resolver so that the embeds it can't find are listed. Without a resolver there is no vault
 * to look in, and links are written as they are.
 */
function tracked(resolve: EmbedResolver | undefined): { resolveEmbed?: EmbedResolver; missing: string[] } {
	const missing: string[] = [];
	if (!resolve) return { missing };
	return {
		missing,
		resolveEmbed: (embed) => {
			const found = resolve(embed);
			if (!found && !missing.includes(embed.link)) missing.push(embed.link);
			return found;
		},
	};
}

/** An embed naming no file would make a file node that shows "not found", so refuse the outline. */
function missingFiles(missing: string[]): Result | null {
	if (missing.length === 0) return null;
	return failed(
		[
			`${count(missing.length, "embedded file isn't", "embedded files aren't")} in the vault:`,
			...missing.map((m) => `  ${m}`),
			"Check the names (use the path from the vault's top if two files share a name), or leave them out.",
		].join("\n"),
		2,
	);
}

export interface CreateOptions extends StyleChoice, PasteOptions {
	/** Text for a new root to put the whole outline under. */
	root?: string;
}

export function create(outlineText: string, options: CreateOptions = {}): Result {
	const bad = badChoice(options);
	if (bad) return bad;
	const items = readItems(outlineText);
	if (!Array.isArray(items)) return items;
	if (options.root === undefined && items.length > 1) {
		return failed(
			`The outline has ${items.length} top-level items, and a mind map has one root. Indent them under a single item, or give the root's text with --root "<text>".`,
			2,
		);
	}
	const top = items[0] as OutlineItem;
	return build(options.root ?? top.text, options.root === undefined ? top.children : items, options);
}

/**
 * Make a mind map from a note: a branch for each heading, linking back to its section, with the
 * section's lists under it (`noteOutline`). `note` is the link text that names the note from the map.
 */
export function createFromNote(markdown: string, note: string, options: StyleChoice & PasteOptions = {}): Result {
	const bad = badChoice(options);
	if (bad) return bad;
	const top = noteOutline(markdown, note);
	if (top.children.length === 0) return failed("The note has nothing to make branches from: no headings (besides a title) and no bulleted lists.", 2);
	return build(top.text, top.children, options);
}

function build(rootText: string, children: OutlineItem[], options: StyleChoice & PasteOptions): Result {
	const { newId } = options;
	const { resolveEmbed, missing } = tracked(options.resolveEmbed);
	const made = newMindmap({ text: rootText, layout: options.layout ?? DEFAULT_LAYOUT, newId });
	const data = write(
		made.data,
		(d) => pasteOutline(setTheme(d, options.theme ?? DEFAULT_THEME), made.focus as string, children, { newId, resolveEmbed }).data,
		{ all: true },
	);
	const files = data.nodes.filter((n) => n.type === "file").length;
	return missingFiles(missing) ?? done({ data, stdout: `${data.nodes.length} nodes${files > 0 ? `, ${count(files, "file")}` : ""}.` });
}

// ---------------------------------------------------------------------------
// Addressing nodes

function nodeMap(data: CanvasData): Map<string, CanvasNode> {
	return new Map(data.nodes.map((n) => [n.id, n]));
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " / ");
const comparable = (text: string) => text.trim().toLowerCase();

/** "Root > Branch > Node", for telling apart nodes with the same text. */
function pathOf(forest: Forest, nodes: Map<string, CanvasNode>, id: string): string {
	const path: string[] = [];
	for (let current: string | null = id; current !== null; current = forest.nodes.get(current)?.parent ?? null) {
		path.unshift(oneLine(nodeOutlineText(nodes.get(current) as CanvasNode)));
	}
	return path.join(" > ");
}

function editDistance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) {
			next.push(Math.min((next[j - 1] as number) + 1, (row[j] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1)));
		}
		row = next;
	}
	return row[b.length] as number;
}

/** The node named by an id, or by text that only one node has. */
export function findNode(data: CanvasData, wanted: string, forest: Forest = buildForest(data)): { id: string } | { error: string } {
	if (forest.nodes.has(wanted)) return { id: wanted };
	const nodes = nodeMap(data);
	const texts = [...forest.nodes.keys()].map((id) => ({ id, text: comparable(nodeOutlineText(nodes.get(id) as CanvasNode)) }));
	const target = comparable(wanted);
	const matches = texts.filter((t) => t.text === target);
	const list = (ids: string[]) => ids.map((id) => `  ${id}  ${pathOf(forest, nodes, id)}`).join("\n");
	if (matches.length === 1) return { id: (matches[0] as { id: string }).id };
	if (matches.length > 1) {
		return { error: `${matches.length} nodes have the text "${wanted}". Use one of their ids:\n${list(matches.map((m) => m.id))}` };
	}
	const score = (text: string) =>
		target !== "" && text !== "" && (text.includes(target) || target.includes(text)) ? 0 : editDistance(target, text) / Math.max(target.length, text.length, 1);
	const nearest = texts
		.map((t) => ({ ...t, score: score(t.text) }))
		.sort((a, b) => a.score - b.score)
		.slice(0, 5);
	return { error: `No node has the id or text "${wanted}". The nearest are:\n${list(nearest.map((n) => n.id))}` };
}

// ---------------------------------------------------------------------------
// Editing

const CONVERT_HINT = "`mindmap convert` makes it one, if its nodes and arrows form trees.";
const NOT_A_MINDMAP = `Not a mind map: the canvas has no top-level \`mindmap\` key. ${CONVERT_HINT}`;

/** Add an outline under a node, as pasting it onto the node does in Obsidian. */
export function add(data: CanvasData, under: string, outlineText: string, options: PasteOptions = {}): Result {
	if (!isMindmap(data)) return failed(NOT_A_MINDMAP);
	const items = readItems(outlineText);
	if (!Array.isArray(items)) return items;
	const forest = buildForest(data);
	const found = findNode(data, under, forest);
	if ("error" in found) return failed(found.error);
	const root = forest.nodes.get(found.id)?.root as string;
	const { resolveEmbed, missing } = tracked(options.resolveEmbed);
	const out = write(data, (d) => pasteOutline(normalize(d).data, found.id, items, { ...options, resolveEmbed }).data, { roots: [root] });
	const notFound = missingFiles(missing);
	if (notFound) return notFound;
	const added = subtreeIds(buildForest(out), found.id).length - subtreeIds(forest, found.id).length;
	return done({ data: out, stdout: `Added ${count(added, "node")} under ${pathOf(forest, nodeMap(data), found.id)}.` });
}

/** Make an ordinary canvas that is already one or more trees into a mind map. */
export function convert(data: CanvasData, options: StyleChoice & OpOptions = {}): Result {
	const bad = badChoice(options);
	if (bad) return bad;
	if (isMindmap(data)) return failed("The canvas is already a mind map. `mindmap relayout` changes its layout or theme.");
	const result = convertToMindmap(data, { layout: options.layout ?? DEFAULT_LAYOUT, newId: options.newId });
	if (!result.ok) {
		// The model says what it does with a group in a mind map; here the group is why there is no map.
		const labels = new Map(data.nodes.map((n) => [n.id, typeof n.label === "string" ? n.label : n.id]));
		const reasons = result.issues.map((i) => (i.kind === "group" ? `Group "${labels.get(i.nodeId ?? "")}": a mind map can't contain groups.` : i.message));
		return failed(["This canvas isn't a clean set of trees, so it can't be converted:", ...reasons.map((r) => `  ${r}`)].join("\n"));
	}
	const themed = setTheme(result.data, options.theme ?? themeOf(result.data).id);
	// The canvas's own colours are kept as overrides: adopt them against the converted tree.
	const out = write(data, () => adoptColors(themed), { all: true });
	const forest = buildForest(out);
	return done({
		data: out,
		stdout: [`${count(forest.nodes.size, "node")} in ${count(forest.roots.length, "tree")}.`, ...result.issues.map((i) => i.message)].join("\n"),
	});
}

/**
 * Lay out every tree again, repairing the tree data, and optionally change the layout or theme.
 * With `unpin`, nodes pinned in place are released first, so layout places them too.
 */
export function relayout(data: CanvasData, options: StyleChoice & { unpin?: boolean } = {}): Result {
	const bad = badChoice(options);
	if (bad) return bad;
	if (!isMindmap(data)) return failed(NOT_A_MINDMAP);
	const { layout, theme, unpin } = options;
	const out = write(data, (d) => {
		let next = normalize(d).data;
		if (unpin) next = unpinAll(next).data;
		if (layout !== undefined) next = setLayout(next, layout).data;
		if (theme !== undefined) next = setTheme(next, theme);
		return next;
	});
	return done({ data: out, stdout: `Laid out ${count(buildForest(out).nodes.size, "node")}.` });
}

// ---------------------------------------------------------------------------
// Reading

export interface OutlineOptions {
	/** Only this node (by id or text) and its subtree. */
	node?: string;
	/** End each item's first line with its node id. */
	ids?: boolean;
	json?: boolean;
	/** Write an OPML 2.0 document instead of a Markdown list. */
	opml?: boolean;
	/** The OPML document's title. */
	title?: string;
}

export interface OutlineNode {
	id: string;
	text: string;
	children: OutlineNode[];
}

export function outline(data: CanvasData, options: OutlineOptions = {}): Result {
	const forest = buildForest(data);
	const nodes = nodeMap(data);
	let roots = forest.roots;
	if (options.node !== undefined) {
		const found = findNode(data, options.node, forest);
		if ("error" in found) return failed(found.error);
		roots = [found.id];
	}
	const note = isMindmap(data) ? "" : `This canvas isn't a mind map yet. ${CONVERT_HINT}`;
	if (options.opml) return done({ stdout: canvasOpml(data, { roots, title: options.title }, forest).trimEnd(), stderr: note });
	const tree = (id: string): OutlineNode => ({
		id,
		text: nodeOutlineText(nodes.get(id) as CanvasNode),
		children: (forest.nodes.get(id)?.children ?? []).map(tree),
	});
	const trees = roots.map(tree);
	if (options.json) return done({ stdout: JSON.stringify(options.node === undefined ? trees : trees[0], null, 2), stderr: note });

	// The same layout as `canvasOutline`, so that it reads back as the same trees.
	const lines: string[] = [];
	const walk = (node: OutlineNode, depth: number) => {
		const indent = "\t".repeat(depth);
		const [first = "", ...rest] = node.text.split("\n");
		const mark = options.ids ? ` <!-- ${node.id} -->` : "";
		lines.push(`${indent}- ${first}`.trimEnd() + mark);
		for (const line of rest) lines.push(line.trim() === "" ? "" : `${indent}  ${line.trim()}`);
		for (const child of node.children) walk(child, depth + 1);
	};
	for (const node of trees) walk(node, 0);
	return done({ stdout: lines.join("\n"), stderr: note });
}

// ---------------------------------------------------------------------------
// Checking

export interface ValidateOptions {
	/** The headings of the note a link names, or null if there is no such note. Without it, links to headings aren't checked. */
	headingsOf?: (note: string) => readonly NoteHeading[] | null;
}

/** Links to a note's heading (`[[Note#Heading|↗]]`) that lead nowhere. */
function brokenSectionLinks(data: CanvasData, headingsOf: NonNullable<ValidateOptions["headingsOf"]>): string[] {
	const problems: string[] = [];
	for (const node of data.nodes) {
		if (node.type !== "text" || typeof node.text !== "string") continue;
		for (const link of sectionLinks(node.text)) {
			if (link.note === "") continue;
			const headings = headingsOf(link.note);
			const where = `Node ${node.id} ("${oneLine(node.text)}")`;
			if (headings === null) problems.push(`${where} links to the note "${link.note}", which isn't in the vault.`);
			else if (!hasHeading(headings, link.heading)) problems.push(`${where} links to the heading "${link.heading}", which "${link.note}" doesn't have.`);
		}
	}
	return problems;
}

/** Report anything the plugin would have to repair, and links to headings that lead nowhere. */
export function validate(data: CanvasData, options: ValidateOptions = {}): Result {
	if (!isMindmap(data)) return failed(NOT_A_MINDMAP, 2);
	const forest = buildForest(data);
	const problems = forest.issues.map((issue) => issue.message);

	if (normalize(data).changed) {
		problems.push("Tree data is missing or out of date (edge marks, sibling order or sides). `mindmap relayout` repairs it.");
	}

	const laid = layoutCanvas(data).data;
	if (laid !== data) {
		const at = nodeMap(data);
		const moved = laid.nodes.filter((n) => n.x !== at.get(n.id)?.x || n.y !== at.get(n.id)?.y).length;
		if (moved > 0) problems.push(`${count(moved, "node is", "nodes are")} not where layout would put ${moved === 1 ? "it" : "them"}. \`mindmap relayout\` lays the map out.`);
	}

	// Colours set by hand are kept (as the plugin keeps them), so only missing ones are reported.
	const baked = bakeColors(adoptColors(data));
	const colours = (items: { id: string; color?: string }[]) => new Map(items.map((i) => [i.id, i.color]));
	const nodeColors = colours(data.nodes);
	const edgeColors = colours(data.edges);
	const uncoloured =
		baked.nodes.filter((n) => n.color !== nodeColors.get(n.id)).length + baked.edges.filter((e) => e.color !== edgeColors.get(e.id)).length;
	if (uncoloured > 0) problems.push(`${count(uncoloured, "node or edge lacks", "nodes and edges lack")} the theme's colour. \`mindmap relayout\` writes the colours.`);

	if (options.headingsOf) problems.push(...brokenSectionLinks(data, options.headingsOf));

	if (problems.length > 0) return { stdout: problems.join("\n"), stderr: "", exitCode: 1 };
	return done({ stdout: `Valid mind map: ${count(forest.nodes.size, "node")} in ${count(forest.roots.length, "tree")}.` });
}
