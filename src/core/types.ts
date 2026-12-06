/**
 * JSON Canvas 1.0 document types, plus the plugin's namespaced `mindmap` extension keys.
 *
 * Every type has an index signature so that keys we don't know about (from Obsidian, other
 * plugins or a future spec) survive a round trip through the core untouched.
 */

export type NodeSide = "top" | "right" | "bottom" | "left";
export type EdgeEnd = "none" | "arrow";

/** The side of the root a first-level branch grows towards. */
export type BranchSide = "left" | "right";

/** Layout modes. Version 1 ships these four; others can be registered by name later. */
export type LayoutMode = "balanced" | "right" | "left" | "down" | (string & {});

export const DEFAULT_LAYOUT: LayoutMode = "balanced";

/** Top-level `mindmap` key: marks the canvas as a mind map. */
export interface CanvasMindmap {
	version: 1;
	theme?: string;
	layout?: LayoutMode;
	styleRules?: unknown[];
	/** Spacing overrides for this canvas, in canvas units. */
	spacing?: { levelGap?: number; siblingGap?: number };
	[key: string]: unknown;
}

/** Per-node `mindmap` key. */
export interface NodeMindmap {
	/** Explicitly marks a root. A marked root never gets a tree parent. */
	role?: "root";
	/** Position among siblings, 0-based and contiguous once the core has touched the list. */
	order?: number;
	/** Stored only on first-level nodes, and only in balanced layout. Deeper nodes inherit it. */
	side?: BranchSide;
	collapsed?: boolean;
	style?: Record<string, unknown>;
	/** Keep this node where it is: layout places its subtree from it and leaves it out of its siblings. */
	pinned?: boolean;
	/** The node's size is a guess made without Obsidian. The plugin measures it and clears this. */
	estimated?: boolean;
	/** On a root only: this tree's layout, overriding the canvas's `mindmap.layout`. */
	layout?: LayoutMode;
	[key: string]: unknown;
}

/** Per-edge `mindmap` key. */
export interface EdgeMindmap {
	/** true: a tree edge (parent -> child). false: a relation. Missing: inferred. */
	tree?: boolean;
	[key: string]: unknown;
}

export type CanvasNodeType = "text" | "file" | "link" | "group" | (string & {});

export interface CanvasNode {
	id: string;
	type: CanvasNodeType;
	x: number;
	y: number;
	width: number;
	height: number;
	color?: string;
	text?: string;
	file?: string;
	subpath?: string;
	url?: string;
	label?: string;
	mindmap?: NodeMindmap;
	[key: string]: unknown;
}

export interface CanvasEdge {
	id: string;
	fromNode: string;
	toNode: string;
	fromSide?: NodeSide;
	toSide?: NodeSide;
	fromEnd?: EdgeEnd;
	toEnd?: EdgeEnd;
	color?: string;
	label?: string;
	mindmap?: EdgeMindmap;
	[key: string]: unknown;
}

export interface CanvasData {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
	mindmap?: CanvasMindmap;
	[key: string]: unknown;
}
