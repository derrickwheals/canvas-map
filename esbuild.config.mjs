import esbuild from "esbuild";
import builtins from "builtin-modules";
import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";

// Builds the plugin straight into the test vault, so `obsidian plugin:reload` picks up the change.
// Pass --out=<dir> to build it somewhere else (for a release, say). Also builds the command-line
// tool into dist/cli/ (--cli-out=<file> for elsewhere); --cli builds only that.
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const outdir = arg("out") ?? "test-vault/.obsidian/plugins/canvas-map";
const cliOut = arg("cli-out") ?? "dist/cli/mindmap.mjs";
const cliOnly = process.argv.includes("--cli");
const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");
const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));

const builds = [
	{
		entryPoints: ["src/cli/main.ts"],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node18",
		banner: { js: "#!/usr/bin/env node" },
		define: { __VERSION__: JSON.stringify(version) },
		logLevel: cliOnly ? "warning" : "info",
		outfile: cliOut,
		plugins: [{ name: "executable", setup: (build) => build.onEnd((r) => void (r.errors.length === 0 && chmodSync(cliOut, 0o755))) }],
	},
];

if (!cliOnly) {
	mkdirSync(outdir, { recursive: true });
	builds.push({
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
}

for (const options of builds) {
	const ctx = await esbuild.context(options);
	if (watch) await ctx.watch();
	else {
		await ctx.rebuild();
		await ctx.dispose();
	}
}
