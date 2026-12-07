import { describe, expect, it } from "vitest";
import { runAction } from "../src/core/actions";
import { buildForest } from "../src/core/model";
import {
	adoptColors,
	bakeColors,
	BUILTIN_THEMES,
	canvasColor,
	cssColor,
	isColor,
	mix,
	ownStyle,
	PRESETS,
	resolveStyles,
	restyle,
	sanitizeStyle,
	setStyle,
	setTheme,
	themeById,
	type Theme,
} from "../src/core/style";
import type { CanvasData } from "../src/core/types";
import { sequentialIds } from "../src/core/ids";
import { deepFreeze, loadFixture, mindmap, nodeById, treeEdgeInto } from "./helpers";

const MAP = `
Root
  A
    A1
      A1a
    A2
  B
    B1
  C
`;

/** A theme with easy numbers, so expected colours can be worked out by hand. */
const TEST_THEME: Theme = {
	id: "test",
	name: "Test",
	palette: ["#ff0000", "#00ff00", "#0000ff"],
	branchColors: true,
	background: "#ffffff",
	tint: { step: 0.5, max: 0.5 },
	roles: {
		root: { shape: "pill", fontSize: 20, color: "#000000" },
		main: { shape: "rounded", fontSize: 16, color: "branch", edgeColor: "branch" },
		sub: { shape: "rounded", fontSize: 14, color: "branch", edgeColor: "branch" },
		leaf: { shape: "underline", fontSize: 12, color: "branch", edgeColor: "branch" },
	},
};
const options = { themes: [TEST_THEME], defaultTheme: "test" };

function styled(rules: unknown[] = []): CanvasData {
	const data = mindmap(MAP);
	data.mindmap = { ...data.mindmap, version: 1, theme: "test", styleRules: rules };
	return data;
}

describe("colours", () => {
	it("matches presets within the tolerance and keeps other colours as hex", () => {
		expect(canvasColor(PRESETS["1"] as string)).toBe("1");
		expect(canvasColor("#e83248")).toBe("1");
		expect(canvasColor("4")).toBe("4");
		expect(canvasColor("#123456")).toBe("#123456");
		expect(canvasColor("#ABC")).toBe("#aabbcc");
		expect(canvasColor("red")).toBeUndefined();
	});

	// PRESETS is a plain object: names it inherits must not count as presets.
	const inherited = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf"];

	it.each(inherited)("doesn't take %s for a preset", (name) => {
		expect(isColor(name)).toBe(false);
		expect(canvasColor(name)).toBeUndefined();
		expect(cssColor(name)).toBe(name);
		expect(sanitizeStyle({ color: name, fill: name })).toEqual({});
	});

	it("gives CSS a preset's hex and leaves other colours alone", () => {
		expect(cssColor("4")).toBe(PRESETS["4"]);
		expect(cssColor("1")).toBe("#e93147");
		expect(cssColor("#123456")).toBe("#123456");
		expect(cssColor("7")).toBe("7");
	});

	it("mixes towards another colour", () => {
		expect(mix("#ff0000", "#ffffff", 0.5)).toBe("#ff8080");
		expect(mix("#000000", "#ffffff", 0)).toBe("#000000");
	});
});

describe("resolveStyles", () => {
	it("gives each first-level branch its own palette colour, tinted lighter below", () => {
		const s = resolveStyles(styled(), options);
		expect(s.get("Root")?.style).toMatchObject({ shape: "pill", fontSize: 20, color: "#000000" });
		expect(s.get("A")?.style.color).toBe("#ff0000");
		expect(s.get("B")?.style.color).toBe("#00ff00");
		expect(s.get("C")?.style.color).toBe("#0000ff");
		expect(s.get("A1")?.style.color).toBe("#ff8080");
		// The tint stops at the theme's maximum.
		expect(s.get("A1a")?.style.color).toBe("#ff8080");
		expect(s.get("B1")?.style.edgeColor).toBe("#80ff80");
	});

	it("assigns roles by depth and children", () => {
		const s = resolveStyles(styled(), options);
		expect(["Root", "A", "C", "A1", "A2"].map((id) => s.get(id)?.role)).toEqual(["root", "main", "main", "sub", "leaf"]);
		expect(s.get("A2")?.style.shape).toBe("underline");
		expect(s.get("A1")?.depth).toBe(2);
		expect(s.get("A1a")?.branch).toBe("A");
	});

	it("applies the cascade: theme, then depth rules, then branch rules, then the node", () => {
		const data = styled([
			{ match: { branchOf: "A" }, style: { fontSize: 30 } },
			{ match: { depth: [2, null] }, style: { fontSize: 11, shape: "none" } },
			{ match: { depth: 1 }, style: { fontWeight: 700 } },
		]);
		nodeById(data, "A1").mindmap = { ...nodeById(data, "A1").mindmap, style: { fontSize: 40 } };
		const s = resolveStyles(data, options);
		expect(s.get("B")?.style).toMatchObject({ fontSize: 16, fontWeight: 700 });
		expect(s.get("B1")?.style).toMatchObject({ fontSize: 11, shape: "none" });
		// The branch rule beats the depth rule even though it comes first in the file.
		expect(s.get("A")?.style).toMatchObject({ fontSize: 30, fontWeight: 700 });
		expect(s.get("A2")?.style).toMatchObject({ fontSize: 30, shape: "none" });
		expect(s.get("A1")?.style.fontSize).toBe(40);
	});

	it("restarts the branch colour where a branch rule sets one", () => {
		const s = resolveStyles(styled([{ match: { branchOf: "A1" }, style: { color: "#000080" } }]), options);
		expect(s.get("A1")?.style.color).toBe("#000080");
		expect(s.get("A1a")?.style.color).toBe("#8080c0");
		expect(s.get("A2")?.style.color).toBe("#ff8080");
	});

	it("uses one colour for every branch when the theme doesn't colour branches", () => {
		const theme = { ...TEST_THEME, id: "mono", branchColors: false };
		const mono = resolveStyles(setTheme(styled(), "mono"), { themes: [theme] });
		expect(["A", "B", "C"].map((id) => mono.get(id)?.style.color)).toEqual(["#ff0000", "#ff0000", "#ff0000"]);
	});

	it("ignores invalid values and malformed rules from the file", () => {
		expect(sanitizeStyle({ color: "blue", fontSize: -3, shape: "star", fontWeight: 700, fill: "branch", edgeStyle: "elbow" })).toEqual({
			fontWeight: 700,
			fill: "branch",
			edgeStyle: "elbow",
		});
		const data = styled(["nonsense", { match: { depth: "two" }, style: { fontSize: 99 } }, { match: {}, style: {} }, { match: { depth: 1 } }]);
		expect(() => resolveStyles(data, options)).not.toThrow();
		expect(resolveStyles(data, options).get("A")?.style.fontSize).toBe(16);
	});

	it("falls back to the default theme for an unknown theme id", () => {
		expect(themeById("nope").id).toBe("classic");
		expect(BUILTIN_THEMES.map((t) => t.id)).toEqual(["classic", "minimal", "dark-ink", "high-contrast"]);
	});

	it("draws Classic's branch lines as elbows by default", () => {
		const s = resolveStyles(setTheme(mindmap(MAP), "classic"));
		expect(["A", "A1", "A1a"].map((id) => s.get(id)?.style.edgeStyle)).toEqual(["elbow", "elbow", "elbow"]);
	});

	it("gives no built-in theme the underline shape", () => {
		const shapes = BUILTIN_THEMES.flatMap((t) => Object.values(t.roles).map((style) => style.shape));
		expect(shapes).not.toContain("underline");
	});

	it("leaves groups out", () => {
		const data = styled();
		data.nodes.push({ id: "G", type: "group", x: 0, y: 0, width: 10, height: 10 });
		expect(resolveStyles(data, options).has("G")).toBe(false);
	});
});

describe("baking", () => {
	it("writes resolved colours into nodes and tree edges, as presets where close", () => {
		const data = styled();
		const baked = bakeColors(data, options);
		expect(nodeById(baked, "Root").color).toBe("#000000");
		expect(nodeById(baked, "A").color).toBe("#ff0000");
		expect(nodeById(baked, "A1").color).toBe("#ff8080");
		expect(treeEdgeInto(baked, "B").color).toBe("#00ff00");
		// Classic's first-level colours are the presets themselves.
		const classic = bakeColors(setTheme(mindmap(MAP), "classic"));
		expect(["A", "B", "C"].map((id) => nodeById(classic, id).color)).toEqual(["6", "1", "4"]);
	});

	it("prefers the fill, removes colours a style doesn't have, and leaves relations alone", () => {
		const data = styled([{ match: { depth: 1 }, style: { fill: "#00bfbc" } }, { match: { depth: 2 }, style: { color: null } }]);
		nodeById(data, "A2").color = "3";
		data.edges.push({ id: "rel", fromNode: "A2", toNode: "B1", color: "2" });
		data.mindmap = { ...data.mindmap, version: 1, styleRules: [{ match: { depth: 1 }, style: { fill: "#00bfbc" } }] };
		const theme = { ...TEST_THEME, roles: { ...TEST_THEME.roles, leaf: {} } };
		const baked = bakeColors(data, { themes: [theme] });
		expect(nodeById(baked, "A").color).toBe("5");
		expect(nodeById(baked, "A2").color).toBeUndefined();
		expect(baked.edges.find((e) => e.id === "rel")?.color).toBe("2");
	});

	it("returns the same object when there is nothing to bake", () => {
		const baked = bakeColors(styled(), options);
		expect(bakeColors(baked, options)).toBe(baked);
	});

	it("keeps colours set by hand as node overrides", () => {
		const baked = bakeColors(styled(), options);
		nodeById(baked, "B1").color = "2";
		treeEdgeInto(baked, "A2").color = "#123456";
		const adopted = adoptColors(baked, options);
		expect(nodeById(adopted, "B1").mindmap?.style).toEqual({ color: "2" });
		expect(nodeById(adopted, "A2").mindmap?.style).toEqual({ edgeColor: "#123456" });
		const rebaked = bakeColors(adopted, options);
		expect(nodeById(rebaked, "B1").color).toBe("2");
		expect(treeEdgeInto(rebaked, "A2").color).toBe("#123456");
		// Nothing else moved.
		expect(adoptColors(bakeColors(styled(), options), options)).toEqual(bakeColors(styled(), options));
	});

	it("restyle names the theme in the file, so a new default doesn't restyle old maps", () => {
		const data = mindmap(MAP);
		const out = restyle(data, { defaultTheme: "minimal" });
		expect(out.mindmap?.theme).toBe("minimal");
		expect(restyle(out, { defaultTheme: "classic" })).toBe(out);
		const plain = mindmap(MAP, { plain: true });
		expect(restyle(plain)).toBe(plain);
	});
});

describe("setStyle and setTheme", () => {
	it("sets and clears a node's own style", () => {
		const data = deepFreeze(styled());
		const one = setStyle(data, { kind: "node", id: "A1" }, { fontSize: 25, shape: "pill" });
		expect(ownStyle(one, { kind: "node", id: "A1" })).toEqual({ fontSize: 25, shape: "pill" });
		const two = setStyle(one, { kind: "node", id: "A1" }, { fontSize: null, shape: null });
		expect(nodeById(two, "A1").mindmap?.style).toBeUndefined();
		expect(setStyle(two, { kind: "node", id: "nope" }, { fontSize: 3 })).toBe(two);
	});

	it("updates the exact level or branch rule, adds one, and removes it when empty", () => {
		const data = deepFreeze(styled([{ match: { depth: [1, null] }, style: { fontSize: 9 } }]));
		const one = setStyle(data, { kind: "level", depth: 1 }, { fontWeight: 700 });
		const two = setStyle(one, { kind: "level", depth: 1 }, { shape: "rect" });
		expect(two.mindmap?.styleRules).toEqual([
			{ match: { depth: [1, null] }, style: { fontSize: 9 } },
			{ match: { depth: 1 }, style: { fontWeight: 700, shape: "rect" } },
		]);
		const three = setStyle(two, { kind: "branch", id: "B" }, { color: "#00ff00" });
		expect(ownStyle(three, { kind: "branch", id: "B" })).toEqual({ color: "#00ff00" });
		const four = setStyle(three, { kind: "level", depth: 1 }, { fontWeight: null, shape: null });
		expect(four.mindmap?.styleRules).toHaveLength(2);
		expect(resolveStyles(four, options).get("B1")?.style.color).toBe("#80ff80");
	});

	it("refuses invalid values and unknown branches", () => {
		const data = styled();
		expect(setStyle(data, { kind: "level", depth: 2 }, { fontSize: -1 })).toBe(data);
		expect(setStyle(data, { kind: "branch", id: "nope" }, { fontSize: 12 })).toBe(data);
	});

	it("sets the theme", () => {
		const data = styled();
		expect(setTheme(data, "minimal").mindmap?.theme).toBe("minimal");
		expect(setTheme(data, "test")).toBe(data);
	});
});

describe("actions bake colours in the same step", () => {
	it("styles a new child and keeps colours set by hand", () => {
		const data = restyle(styled(), options);
		nodeById(data, "C").color = "3";
		const out = runAction("addChild", data, "B1", { newId: sequentialIds("n"), style: options });
		expect(out?.changed).toBe(true);
		const result = out?.data as CanvasData;
		const child = buildForest(result).nodes.get("B1")?.children[0] as string;
		expect(nodeById(result, child).color).toBe("#80ff80");
		expect(nodeById(result, "C").color).toBe("3");
		expect(nodeById(result, "C").mindmap?.style).toEqual({ color: "3" });
		// B1 became a parent: still the tinted branch colour.
		expect(nodeById(result, "B1").color).toBe("#80ff80");
	});

	it("recolours a branch that moves to another first-level parent", () => {
		const data = restyle(styled(), options);
		const out = runAction("promote", data, "A1", { style: options });
		expect(nodeById(out?.data as CanvasData, "A1").color).toBe("#00ff00");
	});

	it("the sample fixture keeps its hand-set colours", () => {
		const data = loadFixture("sample.canvas");
		if (!data.mindmap) data.mindmap = { version: 1 };
		const root = buildForest(data).roots[0] as string;
		const out = runAction("relayout", data, root);
		for (const node of data.nodes) {
			if (node.color === undefined || !buildForest(data).nodes.has(node.id)) continue;
			expect(nodeById(out?.data as CanvasData, node.id).color).toBe(node.color);
		}
	});
});
