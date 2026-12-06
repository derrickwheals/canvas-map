import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The core is plain TypeScript: no Obsidian, no DOM, so it runs (and is tested) in Node.
describe("src/core", () => {
	const dir = fileURLToPath(new URL("../src/core", import.meta.url));
	const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));

	it.each(files)("%s imports only other core modules", (file) => {
		const source = readFileSync(join(dir, file), "utf8");
		const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
		expect(imports.filter((spec) => !spec?.startsWith("./"))).toEqual([]);
	});
});
