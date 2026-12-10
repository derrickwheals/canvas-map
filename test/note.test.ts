import { describe, expect, it } from "vitest";
import { hasHeading, headingAnchor, noteHeadings, noteOutline, sectionLink, sectionLinks } from "../src/core/note";
import type { OutlineItem } from "../src/core/outline";

const texts = (item: OutlineItem): unknown => (item.children.length === 0 ? item.text : { [item.text]: item.children.map(texts) });

const NOTE = [
	"---",
	"tags: [ai]",
	"# Not a heading: front matter",
	"---",
	"# Unhobbling agent harnesses",
	"",
	"Some prose that is left out.",
	"",
	"- Balance structure",
	"- Goldilocks zone",
	"",
	"## Verification rituals",
	"",
	"Prose.",
	"",
	"- Opus checks its own work",
	"\t- Nested",
	"\t  continued",
	"",
	"- After a blank line",
	"",
	"More prose.",
	"",
	"* Second list",
	"",
	"```",
	"# Not a heading: code",
	"- not an item",
	"```",
	"",
	"### Cost: 23%",
	"",
	"## Reasoning scaffolds ##",
	"",
	"| a | b |",
	"",
	"> - quoted",
].join("\n");

describe("noteOutline", () => {
	it("makes the headings branches linking to their sections, with each section's lists under them", () => {
		expect(texts(noteOutline(NOTE, "Unhobbling agent harnesses"))).toEqual({
			"**[[Unhobbling agent harnesses]]**": [
				"Balance structure",
				"Goldilocks zone",
				{
					"Verification rituals [[Unhobbling agent harnesses#Verification rituals|↗]]": [
						{ "Opus checks its own work": ["Nested\ncontinued"] },
						"After a blank line",
						"Second list",
						"Cost: 23% [[Unhobbling agent harnesses#Cost 23%|↗]]",
					],
				},
				"Reasoning scaffolds [[Unhobbling agent harnesses#Reasoning scaffolds|↗]]",
			],
		});
	});

	it("keeps every top-level heading as a branch when there is more than one", () => {
		const note = "Intro\n\n- Before\n\n# One\n- a\n## One A\n# Two\n";
		expect(texts(noteOutline(note, "N"))).toEqual({
			"**[[N]]**": ["Before", { "One [[N#One|↗]]": ["a", "One A [[N#One A|↗]]"] }, "Two [[N#Two|↗]]"],
		});
	});

	it("treats a first heading with the note's name as its title, even beside other top-level headings", () => {
		const note = "# Plan\n- a\n# Later\n## Sub\n";
		expect(texts(noteOutline(note, "Folder/Plan"))).toEqual({
			"**[[Folder/Plan]]**": ["a", { "Later [[Folder/Plan#Later|↗]]": ["Sub [[Folder/Plan#Sub|↗]]"] }],
		});
	});

	it("treats a lone top heading that isn't first as a branch", () => {
		const note = "## Early\n# Title\n";
		expect(texts(noteOutline(note, "N"))).toEqual({ "**[[N]]**": ["Early [[N#Early|↗]]", "Title [[N#Title|↗]]"] });
	});

	it("keeps a list's items when a continuation line is indented oddly", () => {
		expect(texts(noteOutline("- One\n\t- Two\n  odd\n- Three", "N"))).toEqual({ "**[[N]]**": [{ One: ["Two"] }, "Three"] });
	});

	it("gives just the root for a note with no headings or lists", () => {
		expect(noteOutline("Just prose.", "N")).toEqual({ text: "**[[N]]**", children: [] });
	});
});

describe("headings and links", () => {
	it("lists headings outside code and front matter", () => {
		expect(noteHeadings(NOTE).map((h) => `${h.level} ${h.text}`)).toEqual([
			"1 Unhobbling agent harnesses",
			"2 Verification rituals",
			"3 Cost: 23%",
			"2 Reasoning scaffolds",
		]);
	});

	it("names a heading in a link as Obsidian does", () => {
		expect(headingAnchor("Foo: bar")).toBe("Foo bar");
		expect(headingAnchor("A #tag and [[Link]]")).toBe("A tag and Link");
		expect(headingAnchor("Pipe | here ^ x")).toBe("Pipe here x");
		expect(sectionLink("Note", "Ünïcode & stuff?")).toBe("[[Note#Ünïcode & stuff?|↗]]");
	});

	it("finds links to headings, but not embeds, block links or plain note links", () => {
		const label = "A [[Note#One|↗]] [[Other#Top#Two]] ![[Pic#Three]] [[Note#^block]] [[Plain]] [[Note|alias]]";
		expect(sectionLinks(label)).toEqual([
			{ note: "Note", heading: "One" },
			{ note: "Other", heading: "Two" },
		]);
	});

	it("matches a linked heading ignoring case and the characters links drop", () => {
		const headings = noteHeadings("## Foo: bar\n## Last");
		expect(hasHeading(headings, "foo bar")).toBe(true);
		expect(hasHeading(headings, "Foo: bar")).toBe(true);
		expect(hasHeading(headings, "Missing")).toBe(false);
	});
});
