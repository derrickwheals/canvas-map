import { describe, expect, it } from "vitest";
import {
	ACTIONS,
	defaultBindings,
	findConflicts,
	formatCombo,
	parseBindingList,
	parseCombo,
	resolveAction,
	withDefaults,
	type KeyInput,
} from "../src/core/keymap";

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
	key: k,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	shiftKey: false,
	...mods,
});

describe("parseCombo / formatCombo", () => {
	it.each([
		["Tab", "Tab"],
		["shift+enter", "Shift+Enter"],
		["Mod+ArrowUp", "Mod+ArrowUp"],
		["mod+up", "Mod+ArrowUp"],
		["Mod+.", "Mod+."],
		["Mod+d", "Mod+D"],
		["Space", "Space"],
		["f2", "F2"],
		["Cmd+Alt+Shift+K", "Cmd+Alt+Shift+K"],
		["Ctrl+Plus", "Ctrl+Plus"],
		["Mod++", "Mod+Plus"],
		["Esc", "Escape"],
	])("%s -> %s", (input, expected) => {
		const combo = parseCombo(input);
		expect(combo).not.toBeNull();
		expect(formatCombo(combo!)).toBe(expected);
	});

	it.each(["", "Shift+", "Hyper+A", "Mod+Shift"])("rejects %j", (input) => {
		expect(parseCombo(input)).toBeNull();
	});
});

describe("parseBindingList", () => {
	it("splits on commas and normalises", () => {
		expect(parseBindingList("delete,  backspace")).toEqual({ keys: ["Delete", "Backspace"], invalid: [] });
	});

	it("treats a comma after + as a key", () => {
		expect(parseBindingList("Mod+,, Tab")).toEqual({ keys: ["Mod+Comma", "Tab"], invalid: [] });
	});

	it("reports what doesn't parse", () => {
		expect(parseBindingList("Tab, Hyper+X")).toEqual({ keys: ["Tab"], invalid: ["Hyper+X"] });
	});

	it("is empty for an empty field", () => {
		expect(parseBindingList("  ")).toEqual({ keys: [], invalid: [] });
	});
});

describe("resolveAction", () => {
	const bindings = defaultBindings();
	const mac = (input: KeyInput, mode: "node" | "editing" = "node") => resolveAction(input, mode, bindings, true);
	const win = (input: KeyInput, mode: "node" | "editing" = "node") => resolveAction(input, mode, bindings, false);

	it("maps the section 4.1 keys when a node is selected", () => {
		expect(mac(key("Tab"))).toBe("addChild");
		expect(mac(key("Enter"))).toBe("addSibling");
		expect(mac(key("Enter", { shiftKey: true }))).toBe("addSiblingBefore");
		expect(mac(key("Tab", { shiftKey: true }))).toBe("promote");
		expect(mac(key(" "))).toBe("edit");
		expect(mac(key("F2"))).toBe("edit");
		expect(mac(key("ArrowLeft"))).toBe("navigateLeft");
		expect(mac(key("ArrowUp", { metaKey: true }))).toBe("moveUp");
		expect(mac(key(".", { metaKey: true }))).toBe("toggleCollapse");
		expect(mac(key("Backspace"))).toBe("deleteSubtree");
		expect(mac(key("Delete"))).toBe("deleteSubtree");
		expect(mac(key("d", { metaKey: true }))).toBe("duplicate");
	});

	it("maps the section 4.2 keys while editing, and lets Shift+Enter through", () => {
		expect(mac(key("Enter"), "editing")).toBe("commitAddSibling");
		expect(mac(key("Tab"), "editing")).toBe("commitAddChild");
		expect(mac(key("Escape"), "editing")).toBe("commitExit");
		expect(mac(key("Enter", { shiftKey: true }), "editing")).toBeNull();
		expect(mac(key("ArrowUp"), "editing")).toBeNull();
		expect(mac(key(" "), "editing")).toBeNull();
		expect(mac(key("Backspace"), "editing")).toBeNull();
	});

	it("reads Mod as Cmd on macOS and Ctrl elsewhere", () => {
		expect(mac(key("d", { ctrlKey: true }))).toBeNull();
		expect(win(key("d", { ctrlKey: true }))).toBe("duplicate");
		expect(win(key("d", { metaKey: true }))).toBeNull();
	});

	it("needs modifiers to match exactly", () => {
		expect(mac(key("Tab", { altKey: true }))).toBeNull();
		expect(mac(key("ArrowUp", { metaKey: true, shiftKey: true }))).toBeNull();
		expect(mac(key("Enter", { metaKey: true }))).toBeNull();
	});

	it("falls back to the physical key when Alt changes the character", () => {
		const b = { ...defaultBindings(), duplicate: ["Alt+D"] };
		expect(resolveAction(key("∂", { altKey: true, code: "KeyD" }), "node", b, true)).toBe("duplicate");
	});

	it("uses custom bindings", () => {
		const b = { ...defaultBindings(), addChild: ["Insert"] };
		expect(resolveAction(key("Tab"), "node", b, true)).toBeNull();
		expect(resolveAction(key("Insert"), "node", b, true)).toBe("addChild");
	});
});

describe("bindings", () => {
	it("defaults have no conflicts and cover every action", () => {
		expect(findConflicts(defaultBindings())).toEqual([]);
		expect(Object.keys(defaultBindings()).sort()).toEqual(ACTIONS.map((a) => a.id).sort());
	});

	it("finds a key used twice in one mode, but not across modes", () => {
		const b = { ...defaultBindings(), duplicate: ["Tab"] };
		expect(findConflicts(b)).toEqual([{ key: "Tab", mode: "node", actions: ["addChild", "duplicate"] }]);
	});

	it("fills in missing or malformed stored bindings with defaults", () => {
		const b = withDefaults({ addChild: ["Insert"], addSibling: "Enter", unknown: ["X"] });
		expect(b.addChild).toEqual(["Insert"]);
		expect(b.addSibling).toEqual(["Enter"]);
		expect(b).not.toHaveProperty("unknown");
	});
});
