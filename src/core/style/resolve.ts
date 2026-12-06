/**
 * The style cascade (proposal section 6.2). For each node in a tree, later layers win:
 *
 * 1. the theme's default for the node's role (root, main, sub or leaf),
 * 2. depth rules, in file order,
 * 3. branch rules (any rule with `branchOf`), in file order,
 * 4. the node's own `mindmap.style`.
 *
 * `"branch"` in a colour means the branch colour. Each first-level branch takes the next palette
 * colour (when the theme colours branches) and passes it down, tinted towards the theme's background
 * at each deeper level. A branch rule that sets a concrete `color` gives its subtree a new branch
 * colour from that node down: the named node gets the colour itself, and its descendants get it
 * wherever their style says `"branch"`, tinted by their distance from the named node. Every other
 * property of a branch rule applies to the whole subtree as written.
 *
 * Styles come from the file, so every value is checked: anything of the wrong type or out of range
 * is ignored, as if it weren't there.
 */

import { buildForest, type Forest, type TreeNode } from "../model";
import type { CanvasData } from "../types";
import { isColor, mix } from "./color";
import { themeById, type Role, type Theme } from "./themes";
import { EDGE_STYLES, SHAPES, type ResolvedStyle, type Style, type StyleMatch, type StyleRule } from "./types";

export interface StyleOptions {
	/** User themes (from settings), looked up before the built-ins. */
	themes?: readonly Theme[];
	/** Theme for a canvas that doesn't name one. */
	defaultTheme?: string;
}

export interface NodeStyleInfo {
	depth: number;
	role: Role;
	/** The first-level ancestor (or the node itself at depth 1); null for a root. */
	branch: string | null;
	collapsed: boolean;
	style: ResolvedStyle;
}

const COLOR_KEYS = new Set<keyof Style>(["color", "fill", "textColor", "edgeColor"]);
const NUMBER_RANGES: Partial<Record<keyof Style, [number, number]>> = {
	borderWidth: [0, 20],
	fontSize: [6, 96],
	fontWeight: [100, 900],
	edgeWidth: [0, 30],
};

/** A style from the file, keeping only valid values. Colours may be hex, a preset, or "branch". */
export function sanitizeStyle(raw: unknown): Style {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		const k = key as keyof Style;
		if (COLOR_KEYS.has(k)) {
			if (value === "branch" || isColor(value)) out[k] = value;
		} else if (k in NUMBER_RANGES) {
			const [min, max] = NUMBER_RANGES[k] as [number, number];
			if (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max) out[k] = value;
		} else if (k === "shape") {
			if (SHAPES.includes(value as never)) out[k] = value;
		} else if (k === "edgeStyle") {
			if (EDGE_STYLES.includes(value as never)) out[k] = value;
		}
	}
	return out as Style;
}

function sanitizeMatch(raw: unknown): StyleMatch | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { depth, branchOf } = raw as Record<string, unknown>;
	const match: StyleMatch = {};
	const level = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
	if (level(depth)) match.depth = depth as number;
	else if (Array.isArray(depth) && depth.length === 2 && level(depth[0]) && (depth[1] === null || level(depth[1])))
		match.depth = [depth[0] as number, depth[1] as number | null];
	else if (depth !== undefined) return null;
	if (typeof branchOf === "string") match.branchOf = branchOf;
	else if (branchOf !== undefined) return null;
	return match.depth === undefined && match.branchOf === undefined ? null : match;
}

/** The canvas's style rules, keeping only well-formed ones. */
export function styleRules(data: CanvasData): StyleRule[] {
	const raw = data.mindmap?.styleRules;
	if (!Array.isArray(raw)) return [];
	const rules: StyleRule[] = [];
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) continue;
		const match = sanitizeMatch((entry as Record<string, unknown>).match);
		if (match) rules.push({ match, style: sanitizeStyle((entry as Record<string, unknown>).style) });
	}
	return rules;
}

function depthMatches(depth: StyleMatch["depth"], value: number): boolean {
	if (depth === undefined) return true;
	if (typeof depth === "number") return value === depth;
	return value >= depth[0] && (depth[1] === null || value <= depth[1]);
}

export function roleOf(tree: TreeNode): Role {
	if (tree.depth === 0) return "root";
	if (tree.depth === 1) return "main";
	return tree.children.length > 0 ? "sub" : "leaf";
}

/** The styles that change how big a node's text renders: a size holds only while these do. */
export function textMetrics(style: ResolvedStyle): string {
	return [style.fontSize, style.fontWeight, style.borderWidth, style.shape].map((v) => v ?? "").join(",");
}

export function themeOf(data: CanvasData, options: StyleOptions = {}): Theme {
	const id = typeof data.mindmap?.theme === "string" ? data.mindmap.theme : options.defaultTheme;
	return themeById(id, options.themes);
}

/** Resolve the style of every node in a tree. Nodes outside the trees (groups) are left out. */
export function resolveStyles(data: CanvasData, options: StyleOptions = {}, forest: Forest = buildForest(data)): Map<string, NodeStyleInfo> {
	const theme = themeOf(data, options);
	const rules = styleRules(data);
	const depthRules = rules.filter((r) => r.match.branchOf === undefined);
	const branchRules = rules.filter((r) => r.match.branchOf !== undefined);
	const own = new Map<string, Style>();
	for (const node of data.nodes) if (!own.has(node.id)) own.set(node.id, sanitizeStyle(node.mindmap?.style));

	/** A new branch colour that a branch rule starts at a node. */
	const restarts = new Map<string, string>();
	for (const rule of branchRules) {
		const color = rule.style.color;
		if (rule.match.branchOf !== undefined && color !== undefined && color !== "branch") restarts.set(rule.match.branchOf, color);
	}

	const palette = theme.palette.length > 0 ? theme.palette : ["#888888"];
	const tint = (color: string, levels: number) =>
		levels <= 0 ? color : mix(color, theme.background, Math.min(theme.tint.max, theme.tint.step * levels));
	const out = new Map<string, NodeStyleInfo>();

	for (const root of forest.roots) {
		const mains = forest.nodes.get(root)?.children ?? [];
		// Top-down, carrying the branch colour, the depth it was set at, and the path from the root.
		const stack: { id: string; base: string; from: number; path: string[] }[] = [
			{ id: root, base: palette[0] as string, from: 0, path: [root] },
		];
		while (stack.length > 0) {
			const item = stack.pop() as (typeof stack)[number];
			const tree = forest.nodes.get(item.id) as TreeNode;
			let { base, from } = item;
			if (tree.depth === 1) {
				base = theme.branchColors ? (palette[mains.indexOf(tree.id) % palette.length] as string) : (palette[0] as string);
				from = 1;
			}
			const restart = restarts.get(tree.id);
			if (restart !== undefined) {
				base = restart;
				from = tree.depth;
			}
			const branchColor = tint(base, tree.depth - from);

			const role = roleOf(tree);
			const style: Style = { ...theme.roles[role] };
			for (const rule of depthRules) if (depthMatches(rule.match.depth, tree.depth)) Object.assign(style, rule.style);
			for (const rule of branchRules) {
				const at = rule.match.branchOf as string;
				if (!item.path.includes(at) || !depthMatches(rule.match.depth, tree.depth)) continue;
				const { color, ...rest } = rule.style;
				// Below the named node, a concrete colour arrives as the branch colour instead.
				Object.assign(style, at === tree.id || color === undefined || color === "branch" ? rule.style : rest);
			}
			Object.assign(style, own.get(tree.id));

			const concrete = (value: string | undefined) => (value === "branch" ? branchColor : value);
			const resolved: ResolvedStyle = {
				...style,
				color: concrete(style.color),
				fill: concrete(style.fill),
				textColor: concrete(style.textColor),
				edgeColor: concrete(style.edgeColor),
				branchColor: tree.depth === 0 && restart === undefined ? undefined : branchColor,
			};
			for (const key of Object.keys(resolved) as (keyof ResolvedStyle)[]) if (resolved[key] === undefined) delete resolved[key];
			out.set(tree.id, { depth: tree.depth, role, branch: tree.branch, collapsed: tree.collapsed, style: resolved });

			for (let i = tree.children.length - 1; i >= 0; i--) {
				const child = tree.children[i] as string;
				stack.push({ id: child, base, from, path: [...item.path, child] });
			}
		}
	}
	return out;
}
