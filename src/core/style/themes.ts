/**
 * Built-in themes (proposal section 6.3). A theme is a palette plus a default style for each role.
 * With `branchColors`, each first-level branch takes the next palette colour and passes it down,
 * tinted lighter at deeper levels: MindNode's signature look.
 */

import { PRESETS } from "./color";
import type { Style } from "./types";

export type Role = "root" | "main" | "sub" | "leaf";

export interface Theme {
	id: string;
	name: string;
	/** Branch colours, in order. */
	palette: string[];
	/** Give each first-level branch its own palette colour. */
	branchColors: boolean;
	/** What deeper levels are tinted towards: the theme's background. */
	background: string;
	/** How much each level below the first is tinted towards the background, and the most it ever is. */
	tint: { step: number; max: number };
	roles: Record<Role, Style>;
}

const presets = ["1", "2", "3", "4", "5", "6"].map((p) => PRESETS[p] as string);

export const BUILTIN_THEMES: readonly Theme[] = [
	{
		id: "classic",
		name: "Classic",
		// Exactly the spec's presets, so first-level colours bake to presets and follow the viewer's theme.
		palette: [presets[5], presets[0], presets[3], presets[1], presets[4], presets[2]] as string[],
		branchColors: true,
		background: "#ffffff",
		tint: { step: 0.3, max: 0.6 },
		roles: {
			root: { shape: "pill", fontSize: 22, fontWeight: 700, borderWidth: 3, color: "#5c5c5c", edgeWidth: 4 },
			main: { shape: "rounded", fontSize: 17, fontWeight: 600, borderWidth: 2, color: "branch", edgeColor: "branch", edgeWidth: 3, edgeStyle: "elbow" },
			sub: { shape: "rounded", fontSize: 15, borderWidth: 2, color: "branch", edgeColor: "branch", edgeWidth: 2, edgeStyle: "elbow" },
			leaf: { shape: "rounded", fontSize: 14, borderWidth: 2, color: "branch", edgeColor: "branch", edgeWidth: 2, edgeStyle: "elbow" },
		},
	},
	{
		id: "minimal",
		name: "Minimal",
		palette: ["#8a8a8a"],
		branchColors: false,
		background: "#ffffff",
		tint: { step: 0, max: 0 },
		roles: {
			root: { shape: "rounded", fontSize: 20, fontWeight: 700, borderWidth: 2, color: "#8a8a8a", edgeColor: "#8a8a8a", edgeWidth: 2 },
			main: { shape: "none", fontSize: 16, fontWeight: 600, borderWidth: 0, edgeColor: "#8a8a8a", edgeWidth: 1.5 },
			sub: { shape: "none", fontSize: 14, borderWidth: 0, edgeColor: "#8a8a8a", edgeWidth: 1 },
			leaf: { shape: "none", fontSize: 14, borderWidth: 0, edgeColor: "#8a8a8a", edgeWidth: 1 },
		},
	},
	{
		id: "dark-ink",
		name: "Dark Ink",
		palette: ["#ff6b6b", "#ffb347", "#ffe066", "#69db7c", "#4dabf7", "#b197fc"],
		branchColors: true,
		background: "#1e1e1e",
		tint: { step: 0.25, max: 0.5 },
		roles: {
			root: { shape: "pill", fontSize: 22, fontWeight: 700, borderWidth: 2, fill: "#2b2b2b", textColor: "#f2f2f2", color: "#f2f2f2", edgeWidth: 4 },
			main: { shape: "rounded", fontSize: 17, fontWeight: 600, borderWidth: 2, fill: "branch", textColor: "#111111", color: "branch", edgeColor: "branch", edgeWidth: 3 },
			sub: { shape: "rounded", fontSize: 15, borderWidth: 2, color: "branch", edgeColor: "branch", edgeWidth: 2 },
			leaf: { shape: "rounded", fontSize: 14, borderWidth: 2, color: "branch", edgeColor: "branch", edgeWidth: 1.5 },
		},
	},
	{
		id: "high-contrast",
		name: "High Contrast",
		palette: ["#000000"],
		branchColors: false,
		background: "#ffffff",
		tint: { step: 0, max: 0 },
		roles: {
			root: { shape: "rect", fontSize: 24, fontWeight: 800, borderWidth: 4, fill: "#000000", textColor: "#ffffff", color: "#000000", edgeColor: "#000000", edgeWidth: 4 },
			main: { shape: "rect", fontSize: 18, fontWeight: 700, borderWidth: 3, color: "#000000", edgeColor: "#000000", edgeWidth: 3 },
			sub: { shape: "rect", fontSize: 16, fontWeight: 600, borderWidth: 2, color: "#000000", edgeColor: "#000000", edgeWidth: 2 },
			leaf: { shape: "rounded", fontSize: 16, fontWeight: 600, borderWidth: 2, color: "#000000", edgeColor: "#000000", edgeWidth: 2 },
		},
	},
];

export const DEFAULT_THEME = "classic";

/** Look up a theme by id: the given (user) themes first, then the built-ins, then the default. */
export function themeById(id: string | undefined, extra: readonly Theme[] = []): Theme {
	const all = [...extra, ...BUILTIN_THEMES];
	return all.find((t) => t.id === id) ?? all.find((t) => t.id === DEFAULT_THEME) ?? (BUILTIN_THEMES[0] as Theme);
}
