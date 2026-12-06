import esbuild from "esbuild";
import builtins from "builtin-modules";
import { copyFileSync, mkdirSync } from "node:fs";

// Builds straight into the test vault, so `obsidian plugin:reload` picks up the change.
// Pass --out=<dir> to build somewhere else (for a release, say).
const outArg = process.argv.find((a) => a.startsWith("--out="));
const outdir = outArg ? outArg.slice("--out=".length) : "test-vault/.obsidian/plugins/canvas-mindmap";
const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");

mkdirSync(outdir, { recursive: true });
const ctx = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
	format: "cjs",
	target: "es2022",
	sourcemap: production ? false : "inline",
	minify: production,
	logLevel: "info",
	outfile: `${outdir}/main.js`,
});
copyFileSync("manifest.json", `${outdir}/manifest.json`);
copyFileSync("styles.css", `${outdir}/styles.css`);
if (watch) await ctx.watch();
else {
	await ctx.rebuild();
	await ctx.dispose();
}
