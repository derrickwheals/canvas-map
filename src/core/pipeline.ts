/**
 * The steps every change to a mind map goes through, shared by the plugin and the command-line
 * tool so that both write the same thing: keep colours set by hand, run the operation, bake the
 * styles, then lay out the trees it touched.
 *
 * `commit` runs all of them. It is split into `prepare` and `place` for callers that need the
 * styled data before sizes can be known: the plugin has to render it to measure its text.
 *
 * A step that every write needs belongs here, not in the plugin or the tool.
 */

import { layoutCanvas, type Size, type Spacing } from "./layout";
import { buildForest, subtreeIds } from "./model";
import { adoptColors, restyle, type StyleOptions } from "./style";
import type { CanvasData } from "./types";

export type Edit = (data: CanvasData) => CanvasData;

export interface PlaceOptions {
	/** The roots of the trees to lay out. Default: every tree. */
	roots?: Iterable<string>;
	/** Node sizes to write before laying out. */
	sizes?: ReadonlyMap<string, Size>;
	/** The sizes are guesses rather than measurements (see `layoutCanvas`). */
	estimated?: boolean;
	spacing?: Partial<Spacing>;
}

export interface CommitOptions extends Omit<PlaceOptions, "sizes"> {
	/** Node sizes, or a way to get them from the styled data and the ids of the trees to lay out. */
	sizes?: ReadonlyMap<string, Size> | ((data: CanvasData, ids: string[]) => ReadonlyMap<string, Size>);
	style?: StyleOptions;
}

/** Everything before layout: adopt hand-set colours, edit, then name the theme and bake colours. */
export function prepare(data: CanvasData, edit: Edit, style: StyleOptions = {}): CanvasData {
	return restyle(edit(adoptColors(data, style)), style);
}

/** The ids of every node in the given trees (all trees by default). */
export function treeNodeIds(data: CanvasData, roots?: Iterable<string>): string[] {
	const forest = buildForest(data);
	return [...(roots ?? forest.roots)].filter((root) => forest.nodes.has(root)).flatMap((root) => subtreeIds(forest, root));
}

/** Lay out the given trees (all by default), writing any sizes first. */
export function place(data: CanvasData, options: PlaceOptions = {}): CanvasData {
	return layoutCanvas(data, options).data;
}

/** Change a mind map with a pure function, then style it and lay out the given trees. */
export function commit(data: CanvasData, edit: Edit, options: CommitOptions = {}): CanvasData {
	const prepared = prepare(data, edit, options.style);
	const sizes = typeof options.sizes === "function" ? options.sizes(prepared, treeNodeIds(prepared, options.roots)) : options.sizes;
	return place(prepared, { ...options, sizes });
}
