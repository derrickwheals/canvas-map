import { describe, expect, it } from "vitest";
import { sequentialIds } from "../src/core/ids";
import { layoutCanvas, type Size } from "../src/core/layout";
import { addChild, convertToMindmap, normalize } from "../src/core/ops";
import { commit, place, prepare, treeNodeIds } from "../src/core/pipeline";
import { adoptColors, restyle, setTheme } from "../src/core/style";
import type { CanvasData } from "../src/core/types";
import { deepFreeze, loadFixture, mindmap, nodeById } from "./helpers";

/** The steps `commit` replaces, called one by one, as the plugin used to. */
function byHand(data: CanvasData, edit: (d: CanvasData) => CanvasData, sizes?: Map<string, Size>, roots?: string[]): CanvasData {
	const changed = restyle(edit(adoptColors(data)));
	return layoutCanvas(changed, { roots, sizes }).data;
}

const spike = () => loadFixture("spike.canvas");
const sample = () => {
	const converted = convertToMindmap({ ...loadFixture("sample.canvas"), nodes: loadFixture("sample.canvas").nodes.filter((n) => n.type !== "group") });
	if (!converted.ok) throw new Error("the sample should convert");
	return converted.data;
};
const two = () => mindmap("A\n  B\n    C\n  D <\nE\n  F");

describe("commit", () => {
	it.each([
		["spike", spike],
		["sample", sample],
		["two trees", two],
	])("matches the steps called one by one (%s)", (_name, load) => {
		const data = deepFreeze(load());
		const root = data.nodes.find((n) => n.mindmap?.role === "root") ?? data.nodes[0];
		const edit = (d: CanvasData) => addChild(normalize(d, { newId: sequentialIds("e") }).data, root!.id, { newId: sequentialIds("x"), text: "New" }).data;
		const sizes = new Map<string, Size>([["x1", { width: 99.5, height: 40 }]]);
		expect(commit(data, edit, { sizes })).toEqual(byHand(data, edit, sizes));
	});

	it("lays out only the given trees", () => {
		const data = two();
		const moved = structuredClone(data);
		nodeById(moved, "C").x = 9999;
		nodeById(moved, "F").x = 9999;
		const out = commit(moved, (d) => d, { roots: ["A"] });
		expect(nodeById(out, "C").x).not.toBe(9999);
		expect(nodeById(out, "F").x).toBe(9999);
	});

	it("asks for sizes with the styled data and the ids of the trees to lay out", () => {
		const out = commit(two(), (d) => setTheme(d, "minimal"), {
			roots: ["E"],
			sizes: (data, ids) => {
				expect(data.mindmap?.theme).toBe("minimal");
				expect(ids).toEqual(["E", "F"]);
				return new Map([["F", { width: 123, height: 45 }]]);
			},
		});
		expect(nodeById(out, "F")).toMatchObject({ width: 123, height: 45 });
	});

	it("keeps a colour set by hand", () => {
		const data = two();
		nodeById(data, "B").color = "#123456";
		expect(nodeById(commit(data, (d) => d), "B").mindmap?.style).toEqual({ color: "#123456" });
	});

	it("is prepare followed by place", () => {
		const data = two();
		expect(commit(data, (d) => d)).toEqual(place(prepare(data, (d) => d)));
		expect(treeNodeIds(data)).toEqual(["A", "B", "C", "D", "E", "F"]);
		expect(treeNodeIds(data, ["E", "nope"])).toEqual(["E", "F"]);
	});

	it("marks nodes given estimated sizes, and unmarks them when measured", () => {
		const sizes = new Map<string, Size>([["B", { width: 100, height: 40 }]]);
		const guessed = commit(two(), (d) => d, { sizes, estimated: true });
		expect(nodeById(guessed, "B").mindmap).toMatchObject({ estimated: true, order: 0 });
		expect(nodeById(guessed, "C").mindmap?.estimated).toBeUndefined();
		// Layout without a size for the node leaves the mark alone.
		expect(nodeById(commit(guessed, (d) => d), "B").mindmap?.estimated).toBe(true);
		const measured = commit(guessed, (d) => d, { sizes });
		expect(nodeById(measured, "B").mindmap).not.toHaveProperty("estimated");
		expect(nodeById(normalize(guessed).data, "B").mindmap?.estimated).toBe(true);
	});
});
