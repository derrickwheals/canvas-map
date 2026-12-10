import { describe, expect, it } from "vitest";
import { sequentialIds } from "../src/core/ids";
import { buildForest } from "../src/core/model";
import { pasteOutline } from "../src/core/ops";
import { canvasOutline, parseOutline, subtreeOutline, type OutlineItem } from "../src/core/outline";
import type { CanvasData } from "../src/core/types";
import { dedent, deepFreeze, invariantViolations, mindmap } from "./helpers";

/** Items as an indented sketch, for readable expectations. */
const sketch = (items: OutlineItem[] | null, depth = 0): string =>
	(items ?? []).map((i) => `${"  ".repeat(depth)}${i.text.replace(/\n/g, "⏎")}\n${sketch(i.children, depth + 1)}`).join("");

describe("parseOutline", () => {
	it("reads nested bullets of any kind, indented with tabs or spaces", () => {
		const items = parseOutline("- Trip\n\t* Food\n\t\t+ Ramen\n\t\t+ Sushi\n  1. Places\n      2) Kyoto\n- Budget");
		expect(sketch(items)).toBe("Trip\n  Food\n    Ramen\n    Sushi\n  Places\n    Kyoto\nBudget\n");
	});

	it("handles uneven indentation by nesting under the nearest shallower bullet", () => {
		expect(sketch(parseOutline("- A\n   - B\n  - C\n - D"))).toBe("A\n  B\n  C\n  D\n");
	});

	it("joins an indented non-bullet line to the item above, and skips blank lines", () => {
		expect(sketch(parseOutline("- A\n  more of A\n\n  - B\n    more of B"))).toBe("A⏎more of A\n  B⏎more of B\n");
	});

	it("keeps an empty bullet as an empty item", () => {
		expect(parseOutline("- \n-")).toEqual([{ text: "", children: [] }, { text: "", children: [] }]);
	});

	it("isn't an outline when there's prose or no bullets", () => {
		expect(parseOutline("just some text")).toBeNull();
		expect(parseOutline("# Heading\n- A")).toBeNull();
		expect(parseOutline("- A\nnot indented")).toBeNull();
		expect(parseOutline("   \n")).toBeNull();
		expect(parseOutline("-not a bullet")).toBeNull();
	});
});

describe("subtreeOutline and canvasOutline", () => {
	const map = mindmap(dedent(`
		Trip
		  Food [-]
		    Ramen
		  Places <
		    Kyoto
		Other
	`));

	it("writes a subtree, folded parts included, indented with tabs", () => {
		expect(subtreeOutline(map, "Food")).toBe("- Food\n\t- Ramen");
		expect(canvasOutline(map)).toBe("- Trip\n\t- Food\n\t\t- Ramen\n\t- Places\n\t\t- Kyoto\n- Other");
	});

	it("writes multi-line text as continuation lines and non-text nodes by what they point at", () => {
		const data: CanvasData = structuredClone(map);
		const ramen = data.nodes.find((n) => n.id === "Ramen");
		const kyoto = data.nodes.find((n) => n.id === "Kyoto");
		if (!ramen || !kyoto) throw new Error("fixture");
		ramen.text = "Ramen\nin Osaka";
		Object.assign(kyoto, { type: "file", file: "Kyoto.md", subpath: "#Temples", text: undefined });
		expect(canvasOutline(data)).toBe("- Trip\n\t- Food\n\t\t- Ramen\n\t\t  in Osaka\n\t- Places\n\t\t- ![[Kyoto.md#Temples]]\n- Other");
	});

	it("round-trips through parseOutline", () => {
		const text = "- Trip\n\t- Food\n\t\t- Ramen\n\t\t  in Osaka\n\t- Places\n- Other";
		const items = parseOutline(text) as OutlineItem[];
		const pasted = pasteOutline(mindmap("Host"), "Host", items, { newId: sequentialIds("n") }).data;
		const host = buildForest(pasted).nodes.get("Host");
		const lines = (host?.children ?? []).map((id) => subtreeOutline(pasted, id)).join("\n");
		expect(lines).toBe(text);
	});
});

describe("pasteOutline", () => {
	it("appends the items under the node with their nesting and selects the first one", () => {
		const data = deepFreeze(mindmap("Root\n  A [-]\n    A1"));
		const items = parseOutline("- B\n\t- B1\n\t- B2\n- C") as OutlineItem[];
		const result = pasteOutline(data, "A", items, { newId: sequentialIds("n") });
		const forest = buildForest(result.data);
		const text = (id: string) => result.data.nodes.find((n) => n.id === id)?.text;
		const a = forest.nodes.get("A");
		expect(a?.collapsed).toBe(false);
		expect(a?.children.map(text)).toEqual(["A1", "B", "C"]);
		const b = forest.nodes.get(a?.children[1] as string);
		expect(b?.children.map(text)).toEqual(["B1", "B2"]);
		expect(result.focus).toBe(a?.children[1]);
		expect(result.data.edges.filter((e) => e.mindmap?.tree).length).toBe(6);
		expect(invariantViolations(result.data)).toEqual([]);
	});

	it("balances first-level items across both sides under a root", () => {
		const items = parseOutline("- A\n- B\n- C\n- D") as OutlineItem[];
		const result = pasteOutline(mindmap("Root"), "Root", items, { newId: sequentialIds("n") });
		const sides = buildForest(result.data).nodes.get("Root")?.children.map((id) => buildForest(result.data).nodes.get(id)?.side);
		expect(new Set(sides)).toEqual(new Set(["left", "right"]));
	});

	it("does nothing with no items", () => {
		const data = mindmap("Root");
		expect(pasteOutline(data, "Root", []).changed).toBe(false);
	});
});
