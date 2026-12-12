import { expect, test } from "bun:test";

import { negotiateFormat } from "../src/index.js";

// The table from the docs (negotiation.mdx): Accept → [contains, q-value].
const TABLE: readonly (readonly [accept: string | null, contains: string | null, qValue: string | null])[] = [
  [null, "html", "html"],
  ["text/html,*/*;q=0.8", "html", "html"],
  ["text/markdown", "markdown", "markdown"],
  ["text/markdown, text/html;q=0.9", "markdown", "markdown"],
  ["text/html, text/markdown", "markdown", "html"],
  ["text/html, text/markdown;q=0.5", "markdown", "html"],
  ["text/html, text/markdown;q=0", "html", "html"],
  ["text/x-markdown", "markdown", "markdown"],
  ["text/html, text/x-markdown;q=0", "html", "html"],
  ["TEXT/MARKDOWN", "markdown", "markdown"],
  ["*/*", "html", "html"],
  ["application/json", null, null],
  ["text/markdown;q=0", null, null],
];

test.each(TABLE)("Accept %p → contains: %p, q-value: %p", (accept, contains, qValue) => {
  expect(negotiateFormat(accept, "contains")).toBe(contains as never);
  expect(negotiateFormat(accept, "q-value")).toBe(qValue as never);
});

test("q-value mode is the default for negotiateFormat", () => {
  expect(negotiateFormat("text/html, text/markdown")).toBe("html");
});

test("q=0.5 is not mistaken for q=0", () => {
  expect(negotiateFormat("text/markdown;q=0.5", "contains")).toBe("markdown");
});
