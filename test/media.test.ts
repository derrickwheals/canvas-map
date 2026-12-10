import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { add, create, outline, validate } from "../src/cli/commands";
import { findVault, vaultResolver } from "../src/cli/media";
import { estimatedIds } from "../src/core/estimate";
import { sequentialIds } from "../src/core/ids";
import { buildForest } from "../src/core/model";
import { hasEmbed, imageSize, mediaSize, parseEmbed } from "../src/core/media";
import { pasteOutline } from "../src/core/ops";
import { canvasOutline, parseOutline } from "../src/core/outline";
import type { CanvasData } from "../src/core/types";
import { deepFreeze, invariantViolations, mindmap } from "./helpers";

/** The first bytes of a PNG of the given size: signature and IHDR are all `imageSize` reads. */
function png(width: number, height: number): Uint8Array {
	const b = new Uint8Array(33);
	b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	new DataView(b.buffer).setUint32(16, width);
	new DataView(b.buffer).setUint32(20, height);
	return b;
}

function jpeg(width: number, height: number): Uint8Array {
	// SOI, an APP0 segment to skip, then SOF0 with the size.
	const app0 = [0xff, 0xe0, 0, 6, 0x4a, 0x46, 0x49, 0x46];
	const sof = [0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0];
	return new Uint8Array([0xff, 0xd8, ...app0, ...sof]);
}

function gif(width: number, height: number): Uint8Array {
	return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, width & 255, width >> 8, height & 255, height >> 8]);
}

describe("parseEmbed", () => {
	it("reads wikilink embeds, with a subpath and a size", () => {
		expect(parseEmbed("![[photo.png]]")).toEqual({ link: "photo.png" });
		expect(parseEmbed("  ![[Attachments/photo.png]] ")).toEqual({ link: "Attachments/photo.png" });
		expect(parseEmbed("![[report.pdf#page=3]]")).toEqual({ link: "report.pdf", subpath: "#page=3" });
		expect(parseEmbed("![[photo.png|300]]")).toEqual({ link: "photo.png", width: 300 });
		expect(parseEmbed("![[photo.png|300x200]]")).toEqual({ link: "photo.png", width: 300, height: 200 });
		expect(parseEmbed("![[photo.png|a caption]]")).toEqual({ link: "photo.png" });
	});

	it("reads Markdown image embeds of local files", () => {
		expect(parseEmbed("![](Attachments/my%20photo.png)")).toEqual({ link: "Attachments/my photo.png" });
		expect(parseEmbed("![A diagram|250](<Some folder/diagram.png>)")).toEqual({ link: "Some folder/diagram.png", width: 250 });
		expect(parseEmbed('![](report.pdf#page=2 "Report")')).toEqual({ link: "report.pdf", subpath: "#page=2" });
	});

	it("is null for anything but a single local embed", () => {
		for (const text of ["photo.png", "[[photo.png]]", "Diagram ![[photo.png]]", "![[a.png]] ![[b.png]]", "![](https://example.com/a.png)", "![[]]", "![[a.png]]\nmore"]) {
			expect(parseEmbed(text), text).toBeNull();
		}
	});

	it("hasEmbed finds an embed anywhere in text", () => {
		expect(hasEmbed("Diagram\n![[photo.png]]")).toBe(true);
		expect(hasEmbed("see ![x](a.png)")).toBe(true);
		expect(hasEmbed("[[Note]] and [link](a.md)")).toBe(false);
	});
});

describe("imageSize and mediaSize", () => {
	it("reads PNG, JPEG and GIF sizes", () => {
		expect(imageSize(png(1600, 900))).toEqual({ width: 1600, height: 900 });
		expect(imageSize(jpeg(640, 480))).toEqual({ width: 640, height: 480 });
		expect(imageSize(gif(32, 64))).toEqual({ width: 32, height: 64 });
		expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
	});

	it("sizes images by their shape, PDFs as pages, and honours a width", () => {
		expect(mediaSize("a.png", {}, { width: 1600, height: 900 })).toEqual({ width: 400, height: 225 });
		expect(mediaSize("a.png")).toEqual({ width: 400, height: 300 });
		// Tall images are narrowed rather than made very tall.
		expect(mediaSize("a.jpg", {}, { width: 1000, height: 2000 })).toEqual({ width: 300, height: 600 });
		expect(mediaSize("a.png", { width: 200 }, { width: 1600, height: 900 })).toEqual({ width: 200, height: 113 });
		expect(mediaSize("Docs/Report.PDF")).toEqual({ width: 400, height: 520 });
		expect(mediaSize("Note.md")).toEqual({ width: 400, height: 300 });
	});
});

describe("pasteOutline with embeds", () => {
	const base = deepFreeze(mindmap("Root"));

	it("makes an item that is only an embed a file node, with its children under it", () => {
		const items = parseOutline("- Design\n\t- ![[diagram.png]]\n\t\t- Notes on it\n\t- ![[spec.pdf#page=2]]") ?? [];
		const resolveEmbed = (e: { link: string }) => (e.link === "diagram.png" ? { path: "Assets/diagram.png", natural: { width: 800, height: 400 } } : null);
		const { data } = pasteOutline(base, "Root", items, { newId: sequentialIds("n"), resolveEmbed });
		const diagram = data.nodes.find((n) => n.type === "file" && n.file === "Assets/diagram.png");
		const spec = data.nodes.find((n) => n.file === "spec.pdf");
		expect(diagram).toMatchObject({ width: 400, height: 200 });
		expect(diagram?.text).toBeUndefined();
		// Unresolved: the link as written.
		expect(spec).toMatchObject({ type: "file", subpath: "#page=2", width: 400, height: 520 });
		const forest = buildForest(data);
		const notes = data.nodes.find((n) => n.text === "Notes on it");
		expect(forest.nodes.get(notes?.id ?? "")?.parent).toBe(diagram?.id);
		expect(invariantViolations(data)).toEqual([]);
	});

	it("keeps an embed with a label in a text node", () => {
		const items = parseOutline("- Diagram ![[diagram.png]]") ?? [];
		const { data } = pasteOutline(base, "Root", items, { newId: sequentialIds("n") });
		expect(data.nodes.find((n) => n.id !== "Root")).toMatchObject({ type: "text", text: "Diagram ![[diagram.png]]" });
	});

	it("round-trips through an exported outline", () => {
		const items = parseOutline("- ![[Assets/diagram.png]]\n- ![[spec.pdf#page=2]]") ?? [];
		const { data } = pasteOutline(base, "Root", items, { newId: sequentialIds("n") });
		expect(canvasOutline(data)).toBe("- Root\n\t- ![[Assets/diagram.png]]\n\t- ![[spec.pdf#page=2]]");
	});
});

describe("embeds through the command-line tool", () => {
	let vault: string;
	beforeAll(() => {
		vault = mkdtempSync(join(tmpdir(), "mindmap-vault-"));
		mkdirSync(join(vault, ".obsidian"));
		mkdirSync(join(vault, "Attachments"));
		mkdirSync(join(vault, "Projects/Launch"), { recursive: true });
		writeFileSync(join(vault, "Attachments/wide.png"), png(1200, 600));
		writeFileSync(join(vault, "Projects/Launch/wide.png"), png(100, 100));
		writeFileSync(join(vault, "Attachments/brief.pdf"), "%PDF-1.4\n");
		writeFileSync(join(vault, "Projects/Launch/Plan.md"), "# Plan\n");
	});
	afterAll(() => rmSync(vault, { recursive: true, force: true }));

	it("finds the vault above the map", () => {
		expect(findVault(join(vault, "Projects/Launch"))).toBe(vault);
		expect(findVault(tmpdir())).toBeNull();
	});

	it("resolves links as Obsidian does: from the top, from the map's folder, then by name, nearest first", () => {
		const resolve = vaultResolver(vault, join(vault, "Projects/Launch/Map.canvas"));
		expect(resolve({ link: "Attachments/wide.png" })).toEqual({ path: "Attachments/wide.png", natural: { width: 1200, height: 600 } });
		expect(resolve({ link: "wide.png" })?.path).toBe("Projects/Launch/wide.png");
		expect(resolve({ link: "BRIEF.pdf" })).toEqual({ path: "Attachments/brief.pdf" });
		expect(resolve({ link: "Plan" })).toEqual({ path: "Projects/Launch/Plan.md" });
		expect(resolve({ link: "../../Attachments/brief.pdf" })).toEqual({ path: "Attachments/brief.pdf" });
		expect(resolve({ link: "nowhere.png" })).toBeNull();
		const fromTop = vaultResolver(vault, join(vault, "Map.canvas"));
		expect(fromTop({ link: "wide.png" })?.path).toBe("Attachments/wide.png");
	});

	it("creates file nodes the plugin won't refit, and a valid map", () => {
		const resolveEmbed = vaultResolver(vault, join(vault, "Projects/Launch/Map.canvas"));
		const result = create("- Launch\n\t- Brief\n\t\t- ![[brief.pdf]]\n\t- Visuals\n\t\t- ![[Attachments/wide.png]]", { resolveEmbed });
		expect(result).toMatchObject({ exitCode: 0, stdout: "5 nodes, 2 files." });
		const data = result.data as CanvasData;
		expect(data.nodes.filter((n) => n.type === "file").map((n) => [n.file, n.width, n.height])).toEqual([
			["Attachments/brief.pdf", 400, 520],
			["Attachments/wide.png", 400, 200],
		]);
		expect(estimatedIds(data).every((id) => data.nodes.find((n) => n.id === id)?.type === "text")).toBe(true);
		expect(validate(data).exitCode).toBe(0);
		expect(outline(data).stdout).toContain("\t\t- ![[Attachments/wide.png]]");

		const added = add(data, "Visuals", "- ![[wide.png]]", { resolveEmbed });
		expect(added.exitCode).toBe(0);
		expect(added.data?.nodes.some((n) => n.file === "Projects/Launch/wide.png")).toBe(true);
	});

	it("refuses an outline whose embeds name no file, and writes nothing", () => {
		const resolveEmbed = vaultResolver(vault, join(vault, "Map.canvas"));
		const result = create("- Map\n\t- ![[missing.png]]\n\t- ![[gone.pdf]]", { resolveEmbed });
		expect(result.exitCode).toBe(2);
		expect(result.data).toBeUndefined();
		expect(result.stderr).toContain("missing.png");
		expect(result.stderr).toContain("gone.pdf");
	});
});
