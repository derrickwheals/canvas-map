/** Style properties for version 1 (proposal section 6.2). */

export type Shape = "rect" | "rounded" | "pill" | "underline" | "none";
export type EdgeStyle = "curve" | "straight" | "elbow";

export const SHAPES: readonly Shape[] = ["rect", "rounded", "pill", "underline", "none"];
export const EDGE_STYLES: readonly EdgeStyle[] = ["curve", "straight", "elbow"];

/** `"branch"` in a colour property means "the branch's colour" (tinted for the node's depth). */
export interface Style {
	/** Stroke and accent colour. Baked into the node's `color` when there is no `fill`. */
	color?: string;
	/** Background. Baked into the node's `color` when set. */
	fill?: string;
	textColor?: string;
	shape?: Shape;
	borderWidth?: number;
	fontSize?: number;
	fontWeight?: number;
	/** The edge into this node from its parent. */
	edgeWidth?: number;
	edgeColor?: string;
	edgeStyle?: EdgeStyle;
}

export const STYLE_KEYS: readonly (keyof Style)[] = [
	"color",
	"fill",
	"textColor",
	"shape",
	"borderWidth",
	"fontSize",
	"fontWeight",
	"edgeWidth",
	"edgeColor",
	"edgeStyle",
];

/** `depth: n` or `depth: [min, max]` (max null: no limit); `branchOf`: that node and its subtree. */
export interface StyleMatch {
	depth?: number | [number, number | null];
	branchOf?: string;
}

export interface StyleRule {
	match: StyleMatch;
	style: Style;
}

/** A style with every colour made concrete (hex, or a preset), ready for the DOM and for baking. */
export interface ResolvedStyle extends Omit<Style, "color" | "fill" | "edgeColor"> {
	color?: string;
	fill?: string;
	edgeColor?: string;
	/** The branch colour at this node's depth, when the theme colours branches. */
	branchColor?: string;
}
