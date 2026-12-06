import esbuild from "esbuild";
import builtins from "builtin-modules";
import { copyFileSync } from "node:fs";

const outdir = "../test-vault/.obsidian/plugins/canvas-mindmap-spike";
const watch = process.argv.includes("--watch");

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
  format: "cjs",
  target: "es2020",
  sourcemap: "inline",
  logLevel: "info",
  outfile: `${outdir}/main.js`,
});
copyFileSync("manifest.json", `${outdir}/manifest.json`);
if (watch) await ctx.watch(); else { await ctx.rebuild(); await ctx.dispose(); }
