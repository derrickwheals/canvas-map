import { describe, expect, it } from "vitest";
import { buildForest } from "../src/core/model";
import { navigate, rememberVisit, type Direction, type NavMemory } from "../src/core/navigate";
import { dedent, mindmap } from "./helpers";

const MAP = `
	Root
	  A
	    A1
	    A2
	  B <
	    B1
	    B2
	  C
	  D <
`;

const forestOf = (text: string, layout?: "balanced" | "right" | "left" | "down") => buildForest(mindmap(dedent(text), { layout }));

describe("navigate (balanced)", () => {
	const forest = forestOf(MAP);
	const go = (id: string, dir: Direction, memory?: NavMemory) => navigate(forest, id, dir, memory);

	it("goes from the root to the first child on each side", () => {
		expect(go("Root", "right")).toBe("A");
		expect(go("Root", "left")).toBe("B");
		expect(go("Root", "up")).toBeNull();
		expect(go("Root", "down")).toBeNull();
	});

	it("on the right side, Right goes to a child and Left to the parent", () => {
		expect(go("A", "right")).toBe("A1");
		expect(go("A", "left")).toBe("Root");
		expect(go("A1", "left")).toBe("A");
		expect(go("A1", "right")).toBeNull();
	});

	it("on the left side, Left goes to a child and Right to the parent", () => {
		expect(go("B", "left")).toBe("B1");
		expect(go("B", "right")).toBe("Root");
		expect(go("B2", "right")).toBe("B");
	});

	it("up and down move among same-side siblings and stop at the ends", () => {
		expect(go("A", "down")).toBe("C");
		expect(go("C", "up")).toBe("A");
		expect(go("A", "up")).toBeNull();
		expect(go("C", "down")).toBeNull();
		expect(go("B", "down")).toBe("D");
		expect(go("A1", "down")).toBe("A2");
		expect(go("A2", "down")).toBeNull();
	});

	it("returns to the last-visited child", () => {
		const memory: NavMemory = new Map();
		rememberVisit(memory, forest, "A2");
		expect(go("A", "right", memory)).toBe("A2");
		rememberVisit(memory, forest, "C");
		rememberVisit(memory, forest, "D");
		expect(go("Root", "right", memory)).toBe("C");
		expect(go("Root", "left", memory)).toBe("D");
	});

	it("ignores a remembered child that has moved away", () => {
		const memory: NavMemory = new Map([["A|right", "B1"]]);
		expect(go("A", "right", memory)).toBe("A1");
	});

	it("doesn't enter a collapsed node, and returns null for unknown ids", () => {
		const collapsed = forestOf(`
			Root
			  A [-]
			    A1
		`);
		expect(navigate(collapsed, "A", "right")).toBeNull();
		expect(navigate(collapsed, "missing", "right")).toBeNull();
	});
});

describe("navigate (other layouts)", () => {
	it("right layout: Left from the root goes nowhere", () => {
		const forest = forestOf(MAP.replace(/ </g, ""), "right");
		expect(navigate(forest, "Root", "right")).toBe("A");
		expect(navigate(forest, "Root", "left")).toBeNull();
		expect(navigate(forest, "B", "left")).toBe("Root");
	});

	it("left layout mirrors it", () => {
		const forest = forestOf(MAP.replace(/ </g, ""), "left");
		expect(navigate(forest, "Root", "left")).toBe("A");
		expect(navigate(forest, "Root", "right")).toBeNull();
		expect(navigate(forest, "A", "left")).toBe("A1");
		expect(navigate(forest, "A", "right")).toBe("Root");
	});

	it("down layout: Up is the parent, Down a child, Left/Right the siblings", () => {
		const forest = forestOf(MAP.replace(/ </g, ""), "down");
		expect(navigate(forest, "Root", "down")).toBe("A");
		expect(navigate(forest, "A", "down")).toBe("A1");
		expect(navigate(forest, "A1", "up")).toBe("A");
		expect(navigate(forest, "A", "right")).toBe("B");
		expect(navigate(forest, "B", "left")).toBe("A");
		expect(navigate(forest, "A", "left")).toBeNull();
	});
});
