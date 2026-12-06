import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { create, outline, validate } from "../src/cli/commands";
import { estimateSizes } from "../src/core/estimate";
import { sequentialIds } from "../src/core/ids";
import { layoutNames } from "../src/core/layout";
import { newMindmap, normalize, pasteOutline } from "../src/core/ops";
import { parseOutline } from "../src/core/outline";
import { commit } from "../src/core/pipeline";
import { BUILTIN_THEMES, restyle, setTheme } from "../src/core/style";
import type { CanvasData } from "../src/core/types";
import { invariantViolations, loadFixture, mindmap } from "./helpers";

const TRIP = [
	"- Trip",
	"\t- Food",
	"\t\t- Ramen",
	"\t\t- Sushi, and a name long enough that it has to wrap onto a second line in its node",
	"\t- Places",
	"\t\t- Kyoto",
	"\t- Budget",
	"\t  in yen",
	"\t\t- **Flights**",
].join("\n");

const made = (text: string, options?: Parameters<typeof create>[1]): CanvasData => {
	const result = create(text, options);
	expect(result).toMatchObject({ exitCode: 0, stderr: "" });
	return result.data as CanvasData;
};

describe("create", () => {
	it("gives back the same outline", () => {
		expect(outline(made(TRIP)).stdout).toBe(TRIP);
	});

	it("reads spaces, other bullets and numbered lists, and writes them as `-`", () => {
		const data = made("* Trip\n    1. Food\n        + Ramen\n    2) Places\n");
		expect(outline(data).stdout).toBe("- Trip\n\t- Food\n\t\t- Ramen\n\t- Places");
	});

	it("drops ids left on from `outline --ids`", () => {
		const first = made(TRIP);
		const again = made(outline(first, { ids: true }).stdout);
		expect(outline(again).stdout).toBe(TRIP);
	});

	it.each(layoutNames().flatMap((layout) => BUILTIN_THEMES.map((theme) => [layout, theme.id] as const)))(
		"writes a map that needs no repair (%s, %s)",
		(layout, theme) => {
			const data = made(TRIP, { layout, theme });
			expect(data.mindmap).toEqual({ version: 1, layout, theme });
			expect(invariantViolations(data)).toEqual([]);
			expect(validate(data)).toMatchObject({ exitCode: 0, stdout: "Valid mind map: 8 nodes in 1 tree." });
		},
	);

	it("sizes every node and marks it as estimated", () => {
		const data = made(TRIP);
		const sizes = estimateSizes(
			data,
			data.nodes.map((n) => n.id),
		);
		for (const node of data.nodes) {
			expect(node.mindmap?.estimated).toBe(true);
			expect({ width: node.width, height: node.height }).toEqual(sizes.get(node.id));
		}
	});

	it("writes what the plugin writes when the outline is pasted into a new map", () => {
		const items = parseOutline(TRIP)!;
		const ids = sequentialIds();
		const fresh = newMindmap({ text: "Trip", layout: "balanced", newId: ids });
		// "New mind map", then pasting the list onto its root.
		const root = fresh.focus!;
		const opened = restyle(setTheme(fresh.data, "classic"));
		const pasted = commit(opened, (d) => pasteOutline(normalize(d).data, root, items[0]!.children, { newId: ids }).data, {
			roots: [root],
			sizes: (data, all) => estimateSizes(data, all),
			estimated: true,
		});
		expect(made(TRIP, { newId: sequentialIds() })).toEqual(pasted);
	});

	it("puts several top-level items under --root, and refuses them without it", () => {
		const data = made("- A\n- B", { root: "Both" });
		expect(outline(data).stdout).toBe("- Both\n\t- A\n\t- B");
		const refused = create("- A\n- B");
		expect(refused.exitCode).toBe(2);
		expect(refused.data).toBeUndefined();
		expect(refused.stderr).toContain("--root");
	});

	it("refuses text that isn't a list, and unknown layouts and themes", () => {
		for (const result of [create("# Trip\n\nSome prose."), create(""), create("- A", { layout: "circle" }), create("- A", { theme: "neon" })]) {
			expect(result.exitCode).toBe(2);
			expect(result.data).toBeUndefined();
			expect(result.stderr).not.toBe("");
		}
		expect(create("- A", { layout: "circle" }).stderr).toContain("balanced");
	});
});

describe("outline", () => {
	const data = () => mindmap("Trip\n  Food\n    Ramen\n  Places\n    Food2");

	it("prints ids, or JSON", () => {
		expect(outline(data(), { ids: true }).stdout.split("\n")[2]).toBe("\t\t- Ramen <!-- Ramen -->");
		expect(JSON.parse(outline(data(), { json: true }).stdout)[0].children[0]).toEqual({
			id: "Food",
			text: "Food",
			children: [{ id: "Ramen", text: "Ramen", children: [] }],
		});
	});

	it("prints one subtree, named by id or text", () => {
		expect(outline(data(), { node: "Food" }).stdout).toBe("- Food\n\t- Ramen");
		expect(outline(data(), { node: "  PLACES " }).stdout).toBe("- Places\n\t- Food2");
		expect(JSON.parse(outline(data(), { node: "Ramen", json: true }).stdout)).toEqual({ id: "Ramen", text: "Ramen", children: [] });
	});

	it("says when the canvas isn't a mind map", () => {
		const plain = outline(mindmap("A\n  B", { plain: true }));
		expect(plain).toMatchObject({ exitCode: 0, stdout: "- A\n\t- B" });
		expect(plain.stderr).toContain("convert");
	});
});

describe("validate", () => {
	it("exits 2 for a canvas that isn't a mind map", () => {
		expect(validate(loadFixture("sample.canvas")).exitCode).toBe(2);
	});

	const report = (change: (data: CanvasData) => void) => {
		const data = made("- A\n\t- B\n\t\t- C\n\t- D", { newId: sequentialIds() });
		change(data);
		return validate(data);
	};
	const byText = (data: CanvasData, text: string) => data.nodes.find((n) => n.text === text)!;

	it.each([
		["a dangling edge", (d: CanvasData) => d.edges.push({ id: "x", fromNode: "n1", toNode: "gone" }), "doesn't exist"],
		["a group", (d: CanvasData) => d.nodes.push({ id: "g", type: "group", x: 0, y: 0, width: 9, height: 9 }), "Group"],
		["a second parent", (d: CanvasData) => d.edges.push({ id: "x", fromNode: byText(d, "D").id, toNode: byText(d, "C").id }), "already has a parent"],
		["a missing order", (d: CanvasData) => delete byText(d, "D").mindmap!.order, "out of date"],
		["a node out of place", (d: CanvasData) => (byText(d, "C").x += 500), "1 node is not where layout would put it"],
		["a missing colour", (d: CanvasData) => delete byText(d, "B").color, "1 node or edge lacks the theme's colour"],
	])("reports %s", (_name, change, message) => {
		const result = report(change);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain(message);
	});

	it("accepts a colour set by hand, a pinned node and a relation", () => {
		expect(report((d) => (byText(d, "B").color = "#123456")).exitCode).toBe(0);
		expect(report((d) => Object.assign(byText(d, "C"), { x: 900, mindmap: { ...byText(d, "C").mindmap, pinned: true } })).exitCode).toBe(0);
		expect(
			report((d) => d.edges.push({ id: "x", fromNode: byText(d, "D").id, toNode: byText(d, "C").id, mindmap: { tree: false } })).exitCode,
		).toBe(0);
	});
});

describe("the bundled tool", () => {
	const repo = fileURLToPath(new URL("..", import.meta.url));
	let folder: string;
	let tool: string;
	const run = (args: string[], input = "") => spawnSync(process.execPath, [tool, ...args], { cwd: folder, input, encoding: "utf8" });

	beforeAll(() => {
		folder = mkdtempSync(join(tmpdir(), "mindmap-"));
		tool = join(folder, "mindmap.mjs");
		execFileSync(process.execPath, ["esbuild.config.mjs", "--cli", `--cli-out=${tool}`], { cwd: repo });
	});
	afterAll(() => rmSync(folder, { recursive: true, force: true }));

	it("creates a map from standard input, and validates it", () => {
		const result = run(["create", "--outline", "-", "-o", "maps/trip.canvas"], TRIP);
		expect(result).toMatchObject({ status: 0, stderr: "" });
		const data = JSON.parse(readFileSync(join(folder, "maps/trip.canvas"), "utf8")) as CanvasData;
		expect(data.nodes).toHaveLength(8);
		// The temporary file was renamed into place.
		expect(readdirSync(join(folder, "maps"))).toEqual(["trip.canvas"]);
		expect(run(["validate", "maps/trip.canvas"]).status).toBe(0);
		expect(run(["outline", "maps/trip.canvas"]).stdout).toBe(`${TRIP}\n`);
	});

	it("won't replace a file without --force", () => {
		writeFileSync(join(folder, "kept.canvas"), "{}");
		expect(run(["create", "--outline", "-", "-o", "kept.canvas"], "- A").status).toBe(2);
		expect(readFileSync(join(folder, "kept.canvas"), "utf8")).toBe("{}");
		expect(run(["create", "--outline", "-", "-o", "kept.canvas", "--force"], "- A").status).toBe(0);
		expect(run(["outline", "kept.canvas"]).stdout).toBe("- A\n");
	});

	it("explains a bad command line, file or JSON, with exit code 2", () => {
		writeFileSync(join(folder, "broken.canvas"), "{nodes");
		for (const args of [[], ["frobnicate"], ["create"], ["create", "--outline", "-"], ["validate", "missing.canvas"], ["validate", "broken.canvas"]]) {
			const result = run(args);
			expect(result.status, args.join(" ")).toBe(2);
			expect(result.stdout + result.stderr, args.join(" ")).not.toBe("");
			expect(result.stderr, args.join(" ")).not.toContain("    at ");
		}
		expect(run(["--help"]).status).toBe(0);
	});
});
