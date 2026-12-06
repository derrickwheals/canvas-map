/**
 * Layout modes (proposal section 5). Each mode is one function registered by name, so a new mode
 * is added without touching the rest of the code. Version 1 ships `balanced` (the default),
 * `right`, `left` and `down`.
 *
 * A mode places one subtree around an anchor that doesn't move: a root, or a pinned node.
 */

import type { Forest } from "../model";
import type { LayoutMode } from "../types";
import { tidyLayout, type TidyNode, type TidySpacing } from "./tidy";

export interface Size {
	width: number;
	height: number;
}

export interface Point {
	x: number;
	y: number;
}

export type Spacing = TidySpacing;

export interface LayoutInput {
	forest: Forest;
	/** The node the layout is anchored at. Its position is kept. */
	anchor: string;
	/** Current top-left position of a node. */
	position(id: string): Point;
	size(id: string): Size;
	/** The children to lay out under a node, in order: visible ones that aren't pinned. */
	children(id: string): string[];
	spacing: Spacing;
}

/** Returns the top-left position of the anchor and every node placed under it. */
export type LayoutFn = (input: LayoutInput) => Map<string, Point>;

export type Growth = "right" | "left" | "down";

/** Lay out the anchor's subtree growing in one direction. `only` limits the anchor's own children. */
export function grow(input: LayoutInput, direction: Growth, only?: string[]): Map<string, Point> {
	const vertical = direction === "down";
	const build = (id: string, children: string[]): TidyNode => {
		const { width, height } = input.size(id);
		return {
			id,
			breadth: vertical ? width : height,
			length: vertical ? height : width,
			children: children.map((c) => build(c, input.children(c))),
		};
	};
	const placements = tidyLayout(build(input.anchor, only ?? input.children(input.anchor)), input.spacing);

	const anchor = input.position(input.anchor);
	const anchorSize = input.size(input.anchor);
	const out = new Map<string, Point>();
	for (const [id, { main, cross }] of placements) {
		const { width, height } = input.size(id);
		if (direction === "down") {
			out.set(id, { x: anchor.x + anchorSize.width / 2 + cross - width / 2, y: anchor.y + main });
		} else if (direction === "right") {
			out.set(id, { x: anchor.x + main, y: anchor.y + anchorSize.height / 2 + cross - height / 2 });
		} else {
			out.set(id, { x: anchor.x + anchorSize.width - main - width, y: anchor.y + anchorSize.height / 2 + cross - height / 2 });
		}
	}
	return out;
}

/** The direction a non-root anchor grows in a sideways layout: the side its branch is on. */
function sideOf(input: LayoutInput): Growth {
	return input.forest.nodes.get(input.anchor)?.side === "left" ? "left" : "right";
}

const balanced: LayoutFn = (input) => {
	const tree = input.forest.nodes.get(input.anchor);
	if (!tree || tree.parent !== null) return grow(input, sideOf(input));
	// A root: each side is its own tidy tree, both centred on the root.
	const children = input.children(input.anchor);
	const onSide = (side: "left" | "right") => children.filter((c) => (input.forest.nodes.get(c)?.side ?? "right") === side);
	const right = grow(input, "right", onSide("right"));
	for (const [id, point] of grow(input, "left", onSide("left"))) right.set(id, point);
	return right;
};

const LAYOUTS = new Map<string, LayoutFn>([
	["balanced", balanced],
	["right", (input) => grow(input, "right")],
	["left", (input) => grow(input, "left")],
	["down", (input) => grow(input, "down")],
]);

export function registerLayout(name: string, fn: LayoutFn): void {
	LAYOUTS.set(name, fn);
}

export function layoutNames(): string[] {
	return [...LAYOUTS.keys()];
}

/** The layout function for a mode. An unknown name falls back to `balanced`. */
export function layoutFor(mode: LayoutMode): LayoutFn {
	return LAYOUTS.get(mode) ?? balanced;
}
