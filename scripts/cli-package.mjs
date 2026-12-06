// Turns the built tool in dist/cli/ into the npm package `canvas-map-cli`, with the command
// `mindmap`. The repository's own package stays private. Run through `npm run build:cli-package`,
// then `npm publish ./dist/cli`.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));
const out = "dist/cli";

const manifest = {
	name: "canvas-map-cli",
	version,
	description: "Create, read and extend Canvas Map mind maps (.canvas files) without Obsidian",
	type: "module",
	bin: { mindmap: "mindmap.mjs" },
	files: ["mindmap.mjs"],
	engines: { node: ">=18.3" },
	license: "MIT",
	author: "Derrick Wheals",
	repository: { type: "git", url: "git+https://github.com/derrickwheals/canvas-map.git" },
	homepage: "https://github.com/derrickwheals/canvas-map#agents-and-scripts",
	keywords: ["obsidian", "canvas", "json-canvas", "mind-map"],
};

const readme = `# canvas-map-cli

The \`mindmap\` command: create, read and extend [Canvas Map](https://github.com/derrickwheals/canvas-map) mind maps, which are ordinary JSON Canvas \`.canvas\` files, from a Markdown bulleted list.

\`\`\`bash
printf -- '- Trip\\n\\t- Food\\n\\t- Places\\n' | npx canvas-map-cli create --outline - -o Trip.canvas
npx canvas-map-cli help
\`\`\`
`;

writeFileSync(`${out}/package.json`, `${JSON.stringify(manifest, null, "\t")}\n`);
writeFileSync(`${out}/README.md`, readme);
copyFileSync("LICENSE", `${out}/LICENSE`);
console.log(`${out}: canvas-map-cli ${version}`);
