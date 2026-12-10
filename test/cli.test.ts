import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { add, convert, create, createFromNote, outline, relayout, validate } from "../src/cli/commands";
import { noteHeadings } from "../src/core/note";
import { estimateSizes } from "../src/core/estimate";
import { sequentialIds } from "../src/core/ids";
import { layoutNames } from "../src/core/layout";
import { convertToMindmap, newMindmap, normalize, pasteOutline, setLayout } from "../src/core/ops";
import { parseOutline } from "../src/core/outline";
import { commit } from "../src/core/pipeline";
import { adoptColors, BUILTIN_THEMES, restyle, setTheme } from "../src/core/style";
import type { CanvasData } from "../src/core/types";
import { deepFreeze, invariantViolations, loadFixture, mindmap } from "./helpers";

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

	it("treats an inherited property name in a colour as no colour, without throwing", () => {
		for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
			const result = report((d) => (byText(d, "B").color = name));
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toBe("");
			expect(result.stdout).toContain("1 node or edge lacks the theme's colour");
		}
	});

	it("accepts a colour set by hand, a pinned node and a relation", () => {
		expect(report((d) => (byText(d, "B").color = "#123456")).exitCode).toBe(0);
		expect(report((d) => Object.assign(byText(d, "C"), { x: 900, mindmap: { ...byText(d, "C").mindmap, pinned: true } })).exitCode).toBe(0);
		expect(
			report((d) => d.edges.push({ id: "x", fromNode: byText(d, "D").id, toNode: byText(d, "C").id, mindmap: { tree: false } })).exitCode,
		).toBe(0);
	});
});

const byText = (data: CanvasData, text: string) => data.nodes.find((n) => n.text === text)!;
/** As a map looks after Obsidian has measured it: no estimates, and sizes of its own. */
const measured = (data: CanvasData): CanvasData =>
	commit(data, (d) => d, {
		sizes: new Map(data.nodes.map((n) => [n.id, { width: n.width + 7, height: n.height + 3 }])),
	});

describe("add", () => {
	const base = () => deepFreeze(measured(made("- Trip\n\t- Food\n\t\t- Ramen\n\t- Places\n\t\t- Food", { newId: sequentialIds() })));

	it("adds an outline under a node named by text, keeping measured sizes", () => {
		const data = base();
		const result = add(data, "ramen", "- Tonkotsu\n\t- Broth\n- Miso");
		expect(result).toMatchObject({ exitCode: 0, stdout: "Added 3 nodes under Trip > Food > Ramen." });
		const out = result.data!;
		expect(outline(out, { node: "Ramen" }).stdout).toBe("- Ramen\n\t- Tonkotsu\n\t\t- Broth\n\t- Miso");
		expect(validate(out).exitCode).toBe(0);
		expect(byText(out, "Broth").mindmap?.estimated).toBe(true);
		// Nodes that draw as before keep their sizes. Ramen was a leaf and now isn't, so it is guessed again.
		expect(byText(out, "Places")).toMatchObject({ width: byText(data, "Places").width, mindmap: { order: 1 } });
		expect(byText(out, "Places").mindmap?.estimated).toBeUndefined();
		expect(byText(out, "Ramen").mindmap?.estimated).toBe(true);
	});

	it("takes an id, even where the text is shared", () => {
		const data = base();
		const id = data.nodes.filter((n) => n.text === "Food")[1]!.id;
		expect(add(data, id, "- Here").stdout).toBe("Added 1 node under Trip > Places > Food.");
	});

	it("lists the candidates, with ids and paths, when the text is shared", () => {
		const data = base();
		const result = add(data, "Food", "- x");
		expect(result.exitCode).toBe(1);
		expect(result.data).toBeUndefined();
		for (const node of data.nodes.filter((n) => n.text === "Food")) expect(result.stderr).toContain(node.id);
		expect(result.stderr).toContain("Trip > Food");
		expect(result.stderr).toContain("Trip > Places > Food");
	});

	it("lists the nearest texts when nothing matches", () => {
		const result = add(base(), "Plases", "- x");
		expect(result.exitCode).toBe(1);
		expect(result.data).toBeUndefined();
		expect(result.stderr.split("\n")[1]).toContain("Trip > Places");
	});

	it("lays out only the tree it adds to, and keeps unknown keys", () => {
		const data = mindmap("A\n  B\nC\n  D");
		data.extra = { keep: true };
		byText(data, "D").x = 999;
		byText(data, "B").custom = 1;
		const out = add(data, "B", "- new").data!;
		expect(byText(out, "D").x).toBe(999);
		expect(out.extra).toEqual({ keep: true });
		expect(byText(out, "B").custom).toBe(1);
	});

	it("refuses a canvas that isn't a mind map", () => {
		expect(add(mindmap("A", { plain: true }), "A", "- x")).toMatchObject({ exitCode: 1 });
	});
});

describe("convert", () => {
	const plain = () => {
		const data = mindmap("Trip\n  Food\n  Places", { plain: true, marks: false });
		byText(data, "Food").color = "#123456";
		return deepFreeze(data);
	};

	it("says why a canvas with a group can't be converted", () => {
		const result = convert(loadFixture("sample.canvas"));
		expect(result.exitCode).toBe(1);
		expect(result.data).toBeUndefined();
		expect(result.stderr).toContain('Group "JSON Canvas": a mind map can\'t contain groups.');
		expect(result.stderr).not.toContain("left untouched");
	});

	it("makes a mind map of a canvas of trees, as the plugin's command does", () => {
		const result = convert(plain(), { newId: sequentialIds() });
		expect(result).toMatchObject({ exitCode: 0, stdout: "3 nodes in 1 tree." });
		const out = result.data!;
		expect(validate(out).exitCode).toBe(0);
		// The canvas's own colour is kept.
		expect(byText(out, "Food")).toMatchObject({ color: "#123456", mindmap: { style: { color: "#123456" }, estimated: true } });

		const converted = convertToMindmap(plain(), { layout: "balanced", newId: sequentialIds() });
		if (!converted.ok) throw new Error("should convert");
		const themed = setTheme(converted.data, "classic");
		const plugin = commit(plain(), () => adoptColors(themed), { sizes: (d, ids) => estimateSizes(d, ids), estimated: true });
		expect(out).toEqual(plugin);
	});

	it("takes a layout and a theme", () => {
		expect(convert(plain(), { layout: "down", theme: "minimal" }).data!.mindmap).toEqual({ version: 1, layout: "down", theme: "minimal" });
	});

	it("refuses a canvas that isn't a clean forest, saying why", () => {
		const data = mindmap("A\n  B", { plain: true, marks: false });
		data.edges.push({ id: "back", fromNode: "B", toNode: "A" });
		const result = convert(data);
		expect(result.exitCode).toBe(1);
		expect(result.data).toBeUndefined();
		expect(result.stderr).toContain("cycle");
		expect(convert(loadFixture("sample.canvas")).stderr).toContain("Group");
	});

	it("refuses a mind map", () => {
		expect(convert(mindmap("A")).exitCode).toBe(1);
	});
});

describe("relayout", () => {
	const base = () => deepFreeze(measured(made(TRIP, { newId: sequentialIds() })));

	it("changes the layout as the plugin's command does, keeping measured sizes", () => {
		const data = base();
		const out = relayout(data, { layout: "down" }).data!;
		expect(out).toEqual(commit(data, (d) => setLayout(normalize(d).data, "down").data));
		expect(out.mindmap?.layout).toBe("down");
		expect(out.nodes.map((n) => [n.width, n.height])).toEqual(data.nodes.map((n) => [n.width, n.height]));
		expect(validate(out).exitCode).toBe(0);
	});

	it("guesses sizes again only where the new theme draws text differently", () => {
		const data = base();
		const out = relayout(data, { theme: "high-contrast" }).data!;
		expect(byText(out, "Kyoto").mindmap?.estimated).toBe(true);
		expect(validate(out).exitCode).toBe(0);
		// The same theme again changes nothing about how text draws.
		expect(relayout(data, { theme: "classic" }).data).toEqual(data);
	});

	it("estimates again the nodes still marked as estimates", () => {
		const data = made(TRIP);
		byText(data, "Kyoto").width = 999;
		expect(byText(relayout(data).data!, "Kyoto").width).toBeLessThan(200);
	});

	it("replaces an inherited property name in a colour with the theme's colour", () => {
		for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
			const data = base();
			const theirs = byText(data, "Kyoto").color;
			const edited = structuredClone(data);
			byText(edited, "Kyoto").color = name;
			const result = relayout(edited);
			expect(result.exitCode).toBe(0);
			const out = result.data!;
			expect(byText(out, "Kyoto").color).toBe(theirs);
			expect(byText(out, "Kyoto").mindmap?.style).toBeUndefined();
			expect(validate(out).exitCode).toBe(0);
		}
	});

	it("with unpin, releases pinned nodes and lays them out again", () => {
		const data = base();
		const moved = structuredClone(data);
		const kyoto = byText(moved, "Kyoto");
		kyoto.x += 600;
		kyoto.mindmap = { ...kyoto.mindmap, pinned: true };
		// Without --unpin the pinned node stays where it was put.
		expect(byText(relayout(moved).data!, "Kyoto").x).toBe(kyoto.x);
		const out = relayout(moved, { unpin: true }).data!;
		expect(byText(out, "Kyoto").mindmap?.pinned).toBeUndefined();
		expect(byText(out, "Kyoto").x).toBe(byText(data, "Kyoto").x);
		expect(validate(out).exitCode).toBe(0);
	});

	it("repairs what validate reports", () => {
		const data = made(TRIP);
		delete byText(data, "Places").mindmap!.order;
		delete byText(data, "Places").color;
		byText(data, "Kyoto").x += 500;
		data.edges.push({ id: "dangling", fromNode: "gone", toNode: "also" });
		expect(validate(data).exitCode).toBe(1);
		expect(validate(relayout(data).data!).exitCode).toBe(0);
	});
});

describe("create from a note", () => {
	const NOTE = "# Trip\n\n- Soon\n\n## Places: Japan\n\nProse.\n\n- Kyoto\n\n## Budget\n";

	it("makes a branch per heading linking to its section, and validates the links against the note", () => {
		const result = createFromNote(NOTE, "Trip");
		expect(result).toMatchObject({ exitCode: 0, stderr: "" });
		const data = result.data as CanvasData;
		expect(outline(data).stdout).toBe(
			["- **[[Trip]]**", "\t- Soon", "\t- Places: Japan [[Trip#Places Japan|↗]]", "\t\t- Kyoto", "\t- Budget [[Trip#Budget|↗]]"].join("\n"),
		);
		const headingsOf = (note: string) => (note === "Trip" ? noteHeadings(NOTE) : null);
		expect(validate(data, { headingsOf }).exitCode).toBe(0);
	});

	it("is what pasting the note's outline into a new map makes", () => {
		const fromNote = createFromNote(NOTE, "Trip", { newId: sequentialIds() }).data;
		const outlineText = outline(fromNote as CanvasData).stdout;
		expect(create(outlineText, { newId: sequentialIds() }).data).toEqual(fromNote);
	});

	it("refuses a note with nothing to branch, and unknown themes", () => {
		expect(createFromNote("Just prose.", "N").exitCode).toBe(2);
		expect(createFromNote(NOTE, "Trip", { theme: "nope" }).exitCode).toBe(2);
	});

	it("reports links to headings or notes that aren't there", () => {
		const data = made("- **[[Trip]]**\n\t- Gone [[Trip#Gone|↗]]\n\t- Other [[Elsewhere#A]]\n\t- Block [[Trip#^abc]]");
		const result = validate(data, { headingsOf: (note) => (note === "Trip" ? noteHeadings(NOTE) : null) });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('links to the heading "Gone", which "Trip" doesn\'t have');
		expect(result.stdout).toContain('links to the note "Elsewhere", which isn\'t in the vault');
		expect(result.stdout.split("\n")).toHaveLength(2);
		// Without a vault, links aren't checked.
		expect(validate(data).exitCode).toBe(0);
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

	it("adds, relays out and converts in place", () => {
		expect(run(["create", "--outline", "-", "-o", "edit.canvas"], TRIP).status).toBe(0);
		expect(run(["add", "edit.canvas", "--under", "Kyoto", "--outline", "-"], "- Temples").status).toBe(0);
		expect(run(["relayout", "edit.canvas", "--layout", "right", "--theme", "minimal"]).status).toBe(0);
		expect(run(["relayout", "edit.canvas", "--unpin"]).status).toBe(0);
		expect(run(["validate", "edit.canvas"]).status).toBe(0);
		expect(run(["outline", "edit.canvas", "--node", "Kyoto"]).stdout).toBe("- Kyoto\n\t- Temples\n");

		writeFileSync(join(folder, "plain.canvas"), JSON.stringify(mindmap("A\n  B", { plain: true, marks: false })));
		expect(run(["convert", "plain.canvas", "-o", "converted.canvas"]).status).toBe(0);
		expect(run(["validate", "plain.canvas"]).status).toBe(2);
		expect(run(["convert", "plain.canvas"]).status).toBe(0);
		expect(run(["validate", "plain.canvas"]).status).toBe(0);
	});

	it("makes embeds file nodes, looking them up in the vault", () => {
		mkdirSync(join(folder, "vault/.obsidian"), { recursive: true });
		mkdirSync(join(folder, "vault/Files"), { recursive: true });
		writeFileSync(join(folder, "vault/Files/brief.pdf"), "%PDF-1.4\n");
		const list = "- Launch\n\t- ![[brief.pdf]]";
		const found = run(["create", "--outline", "-", "-o", "vault/Maps/Launch.canvas"], list);
		expect(found).toMatchObject({ status: 0, stderr: "" });
		const data = JSON.parse(readFileSync(join(folder, "vault/Maps/Launch.canvas"), "utf8")) as CanvasData;
		expect(data.nodes.find((n) => n.type === "file")).toMatchObject({ file: "Files/brief.pdf", width: 400, height: 520 });
		expect(run(["validate", "vault/Maps/Launch.canvas"]).status).toBe(0);

		const missing = run(["create", "--outline", "-", "-o", "vault/Missing.canvas"], "- A\n\t- ![[nope.png]]");
		expect(missing.status).toBe(2);
		expect(missing.stderr).toContain("nope.png");
		expect(existsSync(join(folder, "vault/Missing.canvas"))).toBe(false);

		// Outside a vault the link is kept as written, with a warning; --vault names one.
		const loose = run(["create", "--outline", "-", "-o", "loose.canvas"], list);
		expect(loose.status).toBe(0);
		expect(loose.stderr).toContain("--vault");
		expect(run(["create", "--outline", "-", "-o", "named.canvas", "--vault", "vault"], list)).toMatchObject({ status: 0, stderr: "" });
	});

	it("makes a map from a note in the vault, and checks its links", () => {
		mkdirSync(join(folder, "notes/.obsidian"), { recursive: true });
		mkdirSync(join(folder, "notes/A"), { recursive: true });
		mkdirSync(join(folder, "notes/B"), { recursive: true });
		writeFileSync(join(folder, "notes/Trip.md"), "# Trip\n## Places\n- Kyoto\n");
		const made = run(["create", "--note", "notes/Trip.md", "-o", "notes/Trip.canvas"]);
		expect(made).toMatchObject({ status: 0, stderr: "" });
		expect(run(["outline", "notes/Trip.canvas"]).stdout).toBe("- **[[Trip]]**\n\t- Places [[Trip#Places|↗]]\n\t\t- Kyoto\n");
		expect(run(["validate", "notes/Trip.canvas"]).status).toBe(0);

		// The heading is renamed in the note: validate reports the link.
		writeFileSync(join(folder, "notes/Trip.md"), "# Trip\n## Cities\n");
		const stale = run(["validate", "notes/Trip.canvas"]);
		expect(stale.status).toBe(1);
		expect(stale.stdout).toContain('"Places"');

		// Two notes with one name: the link names the note by its path.
		writeFileSync(join(folder, "notes/A/Plan.md"), "## One\n## Two\n");
		writeFileSync(join(folder, "notes/B/Plan.md"), "## Two\n");
		expect(run(["create", "--note", "notes/A/Plan.md", "-o", "notes/Plan.canvas"]).status).toBe(0);
		expect(run(["outline", "notes/Plan.canvas"]).stdout).toBe("- **[[A/Plan]]**\n\t- One [[A/Plan#One|↗]]\n\t- Two [[A/Plan#Two|↗]]\n");
		expect(run(["validate", "notes/Plan.canvas"]).status).toBe(0);

		expect(run(["create", "--note", "notes/Trip.md", "--outline", "-", "-o", "x.canvas"], "- A").status).toBe(2);
		expect(run(["create", "--note", "notes/Trip.md", "--root", "R", "-o", "x.canvas"]).status).toBe(2);
		expect(run(["create", "--note", "notes/None.md", "-o", "x.canvas"]).status).toBe(2);
	});

	it("leaves a canvas it can't convert untouched", () => {
		const data = mindmap("A\n  B", { plain: true, marks: false });
		data.edges.push({ id: "back", fromNode: "B", toNode: "A" });
		const text = JSON.stringify(data);
		writeFileSync(join(folder, "cycle.canvas"), text);
		const result = run(["convert", "cycle.canvas"]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("cycle");
		expect(readFileSync(join(folder, "cycle.canvas"), "utf8")).toBe(text);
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

describe("outline --opml", () => {
	it("prints the map as OPML, or one subtree of it", () => {
		const data = made(TRIP);
		const all = outline(data, { opml: true, title: "Trip plan" });
		expect(all).toMatchObject({ exitCode: 0, stderr: "" });
		expect(all.stdout).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<opml version="2\.0">/);
		expect(all.stdout).toContain("<title>Trip plan</title>");
		expect(all.stdout).toContain('<outline text="Budget&#10;in yen">\n\t\t\t\t<outline text="**Flights**"/>');
		expect(all.stdout.endsWith("</opml>")).toBe(true);
		const food = outline(data, { opml: true, node: "Food" }).stdout;
		expect(food).toContain("<title>Food</title>");
		expect(food).not.toContain("Places");
	});
});
