/**
 * Editing styles (proposal section 6.3): the theme of a canvas, and the style of one node, one
 * level or one branch. The style panel and the theme command go through these.
 */

import { buildForest } from "../model";
import type { CanvasData } from "../types";
import { bakeColors } from "./bake";
import { sanitizeStyle, themeOf, type StyleOptions } from "./resolve";
import type { Style, StyleMatch } from "./types";

/** What a style change applies to: one node, every node at a depth, or a node and its subtree. */
export type StyleTarget = { kind: "node"; id: string } | { kind: "level"; depth: number } | { kind: "branch"; id: string };

/** A change to a style: a value sets the property, null removes it. */
export type StyleChange = { [K in keyof Style]?: Style[K] | null };

function sameMatch(match: unknown, target: StyleTarget): boolean {
	if (typeof match !== "object" || match === null) return false;
	const m = match as StyleMatch;
	const keys = Object.keys(m);
	if (target.kind === "level") return keys.length === 1 && m.depth === target.depth;
	if (target.kind === "branch") return keys.length === 1 && m.branchOf === target.id;
	return false;
}

function matchFor(target: StyleTarget): StyleMatch {
	return target.kind === "level" ? { depth: target.depth } : { branchOf: (target as { id: string }).id };
}

/** The style set directly on a target (not the resolved one): a node's override, or its rule's style. */
export function ownStyle(data: CanvasData, target: StyleTarget): Style {
	if (target.kind === "node") return sanitizeStyle(data.nodes.find((n) => n.id === target.id)?.mindmap?.style);
	const rules = Array.isArray(data.mindmap?.styleRules) ? data.mindmap.styleRules : [];
	const rule = rules.find((r) => typeof r === "object" && r !== null && sameMatch((r as { match?: unknown }).match, target));
	return sanitizeStyle((rule as { style?: unknown } | undefined)?.style);
}

function applyChange(style: Record<string, unknown>, change: StyleChange): Record<string, unknown> {
	const next = { ...style };
	for (const [key, value] of Object.entries(change)) {
		if (value === null || value === undefined) delete next[key];
		else next[key] = value;
	}
	// Keep only what's valid, so a bad value can't be written.
	return sanitizeStyle(next) as Record<string, unknown>;
}

/**
 * Change the style of a node, a level or a branch. Rules are matched exactly (`{ depth: n }` or
 * `{ branchOf: id }`): the existing one is updated, or a new one is added at the end; a rule left
 * empty is removed. Returns the input object itself when nothing changes.
 */
export function setStyle(data: CanvasData, target: StyleTarget, change: StyleChange): CanvasData {
	const out = structuredClone(data);
	if (target.kind === "node") {
		const node = out.nodes.find((n) => n.id === target.id);
		if (!node) return data;
		const current = typeof node.mindmap?.style === "object" && node.mindmap.style !== null ? node.mindmap.style : {};
		const next = applyChange(current, change);
		if (JSON.stringify(next) === JSON.stringify(sanitizeStyle(current))) return data;
		const meta = (node.mindmap ??= {});
		if (Object.keys(next).length === 0) delete meta.style;
		else meta.style = next;
		if (Object.keys(meta).length === 0) delete node.mindmap;
	} else {
		if (target.kind === "branch" && !buildForest(out).nodes.has(target.id)) return data;
		const mindmap = (out.mindmap ??= { version: 1 });
		const rules: unknown[] = Array.isArray(mindmap.styleRules) ? [...mindmap.styleRules] : [];
		const index = rules.findIndex((r) => typeof r === "object" && r !== null && sameMatch((r as { match?: unknown }).match, target));
		const current = index >= 0 ? ((rules[index] as { style?: Record<string, unknown> }).style ?? {}) : {};
		const next = applyChange(current, change);
		if (JSON.stringify(next) === JSON.stringify(sanitizeStyle(current))) return data;
		if (Object.keys(next).length === 0) {
			if (index >= 0) rules.splice(index, 1);
		} else if (index >= 0) {
			rules[index] = { ...(rules[index] as object), style: next };
		} else {
			rules.push({ match: matchFor(target), style: next });
		}
		if (rules.length === 0) delete mindmap.styleRules;
		else mindmap.styleRules = rules;
	}
	return out;
}

/** Set the canvas's theme. */
export function setTheme(data: CanvasData, theme: string): CanvasData {
	if (data.mindmap?.theme === theme) return data;
	return { ...data, mindmap: { ...data.mindmap, version: 1, theme } };
}

/**
 * The style step of every change: name the theme in the file if it doesn't yet (so a later change
 * of the default theme in settings doesn't restyle existing maps), then bake colours.
 * Returns the input object itself when nothing changes.
 */
export function restyle(data: CanvasData, options: StyleOptions = {}): CanvasData {
	if (!data.mindmap) return data;
	const named = typeof data.mindmap.theme === "string" ? data : setTheme(data, themeOf(data, options).id);
	return bakeColors(named, options);
}
