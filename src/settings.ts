import { FIT_DEFAULTS } from "./core/estimate";
import { withDefaults, type Bindings } from "./core/keymap";
import { DEFAULTS } from "./core/ops";
import { DEFAULT_THEME } from "./core/style";
import { DEFAULT_LAYOUT, type LayoutMode } from "./core/types";
import type { ToolbarMode } from "./ui/mobile-toolbar";

export interface MindmapSettings {
	bindings: Bindings;
	/** Layout for new mind maps. */
	defaultLayout: LayoutMode;
	/** Gap between a parent and its children, in canvas units. A canvas can override it. */
	levelGap: number;
	/** Gap between neighbouring branches, in canvas units. A canvas can override it. */
	siblingGap: number;
	/** Theme for new mind maps (and for converted canvases). */
	defaultTheme: string;
	/** Fit text nodes to their text. */
	autoFit: boolean;
	/** The widest a text node grows before its text wraps. */
	maxNodeWidth: number;
	/** Animate nodes to their new places when the layout changes. */
	animate: boolean;
	/** When to show the touch toolbar for a selected node: on phones and tablets, always or never. */
	toolbar: ToolbarMode;
}

export const MIN_NODE_WIDTH = FIT_DEFAULTS.minWidth;

export const DEFAULT_SETTINGS: Omit<MindmapSettings, "bindings"> = {
	defaultLayout: DEFAULT_LAYOUT,
	levelGap: DEFAULTS.levelGap,
	siblingGap: DEFAULTS.siblingGap,
	defaultTheme: DEFAULT_THEME,
	autoFit: true,
	maxNodeWidth: FIT_DEFAULTS.maxWidth,
	animate: true,
	toolbar: "mobile",
};

const TOOLBAR_MODES: readonly ToolbarMode[] = ["mobile", "always", "never"];

function number(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Settings as stored, with anything missing, invalid (or from an older version) filled in. */
export function loadSettings(stored: unknown): MindmapSettings {
	const raw = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
	const d = DEFAULT_SETTINGS;
	return {
		bindings: withDefaults(raw.bindings as Record<string, unknown> | undefined),
		defaultLayout: typeof raw.defaultLayout === "string" && raw.defaultLayout !== "" ? raw.defaultLayout : d.defaultLayout,
		levelGap: number(raw.levelGap, d.levelGap, 0, 1000),
		siblingGap: number(raw.siblingGap, d.siblingGap, 0, 1000),
		defaultTheme: typeof raw.defaultTheme === "string" && raw.defaultTheme !== "" ? raw.defaultTheme : d.defaultTheme,
		autoFit: typeof raw.autoFit === "boolean" ? raw.autoFit : d.autoFit,
		maxNodeWidth: number(raw.maxNodeWidth, d.maxNodeWidth, MIN_NODE_WIDTH, 2000),
		animate: typeof raw.animate === "boolean" ? raw.animate : d.animate,
		toolbar: TOOLBAR_MODES.includes(raw.toolbar as ToolbarMode) ? (raw.toolbar as ToolbarMode) : d.toolbar,
	};
}
