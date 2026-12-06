/**
 * Baking (proposal section 2.3): write each node's resolved colour into the spec's own `color`
 * field, and each tree edge's into its edge, so a viewer without the plugin still shows a coloured
 * tree. A colour close to a preset is written as the preset, anything else as hex. A node whose
 * style has no colour has its `color` removed. Relations and groups are left alone.
 *
 * Colours set by hand (Obsidian's colour picker) are kept: before an action, `adoptColors` turns
 * any `color` that differs from what baking would write into the node's own style override.
 */

import { buildForest, type Forest } from "../model";
import type { CanvasData } from "../types";
import { canvasColor } from "./color";
import { resolveStyles, type NodeStyleInfo, type StyleOptions } from "./resolve";

/** The `color` a node should have: its fill, else its stroke colour. */
function nodeColor(info: NodeStyleInfo | undefined): string | undefined {
	const value = info?.style.fill ?? info?.style.color;
	return value === undefined ? undefined : canvasColor(value);
}

function edgeColor(info: NodeStyleInfo | undefined): string | undefined {
	const value = info?.style.edgeColor;
	return value === undefined ? undefined : canvasColor(value);
}

function setColor(target: { color?: string }, color: string | undefined): boolean {
	if (target.color === color) return false;
	if (color === undefined) delete target.color;
	else target.color = color;
	return true;
}

/** Bake resolved colours into `color` fields. Returns the input object itself when nothing changes. */
export function bakeColors(data: CanvasData, options: StyleOptions = {}, forest: Forest = buildForest(data)): CanvasData {
	const styles = resolveStyles(data, options, forest);
	const out = structuredClone(data);
	let changed = false;
	for (const node of out.nodes) {
		if (!forest.nodes.has(node.id)) continue;
		changed = setColor(node, nodeColor(styles.get(node.id))) || changed;
	}
	for (const edge of out.edges) {
		const child = forest.nodes.get(edge.toNode);
		if (!child || child.parentEdge !== edge.id) continue;
		changed = setColor(edge, edgeColor(styles.get(edge.toNode))) || changed;
	}
	return changed ? out : data;
}

/**
 * Keep colours set by hand. A tree node whose `color` differs from what baking would write gets
 * that colour as its own `style.color` (or `style.fill`, when its style fills); a tree edge's
 * becomes its child's `style.edgeColor`. A colour that was removed by hand isn't adopted: baking
 * puts it back. Returns the input object itself when nothing changes.
 */
export function adoptColors(data: CanvasData, options: StyleOptions = {}, forest: Forest = buildForest(data)): CanvasData {
	const styles = resolveStyles(data, options, forest);
	const adopted = new Map<string, Record<string, string>>();
	const adopt = (id: string, key: string, value: string) => adopted.set(id, { ...adopted.get(id), [key]: value });
	for (const node of data.nodes) {
		const info = styles.get(node.id);
		if (!info || typeof node.color !== "string" || node.color === nodeColor(info)) continue;
		if (canvasColor(node.color) === undefined) continue;
		adopt(node.id, info.style.fill !== undefined ? "fill" : "color", node.color);
	}
	for (const edge of data.edges) {
		const child = forest.nodes.get(edge.toNode);
		if (!child || child.parentEdge !== edge.id || typeof edge.color !== "string") continue;
		if (edge.color === edgeColor(styles.get(edge.toNode)) || canvasColor(edge.color) === undefined) continue;
		adopt(edge.toNode, "edgeColor", edge.color);
	}
	if (adopted.size === 0) return data;
	const out = structuredClone(data);
	for (const node of out.nodes) {
		const add = adopted.get(node.id);
		if (!add) continue;
		const meta = (node.mindmap ??= {});
		const current = typeof meta.style === "object" && meta.style !== null ? meta.style : {};
		meta.style = { ...current, ...add };
	}
	return out;
}
