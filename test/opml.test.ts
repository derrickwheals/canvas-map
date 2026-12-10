import { describe, expect, it } from "vitest";
import { canvasOpml } from "../src/core/opml";
import type { CanvasData } from "../src/core/types";
import { dedent, mindmap } from "./helpers";

describe("canvasOpml", () => {
	const map = mindmap(dedent(`
		Trip
		  Food [-]
		    Ramen
		  Places <
		    Kyoto
		Other
	`));

	it("writes every tree as nested outline elements, folded parts included", () => {
		expect(canvasOpml(map, { title: "Japan" })).toBe(
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<opml version="2.0">',
				"\t<head>",
				"\t\t<title>Japan</title>",
				"\t</head>",
				"\t<body>",
				'\t\t<outline text="Trip">',
				'\t\t\t<outline text="Food">',
				'\t\t\t\t<outline text="Ramen"/>',
				"\t\t\t</outline>",
				'\t\t\t<outline text="Places">',
				'\t\t\t\t<outline text="Kyoto"/>',
				"\t\t\t</outline>",
				"\t\t</outline>",
				'\t\t<outline text="Other"/>',
				"\t</body>",
				"</opml>",
				"",
			].join("\n"),
		);
	});

	it("writes only the given subtrees, titled by default after the first one", () => {
		const opml = canvasOpml(map, { roots: ["Food"] });
		expect(opml).toContain("<title>Food</title>");
		expect(opml).toContain('<outline text="Food">\n\t\t\t<outline text="Ramen"/>\n\t\t</outline>\n\t</body>');
		expect(opml).not.toContain("Trip");
	});

	it("escapes markup, keeps line breaks and tabs, and drops characters XML forbids", () => {
		const data: CanvasData = structuredClone(map);
		const ramen = data.nodes.find((n) => n.id === "Ramen");
		if (!ramen) throw new Error("fixture");
		ramen.text = 'Ramen & "gyoza" <b>\n\tin Osaka\u0007';
		expect(canvasOpml(data, { title: "A < B & C" })).toContain("<title>A &lt; B &amp; C</title>");
		expect(canvasOpml(data)).toContain('<outline text="Ramen &amp; &quot;gyoza&quot; &lt;b&gt;&#10;&#9;in Osaka"/>');
	});

	it("writes file nodes as wikilinks and link nodes with their url", () => {
		const data: CanvasData = structuredClone(map);
		const ramen = data.nodes.find((n) => n.id === "Ramen");
		const kyoto = data.nodes.find((n) => n.id === "Kyoto");
		if (!ramen || !kyoto) throw new Error("fixture");
		Object.assign(ramen, { type: "link", url: "https://example.com/?a=1&b=2", text: undefined });
		Object.assign(kyoto, { type: "file", file: "Kyoto.md", subpath: "#Temples", text: undefined });
		const opml = canvasOpml(data);
		expect(opml).toContain('<outline text="https://example.com/?a=1&amp;b=2" type="link" url="https://example.com/?a=1&amp;b=2"/>');
		expect(opml).toContain('<outline text="![[Kyoto.md#Temples]]"/>');
	});

	it("is well-formed XML that reads back to the same tree", () => {
		const opml = canvasOpml(mindmap("Root\n  A\n    A1\n  B"));
		const texts = [...opml.matchAll(/<outline text="([^"]*)"/g)].map((m) => m[1]);
		expect(texts).toEqual(["Root", "A", "A1", "B"]);
		const opens = (opml.match(/<outline [^>]*[^/]>/g) ?? []).length;
		expect(opens).toBe((opml.match(/<\/outline>/g) ?? []).length);
	});
});
