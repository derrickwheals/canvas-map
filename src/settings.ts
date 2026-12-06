import { withDefaults, type Bindings } from "./core/keymap";

export interface MindmapSettings {
	bindings: Bindings;
}

/** Settings as stored, with anything missing (or from an older version) filled in. */
export function loadSettings(stored: unknown): MindmapSettings {
	const raw = (typeof stored === "object" && stored !== null ? stored : {}) as { bindings?: Record<string, unknown> };
	return { bindings: withDefaults(raw.bindings) };
}
