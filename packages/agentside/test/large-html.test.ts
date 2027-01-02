import { describe, expect, test } from "bun:test";

import { htmlToMarkdown } from "../src/html.js";

const LIMIT_MS = 5000;
const SIZE = 200_000;

describe("large documents", () => {
  for (const [name, unit] of [
    ["nested blocks", "<div>"],
    ["nested inline elements", "<span>"],
    ["nested links", "<a href=x><div>"],
    ["nested lists", "<ul><li>"],
    ["nested quotes", "<blockquote>"],
    ["flat blocks", "<div>x</div>"],
    ["brackets", ")["],
  ] as const) {
    test(`${name} convert quickly`, () => {
      const html = `<main>${unit.repeat(Math.ceil(SIZE / unit.length))}end</main>`;
      const started = performance.now();
      expect(htmlToMarkdown(html)).toContain("end");
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    });
  }

  test("empty paragraphs in a link convert quickly", () => {
    const started = performance.now();
    htmlToMarkdown(`<main><a href=x>${"<p>".repeat(SIZE / 3)}</a></main>`);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });

  test("content inside and after very deep nesting is kept", () => {
    const deep = `${"<div>".repeat(2000)}<p>inside</p>${"</div>".repeat(2000)}`;
    const markdown = htmlToMarkdown(`<body><div><main>${deep}<h2>After</h2><p>rest</p></main></div><p>outside</p></body>`);
    expect(markdown).toContain("inside");
    expect(markdown).toContain("## After\n\nrest");
    expect(markdown).not.toContain("outside");
  });

  test("nesting below the limit keeps its structure", () => {
    expect(htmlToMarkdown(`<main>${"<div>".repeat(300)}<h2>Title</h2><p>text</p>${"</div>".repeat(300)}</main>`)).toBe("## Title\n\ntext\n");
  });

  test("many streamed boundaries, side by side and nested, convert quickly", () => {
    const count = 2000;
    const boundary = (id: number) => `<!--$?--><template id="B:${id}"></template>wait<!--/$-->`;
    const segment = (id: number, content: string) => `<div hidden id="S:${id}">${content}</div><script>$RC("B:${id}","S:${id}")</script>`;
    const ids = Array.from({ length: count }, (_, id) => id);
    const flat = `<main>${ids.map(boundary).join("")}</main>${ids.map((id) => segment(id, `<p>t${id}</p>`)).join("")}`;
    const nested = `<main>${boundary(0)}</main>${ids.map((id) => segment(id, `<p>t${id}</p>${id + 1 < count ? boundary(id + 1) : ""}`)).join("")}`;
    const expected = `${ids.map((id) => `t${id}`).join("\n\n")}\n`;
    const started = performance.now();
    expect(htmlToMarkdown(flat)).toBe(expected);
    expect(htmlToMarkdown(nested)).toBe(expected);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });
});
