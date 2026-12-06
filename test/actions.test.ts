import { describe, expect, it } from "vitest";
import { layoutTouched, runAction, type ActionContext } from "../src/core/actions";
import { sequentialIds } from "../src/core/ids";
import { defaultBindings, resolveAction, type KeyInput, type KeyMode } from "../src/core/keymap";
import { buildForest } from "../src/core/model";
import { rememberVisit, type NavMemory } from "../src/core/navigate";
import { newMindmap } from "../src/core/ops";
import type { CanvasData } from "../src/core/types";
import { dedent, deepFreeze, invariantViolations, mindmap, nodeById, outline } from "./helpers";

const MAP = dedent(`
	Root
	  A
	    A1
	  B <
`);

describe("runAction", () => {
	const ctx = (): ActionContext => ({ newId: sequentialIds("n") });

	it("Tab adds a child and asks to edit it", () => {
		const data = deepFreeze(mindmap(MAP));
		const out = runAction("addChild", data, "A", ctx());
		expect(out).toMatchObject({ changed: true, focus: "n1", edit: true });
		expect(outline(out!.data)).toContain("    A1\n    n1");
	});

	it("navigation selects without changing the data", () => {
		const data = deepFreeze(mindmap(MAP));
		expect(runAction("navigateRight", data, "A", ctx())).toEqual({ data, changed: false, focus: "A1", edit: false });
		// Nowhere to go: the key is still handled and the selection stays.
		expect(runAction("navigateRight", data, "A1", ctx())).toEqual({ data, changed: false, focus: "A1", edit: false });
	});

	it("an op that doesn't apply leaves the canvas alone, even if it isn't normalized", () => {
		const data = deepFreeze(mindmap(MAP, { marks: false }));
		const out = runAction("promote", data, "A", ctx());
		expect(out).toEqual({ data, changed: false, focus: "A", edit: false });
	});

	it("normalizes an unmarked canvas in the same step as the first edit", () => {
		const data = deepFreeze(mindmap(MAP, { marks: false }));
		const out = runAction("addChild", data, "A1", ctx())!;
		expect(out.changed).toBe(true);
		expect(invariantViolations(out.data)).toEqual([]);
	});

	it("deleting the root leaves nothing to focus", () => {
		const out = runAction("deleteSubtree", mindmap(MAP), "Root", ctx())!;
		expect(out.data.nodes).toEqual([]);
		expect(out.focus).toBeNull();
	});

	it("edit only moves focus; commitExit too, once the map is laid out", () => {
		const data = mindmap(MAP);
		expect(runAction("edit", data, "A", ctx())).toMatchObject({ changed: false, focus: "A", edit: true });
		const laidOut = runAction("relayout", data, "A", ctx())!.data;
		expect(runAction("commitExit", laidOut, "A", ctx())).toMatchObject({ data: laidOut, changed: false, focus: "A", edit: false });
	});

	it("commitExit lays out the tree with the edited node's new size", () => {
		const laidOut = runAction("relayout", mindmap(MAP), "A", ctx())!.data;
		const sizes = new Map([["A", { width: 300, height: 120 }]]);
		const out = runAction("commitExit", laidOut, "A", { ...ctx(), sizes })!;
		expect(out.changed).toBe(true);
		expect(nodeById(out.data, "A")).toMatchObject({ width: 300, height: 120 });
		expect(nodeById(out.data, "A1").x).toBe(nodeById(out.data, "A").x + 300 + 80);
	});

	it("structural actions lay out the tree they touched, and only that one", () => {
		const data = mindmap(MAP + "\nOther\n  O1");
		const other = { ...nodeById(data, "O1") };
		const out = runAction("addChild", data, "A1", ctx())!;
		expect(nodeById(out.data, "n1").x).toBe(nodeById(out.data, "A1").x + 160 + 80);
		expect(nodeById(out.data, "O1")).toMatchObject({ x: other.x, y: other.y });
		expect(nodeById(out.data, "Root")).toMatchObject({ x: nodeById(data, "Root").x, y: nodeById(data, "Root").y });
	});

	it("layoutTouched lays out the starting tree and the focus's tree, skipping roots that are gone", () => {
		// As after a reparent of Other's subtree under A: both trees need laying out.
		const data = mindmap(MAP + "\nOther\n  O1");
		const out = layoutTouched(data, ["Other", "Gone"], "A1");
		expect(nodeById(out, "A1").x).toBe(nodeById(out, "A").x + 160 + 80);
		expect(nodeById(out, "O1").x).toBe(nodeById(out, "Other").x + 160 + 80);
		expect(layoutTouched(data, ["Gone"], null)).toBe(data);
	});

	it("re-running layout on a laid-out tree changes nothing", () => {
		const laidOut = runAction("relayout", mindmap(MAP), "A", ctx())!.data;
		expect(runAction("relayout", laidOut, "A1", ctx())).toMatchObject({ changed: false, data: laidOut });
	});

	it("togglePin pins and unpins; unpinning puts the node back in the layout", () => {
		const laidOut = runAction("relayout", mindmap(MAP), "A", ctx())!.data;
		const pinned = runAction("togglePin", laidOut, "A", ctx())!;
		expect(nodeById(pinned.data, "A").mindmap?.pinned).toBe(true);
		const moved = structuredClone(pinned.data);
		nodeById(moved, "A").x += 500;
		const stays = runAction("relayout", moved, "A", ctx())!;
		expect(nodeById(stays.data, "A").x).toBe(nodeById(laidOut, "A").x + 500);
		const unpinned = runAction("togglePin", stays.data, "A", ctx())!;
		expect(nodeById(unpinned.data, "A").mindmap?.pinned).toBeUndefined();
		expect(nodeById(unpinned.data, "A").x).toBe(nodeById(laidOut, "A").x);
	});

	it("returns null for a node outside the trees, so the key passes through", () => {
		const data = mindmap(MAP);
		data.nodes.push({ id: "g", type: "group", x: 0, y: 0, width: 10, height: 10 });
		for (const action of ["addChild", "navigateLeft", "edit", "deleteSubtree"] as const) {
			expect(runAction(action, data, "g", ctx())).toBeNull();
		}
	});
});

/**
 * Phase 2 exit criterion, minus Obsidian: build a 3-level map from the keyboard alone. Each step
 * is a key, resolved through the default bindings, and typing is simulated by setting the text of
 * the node being edited, as the editor would.
 */
describe("keyboard session", () => {
	type Step = { key: string; shift?: boolean } | { type: string };

	function play(start: CanvasData, root: string, steps: Step[]): { data: CanvasData; selected: string; editing: boolean } {
		let data = start;
		let selected = root;
		let editing = true;
		const memory: NavMemory = new Map();
		const context: ActionContext = { newId: sequentialIds("n"), memory };
		for (const step of steps) {
			if ("type" in step) {
				if (!editing) throw new Error(`Typed "${step.type}" while not editing`);
				data = { ...data, nodes: data.nodes.map((n) => (n.id === selected ? { ...n, text: n.text + step.type } : n)) };
				continue;
			}
			const input: KeyInput = { key: step.key, shiftKey: !!step.shift, ctrlKey: false, metaKey: false, altKey: false };
			const mode: KeyMode = editing ? "editing" : "node";
			const action = resolveAction(input, mode, defaultBindings(), true);
			if (!action) throw new Error(`${step.key} does nothing in ${mode} mode`);
			const out = runAction(action, data, selected, context);
			if (!out) throw new Error(`${action} didn't apply to ${selected}`);
			data = out.data;
			editing = out.edit;
			if (out.focus !== null) selected = out.focus;
			rememberVisit(memory, buildForest(data), selected);
		}
		return { data, selected, editing };
	}

	it("builds a 3-level map", () => {
		const start = newMindmap({ newId: () => "root" });
		const { data, selected, editing } = play(start.data, "root", [
			{ type: "Project" },
			{ key: "Tab" }, // child of the root, editing
			{ type: "Research" },
			{ key: "Tab" }, // grandchild
			{ type: "Papers" },
			{ key: "Enter" }, // sibling of Papers
			{ type: "Interviews" },
			{ key: "Escape" },
			{ key: "ArrowLeft" }, // back to Research
			{ key: "ArrowLeft" }, // back to the root
			{ key: "Tab" }, // second main branch
			{ type: "Build" },
			{ key: "Escape" },
			{ key: "ArrowLeft" }, // Build went to the left (the lighter side): Left goes away from the root, and it has no children
			{ key: "ArrowRight" }, // so Right is towards the root
			{ key: "ArrowRight" }, // Research
			{ key: "ArrowRight" }, // remembered: Interviews
			{ key: "Enter", shift: true }, // sibling above Interviews
			{ type: "Notes" },
			{ key: "Escape" },
		]);
		expect(editing).toBe(false);
		expect(nodeById(data, selected).text).toBe("Notes");
		const texts = new Map(data.nodes.map((n) => [n.id, n.text ?? ""] as const));
		const render = outline(data).replace(/^(\s*)(\S+)/gm, (_, indent: string, id: string) => indent + (texts.get(id) ?? id));
		expect(render).toBe(
			dedent(`
				Project
				  Research
				    Papers
				    Notes
				    Interviews
				  Build <
			`),
		);
		expect(invariantViolations(data)).toEqual([]);
	});
});
