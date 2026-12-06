/**
 * Key bindings (proposal section 4): which key does what, in which mode, and how a key event is
 * matched to an action. Pure: the adapter passes in a plain description of the key event.
 *
 * A binding is written as modifiers then a key, joined with `+`: `Tab`, `Shift+Enter`,
 * `Mod+ArrowUp`, `Mod+.`. `Mod` is Cmd on macOS and Ctrl elsewhere. Keys are `KeyboardEvent.key`
 * values, plus the names `Space`, `Comma` and `Plus` for keys that would be awkward to write.
 */

/** "node": a single node is selected and not being edited. "editing": its text is being edited. */
export type KeyMode = "node" | "editing";

export type ActionId =
	| "addChild"
	| "addSibling"
	| "addSiblingBefore"
	| "promote"
	| "demote"
	| "edit"
	| "navigateUp"
	| "navigateDown"
	| "navigateLeft"
	| "navigateRight"
	| "moveUp"
	| "moveDown"
	| "toggleCollapse"
	| "deleteSubtree"
	| "duplicate"
	| "relayout"
	| "togglePin"
	| "commitAddSibling"
	| "commitAddChild"
	| "commitExit";

export interface ActionInfo {
	id: ActionId;
	mode: KeyMode;
	name: string;
	defaultKeys: string[];
	/** Holding the key down repeats the action. Off for actions that create or delete nodes. */
	repeats?: boolean;
}

export const ACTIONS: readonly ActionInfo[] = [
	{ id: "addChild", mode: "node", name: "Add child", defaultKeys: ["Tab"] },
	{ id: "addSibling", mode: "node", name: "Add sibling below", defaultKeys: ["Enter"] },
	{ id: "addSiblingBefore", mode: "node", name: "Add sibling above", defaultKeys: ["Shift+Enter"] },
	{ id: "promote", mode: "node", name: "Promote (move up a level)", defaultKeys: ["Shift+Tab"] },
	{ id: "demote", mode: "node", name: "Demote (make a child of the sibling above)", defaultKeys: [] },
	{ id: "edit", mode: "node", name: "Edit text", defaultKeys: ["Space", "F2"] },
	{ id: "navigateUp", mode: "node", name: "Select the node above", defaultKeys: ["ArrowUp"], repeats: true },
	{ id: "navigateDown", mode: "node", name: "Select the node below", defaultKeys: ["ArrowDown"], repeats: true },
	{ id: "navigateLeft", mode: "node", name: "Select the node to the left", defaultKeys: ["ArrowLeft"], repeats: true },
	{ id: "navigateRight", mode: "node", name: "Select the node to the right", defaultKeys: ["ArrowRight"], repeats: true },
	{ id: "moveUp", mode: "node", name: "Move up among siblings", defaultKeys: ["Mod+ArrowUp"], repeats: true },
	{ id: "moveDown", mode: "node", name: "Move down among siblings", defaultKeys: ["Mod+ArrowDown"], repeats: true },
	{ id: "toggleCollapse", mode: "node", name: "Fold or unfold", defaultKeys: ["Mod+."] },
	{ id: "deleteSubtree", mode: "node", name: "Delete node and its subtree", defaultKeys: ["Delete", "Backspace"] },
	{ id: "duplicate", mode: "node", name: "Duplicate subtree", defaultKeys: ["Mod+D"] },
	{ id: "relayout", mode: "node", name: "Re-run layout", defaultKeys: ["Mod+Shift+L"] },
	{ id: "togglePin", mode: "node", name: "Pin or unpin position", defaultKeys: [] },
	{ id: "commitAddSibling", mode: "editing", name: "Save and add sibling", defaultKeys: ["Enter"] },
	{ id: "commitAddChild", mode: "editing", name: "Save and add child", defaultKeys: ["Tab"] },
	{ id: "commitExit", mode: "editing", name: "Save and stop editing", defaultKeys: ["Escape"] },
];

const ACTION_BY_ID = new Map(ACTIONS.map((a) => [a.id, a] as const));

export function actionInfo(id: ActionId): ActionInfo {
	const info = ACTION_BY_ID.get(id);
	if (!info) throw new Error(`Unknown action "${id}".`);
	return info;
}

export type Bindings = Record<ActionId, string[]>;

export function defaultBindings(): Bindings {
	return Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.defaultKeys]])) as Bindings;
}

/** Fill in any action missing from stored settings (for example, one added in a later version). */
export function withDefaults(stored: Partial<Record<string, unknown>> | undefined): Bindings {
	const out = defaultBindings();
	for (const action of ACTIONS) {
		const value = stored?.[action.id];
		if (Array.isArray(value) && value.every((v) => typeof v === "string")) out[action.id] = [...value];
	}
	return out;
}

// ---------------------------------------------------------------------------
// Parsing and formatting

export interface KeyCombo {
	/** Normalised key: lower case for single characters, otherwise as `KeyboardEvent.key`. */
	key: string;
	mod: boolean;
	ctrl: boolean;
	meta: boolean;
	alt: boolean;
	shift: boolean;
}

const KEY_ALIASES: Record<string, string> = {
	space: " ",
	spacebar: " ",
	comma: ",",
	plus: "+",
	esc: "Escape",
	escape: "Escape",
	enter: "Enter",
	return: "Enter",
	tab: "Tab",
	del: "Delete",
	delete: "Delete",
	backspace: "Backspace",
	up: "ArrowUp",
	down: "ArrowDown",
	left: "ArrowLeft",
	right: "ArrowRight",
	arrowup: "ArrowUp",
	arrowdown: "ArrowDown",
	arrowleft: "ArrowLeft",
	arrowright: "ArrowRight",
};

const MODIFIERS = new Set(["mod", "cmd", "command", "ctrl", "control", "meta", "alt", "option", "opt", "shift"]);

function normaliseKey(key: string): string {
	if (key.length === 1) return key.toLowerCase();
	const alias = KEY_ALIASES[key.toLowerCase()];
	if (alias !== undefined) return alias;
	// F-keys and other named keys: canonical capitalisation is the browser's ("F2", "PageUp").
	return /^f\d{1,2}$/i.test(key) ? key.toUpperCase() : key;
}

/** Parse one binding such as `Mod+Shift+ArrowUp`. Returns null if it isn't valid. */
export function parseCombo(text: string): KeyCombo | null {
	const trimmed = text.trim();
	if (trimmed === "") return null;
	// The key itself may be "+", as in "Mod++"; split on "+" only between parts.
	const parts: string[] = [];
	let current = "";
	for (const ch of trimmed) {
		if (ch === "+" && current !== "") {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	parts.push(current);
	const keyPart = parts.pop()?.trim();
	if (!keyPart) return null;
	const combo: KeyCombo = { key: normaliseKey(keyPart), mod: false, ctrl: false, meta: false, alt: false, shift: false };
	for (const raw of parts) {
		const m = raw.trim().toLowerCase();
		if (!MODIFIERS.has(m)) return null;
		if (m === "mod") combo.mod = true;
		else if (m === "cmd" || m === "command" || m === "meta") combo.meta = true;
		else if (m === "ctrl" || m === "control") combo.ctrl = true;
		else if (m === "alt" || m === "option" || m === "opt") combo.alt = true;
		else combo.shift = true;
	}
	if (MODIFIERS.has(combo.key.toLowerCase())) return null;
	return combo;
}

const KEY_NAMES: Record<string, string> = { " ": "Space", ",": "Comma", "+": "Plus" };

export function formatCombo(combo: KeyCombo): string {
	const parts: string[] = [];
	if (combo.mod) parts.push("Mod");
	if (combo.ctrl) parts.push("Ctrl");
	if (combo.meta) parts.push("Cmd");
	if (combo.alt) parts.push("Alt");
	if (combo.shift) parts.push("Shift");
	const key = KEY_NAMES[combo.key] ?? (combo.key.length === 1 ? combo.key.toUpperCase() : combo.key);
	parts.push(key);
	return parts.join("+");
}

/**
 * Parse a comma-separated list such as `Delete, Backspace`. A comma straight after `+` is a key
 * (`Mod+,`), not a separator. Returns the valid bindings and the parts that didn't parse.
 */
export function parseBindingList(text: string): { keys: string[]; invalid: string[] } {
	const items: string[] = [];
	let current = "";
	for (const ch of text) {
		if (ch === "," && current.trim() !== "" && !current.endsWith("+")) {
			items.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	items.push(current);
	const keys: string[] = [];
	const invalid: string[] = [];
	for (const item of items.map((i) => i.trim()).filter((i) => i !== "")) {
		const combo = parseCombo(item);
		if (combo) keys.push(formatCombo(combo));
		else invalid.push(item);
	}
	return { keys, invalid };
}

// ---------------------------------------------------------------------------
// Matching

/** The parts of a `KeyboardEvent` that matching needs. */
export interface KeyInput {
	key: string;
	code?: string;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	shiftKey: boolean;
}

export function matchesCombo(combo: KeyCombo, input: KeyInput, isMac: boolean): boolean {
	const wantMeta = combo.meta || (combo.mod && isMac);
	const wantCtrl = combo.ctrl || (combo.mod && !isMac);
	if (input.metaKey !== wantMeta || input.ctrlKey !== wantCtrl) return false;
	if (input.altKey !== combo.alt || input.shiftKey !== combo.shift) return false;
	if (normaliseKey(input.key) === combo.key) return true;
	// Alt (and Shift on some layouts) changes `key` for letters and digits: "∂" for Alt+D.
	// Fall back to the physical key for those.
	if (/^[a-z]$/.test(combo.key)) return input.code === `Key${combo.key.toUpperCase()}`;
	if (/^\d$/.test(combo.key)) return input.code === `Digit${combo.key}`;
	return false;
}

/** The action bound to this key in this mode, or null. Earlier actions win a conflict. */
export function resolveAction(input: KeyInput, mode: KeyMode, bindings: Bindings, isMac: boolean): ActionId | null {
	for (const action of ACTIONS) {
		if (action.mode !== mode) continue;
		for (const text of bindings[action.id] ?? []) {
			const combo = parseCombo(text);
			if (combo && matchesCombo(combo, input, isMac)) return action.id;
		}
	}
	return null;
}

export interface Conflict {
	key: string;
	mode: KeyMode;
	actions: ActionId[];
}

/** Bindings used by more than one action in the same mode. */
export function findConflicts(bindings: Bindings): Conflict[] {
	const seen = new Map<string, Conflict>();
	for (const action of ACTIONS) {
		for (const text of bindings[action.id] ?? []) {
			const combo = parseCombo(text);
			if (!combo) continue;
			const key = formatCombo(combo);
			const slot = `${action.mode}|${key}`;
			const entry = seen.get(slot) ?? { key, mode: action.mode, actions: [] };
			if (!entry.actions.includes(action.id)) entry.actions.push(action.id);
			seen.set(slot, entry);
		}
	}
	return [...seen.values()].filter((c) => c.actions.length > 1);
}
