import { describe, expect, it } from "vitest";
import { EMPTY_WIDTH, estimatedIds, estimateSizes } from "../src/core/estimate";
import type { CanvasData } from "../src/core/types";
import measured from "./fixtures/measured-sizes.json";
import { mindmap, nodeById } from "./helpers";

const ROLES = ["root", "main", "sub", "leaf"] as const;

/** The canvas the calibration measured: each label as a root, main branch, sub-branch and leaf. */
function calibrationCanvas(): CanvasData {
	const data: CanvasData = { mindmap: { version: 1, layout: "right", theme: measured.theme }, nodes: [], edges: [] };
	measured.labels.forEach((text, i) => {
		ROLES.forEach((role, depth) => {
			data.nodes.push({ id: `${i}-${role}`, type: "text", text, x: depth * 460, y: i * 700, width: 360, height: 60 });
			if (depth > 0) data.edges.push({ id: `${i}-e${depth}`, fromNode: `${i}-${ROLES[depth - 1]}`, toNode: `${i}-${role}` });
		});
	});
	return data;
}

describe("estimated sizes against what Obsidian measured", () => {
	const data = calibrationCanvas();
	const estimates = estimateSizes(
		data,
		data.nodes.map((n) => n.id),
		{ minWidth: measured.minWidth, maxWidth: measured.maxWidth },
	);
	const samples = measured.samples.map((s) => ({
		...s,
		text: measured.labels[s.label] as string,
		guess: estimates.get(`${s.label}-${s.role}`)!,
	}));
	const report = (list: typeof samples) => list.map((s) => `${s.role} ${JSON.stringify(s.text)}: ${s.guess.width}x${s.guess.height}, measured ${s.width}x${s.height}`);

	it("covers every label at every role", () => {
		expect(samples).toHaveLength(measured.labels.length * ROLES.length);
	});

	it("is never narrower or shorter", () => {
		expect(report(samples.filter((s) => s.guess.width < s.width || s.guess.height < s.height))).toEqual([]);
	});

	it("is no more than about a quarter larger", () => {
		const limit = (value: number) => value * 1.25 + 2;
		expect(report(samples.filter((s) => s.guess.width > limit(s.width) || s.guess.height > limit(s.height)))).toEqual([]);
	});
});

describe("estimateSizes", () => {
	const size = (text: string, options: { maxWidth?: number } = {}) => {
		const data = mindmap("Root\n  Child");
		nodeById(data, "Child").text = text;
		return estimateSizes(data, ["Child"], options).get("Child")!;
	};

	it("gives an empty node the plugin's width and one line", () => {
		expect(size("")).toEqual({ width: EMPTY_WIDTH, height: size("word").height });
	});

	it("doesn't count Markdown markup towards the width", () => {
		expect(size("**Bold**").width).toBeLessThan(size("**Bold**!!!!").width);
		expect(size("[[A very long note name that never shows|Hi there]]").width).toBe(size("Hi there").width);
		expect(size("`x`").height).toBe(size("x").height);
		expect(size("text <!-- 0123456789abcdef -->")).toEqual(size("text"));
	});

	it("wraps long text at the maximum width and grows taller", () => {
		const long = "several words ".repeat(20);
		expect(size(long).width).toBeLessThanOrEqual(360);
		expect(size(long).height).toBeGreaterThan(size("several words").height * 3);
		expect(size(long, { maxWidth: 200 }).width).toBeLessThanOrEqual(200);
		expect(size(long, { maxWidth: 200 }).height).toBeGreaterThan(size(long).height);
	});

	it("breaks a word that is wider than the node", () => {
		const word = "x".repeat(200);
		expect(size(word).width).toBeLessThanOrEqual(360);
		expect(size(word).height).toBeGreaterThan(size("x x").height * 2);
	});

	it("leaves room for images", () => {
		expect(size("![[photo.png]]").height).toBeGreaterThan(200);
	});

	it("only sizes text nodes that are in a tree", () => {
		const data = mindmap("Root\n  Child");
		data.nodes.push({ id: "g", type: "group", x: 0, y: 0, width: 100, height: 100 });
		nodeById(data, "Child").type = "file";
		expect([...estimateSizes(data, ["Root", "Child", "g", "missing"]).keys()]).toEqual(["Root"]);
	});
});

describe("estimatedIds", () => {
	it("lists the text nodes still marked as estimates", () => {
		const data = mindmap("Root\n  A\n  B");
		nodeById(data, "A").mindmap!.estimated = true;
		nodeById(data, "B").mindmap!.estimated = true;
		nodeById(data, "B").type = "file";
		expect(estimatedIds(data)).toEqual(["A"]);
	});
});
