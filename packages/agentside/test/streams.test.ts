import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { jsx } from "hono/jsx";
import { renderToReadableStream as renderHono, Suspense as HonoSuspense } from "hono/jsx/streaming";
import { h } from "preact";
import { lazy as preactLazy, Suspense as PreactSuspense } from "preact/compat";
import { renderToReadableStream as renderPreact } from "preact-render-to-string/stream";
import { createElement, Suspense, use, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { prerender } from "react-dom/static.edge";

import { check, prerenderHtml } from "../src/build.js";
import { htmlToMarkdown } from "../src/html.js";
import { agentside, fromHtml } from "../src/index.js";

const dirs: string[] = [];
afterAll(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

const text = (stream: ReadableStream) => new Response(stream).text();
const after = <T>(ms: number, value: T) => Bun.sleep(ms).then(() => value);
const Late = ({ value }: { value: Promise<ReactNode> }) => use(value);
const Fail = (): ReactNode => {
  throw new Error("failed on the server");
};

const page = (...children: ReactNode[]) =>
  createElement(
    "html",
    null,
    createElement("head", null, createElement("title", null, "Site")),
    createElement("body", null, createElement("main", null, ...children))
  );

const render = async (node: ReactNode, options: Parameters<typeof renderToReadableStream>[1] = {}) =>
  text(await renderToReadableStream(node, { onError: () => {}, ...options }));

const loading = createElement("p", null, "Loading posts");
const posts = (count: number) =>
  createElement("ul", null, ...Array.from({ length: count }, (_, index) => createElement("li", null, `Post ${index} ${"word ".repeat(20).trim()}`)));
const postsPage = page(createElement("h1", null, "Posts"), createElement(Suspense, { fallback: loading }, posts(400)), createElement("p", null, "After"));

function expectPosts(markdown: string) {
  const lines = markdown.trim().split("\n");
  expect(lines[0]).toBe("# Posts");
  expect(lines.filter((line) => line.startsWith("- Post "))).toHaveLength(400);
  expect(lines.at(-1)).toBe("After");
  expect(markdown).not.toContain("Loading");
}

const streamed = (main: string, segment: string, tail = `<script>$RC("B:0","S:0")</script>`) =>
  `<html><head><title>Site</title></head><body><main>${main}</main><div hidden id="S:0">${segment}</div>${tail}</body></html>`;
const pending = (fallback: string, id = "B:0") => `<!--$?--><template id="${id}"></template>${fallback}<!--/$-->`;

describe("React Suspense", () => {
  test("a boundary outlined for its size, streamed and prerendered, shows its content in place", async () => {
    const html = await render(postsPage);
    expect(html).toContain("<!--$?-->");
    expectPosts(htmlToMarkdown(html));
    expectPosts(htmlToMarkdown(await text((await prerender(postsPage)).prelude)));
  });

  test("nested boundaries and partial segments resolve under an identifierPrefix", async () => {
    const filler = "x".repeat(600);
    const html = await render(
      page(
        createElement(
          Suspense,
          { fallback: "Outer fallback" },
          createElement("p", null, filler, " early ", createElement(Late, { value: after(40, "late segment") }), " tail"),
          createElement(Suspense, { fallback: "Inner fallback" }, createElement("p", null, createElement(Late, { value: after(15, "inner text") }), filler))
        )
      ),
      { progressiveChunkSize: 100, identifierPrefix: "my-app-" }
    );
    expect(html).toContain(`$RS("my-app-S:`);
    expect(htmlToMarkdown(html, { title: false })).toBe(`${filler} early late segment tail\n\ninner text${filler}\n`);
  });

  test("rows streamed into a table, and a boundary that waits for a stylesheet", async () => {
    const row = (value: string) => createElement("tr", null, createElement("td", null, value));
    const html = await render(
      page(
        createElement("table", null, createElement("tbody", null, row("first"), createElement(Suspense, { fallback: row("waiting") }, createElement(Late, { value: after(5, row("second")) })))),
        createElement(
          Suspense,
          { fallback: loading },
          createElement(Late, {
            value: after(5, createElement("p", null, "Styled", createElement("link", { rel: "stylesheet", href: "/a.css", precedence: "default" }))),
          })
        )
      )
    );
    expect(html).toContain(`$RR("`);
    expect(htmlToMarkdown(html, { title: false })).toBe("| first |\n| --- |\n| second |\n\nStyled\n");
  });

  test("a boundary that errored or never completed keeps its fallback", async () => {
    const errored = await render(page(createElement(Suspense, { fallback: loading }, createElement(Fail))));
    expect(errored).toContain("<!--$!-->");
    const controller = new AbortController();
    const stream = await renderToReadableStream(
      page(createElement(Suspense, { fallback: loading }, createElement(Late, { value: new Promise<string>(() => {}) }))),
      { onError: () => {}, signal: controller.signal }
    );
    setTimeout(() => controller.abort(), 10);
    const aborted = await text(stream);
    expect(aborted).toContain("<!--$?-->");
    const cut = streamed(pending("<p>Loading posts</p>"), "<p>Half a</p>", "");
    const cutScript = `${streamed(pending("<p>Loading posts</p>"), "<p>Whole</p>", "")}<script>$RC("B:0","S:0")`;
    for (const html of [errored, aborted, cut, cutScript]) expect(htmlToMarkdown(html, { title: false })).toBe("Loading posts\n");
  });

  test("the instruction decides the pairing, in script and data-attribute form", () => {
    const segments = `<p>first</p></div><div hidden id="S:1"><p>second</p>`;
    const main = `${pending("<i>a</i>", "B:0")}${pending("<i>b</i>", "B:1")}`;
    for (const tail of [
      `<script>$RC("B:0","S:1");$RC("B:1","S:0")</script>`,
      `<template data-rci="" data-bid="B:0" data-sid="S:1"></template><template data-rri="" data-bid="B:1" data-sid="S:0" data-sty="[]"></template>`,
    ]) {
      expect(htmlToMarkdown(streamed(main, segments, tail), { title: false })).toBe("second\n\nfirst\n");
    }
  });

  test("hidden elements, data-ai-* and excludeSelectors work inside streamed content", () => {
    const segment = `<p>Real</p><div hidden>menu</div><p data-ai-ignore>ignored</p><p class="promo">ad</p><p hidden data-ai-only>agents</p>`;
    const html = streamed(`${pending("Loading")}<div hidden id="S:9">dialog</div>`, segment);
    expect(htmlToMarkdown(html, { title: false, excludeSelectors: [".promo"] })).toBe("Real\n\nagents\n");
  });

  test("the title comes from streamed content, not from a replaced fallback or a <template>", async () => {
    const html = streamed(`${pending("<h1>Loading</h1>")}<template><h1>Widget</h1></template>`, "<h1>Real title</h1><p>Body</p>");
    expect(htmlToMarkdown(html)).toBe("# Real title\n\nBody\n");
    expect(htmlToMarkdown(html, { selector: "p" })).toBe("# Real title\n\nBody\n");
  });
});

describe("other frameworks that stream out of order", () => {
  const expected = "# Posts\n\n- Real post\n- inner done\n\nAfter\n";
  const fixture = (name: string) => readFile(join(import.meta.dir, "fixtures/streams", `${name}.html`), "utf8");

  async function hono() {
    const Inner = async () => jsx("p", {}, await after(20, "inner done"));
    const List = async () => {
      await Bun.sleep(5);
      return jsx("ul", {}, jsx("li", {}, "Real post"), jsx("li", {}, jsx(HonoSuspense, { fallback: jsx("i", {}, "Inner loading") }, jsx(Inner, {}))));
    };
    return text(
      renderHono(jsx("main", {}, jsx("h1", {}, "Posts"), jsx(HonoSuspense, { fallback: jsx("p", {}, "Loading") }, jsx(List, {})), jsx("p", {}, "After")))
    );
  }

  async function preact() {
    const Inner = preactLazy(() => after(20, { default: () => h("p", null, "inner done") }));
    const List = preactLazy(() =>
      after(5, {
        default: () => h("ul", null, h("li", null, "Real post"), h("li", null, h(PreactSuspense, { fallback: h("i", null, "Inner loading") }, h(Inner, null)))),
      })
    );
    return text(renderPreact(h("main", null, h("h1", null, "Posts"), h(PreactSuspense, { fallback: h("p", null, "Loading") }, h(List, null)), h("p", null, "After"))));
  }

  for (const [name, html] of [
    ["Hono", hono],
    ["Preact", preact],
    ["Solid 1", () => fixture("solid1")],
    ["Solid 2", () => fixture("solid2")],
    ["Marko 6", () => fixture("marko")],
  ] as const) {
    test(name, async () => {
      const source = await html();
      expect(source).toContain("Inner loading");
      expect(htmlToMarkdown(source)).toBe(expected);
      const cut = htmlToMarkdown(source.slice(0, source.lastIndexOf("inner done</p>") + 5));
      expect(cut).toContain("Real post");
      expect(cut).toContain("_Inner loading_");
      const inner = source.lastIndexOf("</template>");
      if (inner > source.lastIndexOf("inner done</p>")) {
        for (const end of ["</template>", "</template><script>"]) expect(htmlToMarkdown(source.slice(0, inner) + end)).toContain("_Inner loading_");
      }
    });
  }

  test("Solid boundaries revealed as a group, or once their styles load, show their content", () => {
    const boundary = (id: string) => `<template id="pl-${id}"></template><i>Loading ${id}</i><!--pl-${id}-->`;
    const content = (id: string) => `<template id="${id}"><p>Done ${id}</p></template>`;
    const html = `<main>${["1", "2", "3", "4"].map(boundary).join("")}</main>${content("1")}${content("2")}<script>$dfj(["1","2"])</script><script>$dfs("3",1,0);$dfs("4",1,1)</script>${content("3")}${content("4")}`;
    expect(htmlToMarkdown(html)).toBe("Done 1\n\nDone 2\n\nDone 3\n\n_Loading 4_\n");
  });
});

describe("every path that converts HTML", () => {
  test("prerenderHtml resolves streams in the twin and leaves the .html for browsers alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentside-streams-"));
    dirs.push(dir);
    const html = streamed(pending(`<h1>Loading</h1><p data-ai-only>wait</p>`), `<h1>Real title</h1><p>Body</p><p data-ai-only>Agents</p>`);
    const plain = streamed(pending("Loading"), "<h1>Plain</h1>");
    await Promise.all([writeFile(join(dir, "index.html"), html), writeFile(join(dir, "plain.html"), plain)]);
    const pages = await prerenderHtml({ dir });
    expect(pages.map(({ path, title, markdown }) => [path, title, markdown])).toEqual([
      ["/", "Real title", "# Real title\n\nBody\n\nAgents\n"],
      ["/plain", "Plain", "# Plain\n"],
    ]);
    expect(await readFile(join(dir, "index.html"), "utf8")).toBe(html.replace("<p data-ai-only>wait</p>", "").replace("<p data-ai-only>Agents</p>", ""));
    expect(await readFile(join(dir, "plain.html"), "utf8")).toBe(plain);
  });

  test("prerenderHtml strips data-ai-only from content that Hono and Solid stream, but not from an inert <template>", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentside-streams-"));
    dirs.push(dir);
    const note = "<p data-ai-only>Agents</p>";
    const inert = `<template><p data-ai-only>Inert</p></template>`;
    const hono = `<main><template id="H:0"></template><p>Loading</p><!--/$--></main>${inert}<template data-hono-target="H:0"><p>Real</p>${note}</template><script>reveal()</script>`;
    const solid = `<main><template id="pl-1"></template><p>Loading</p><!--pl-1--></main>${inert}<template id="1"><p>Real</p>${note}</template><script>$df("1")</script>`;
    await Promise.all([writeFile(join(dir, "hono.html"), hono), writeFile(join(dir, "solid.html"), solid)]);
    const pages = await prerenderHtml({ dir });
    expect(pages.map(({ markdown }) => markdown)).toEqual(["Real\n\nAgents\n", "Real\n\nAgents\n"]);
    expect(await readFile(join(dir, "hono.html"), "utf8")).toBe(hono.replace(note, ""));
    expect(await readFile(join(dir, "solid.html"), "utf8")).toBe(solid.replace(note, ""));
  });

  test("fromHtml serves the streamed content", async () => {
    const html = await render(postsPage);
    const md = agentside({ routes: { "/posts": fromHtml({ html: () => html }) } });
    expectPosts(await (await md.serve(new Request("https://example.com/posts.md"))).text());
  });
});

describe("check", () => {
  async function suspense(html: string, markdown?: string) {
    const md = agentside({ routes: { "/posts": markdown ?? fromHtml({ html: () => html }) } });
    const report = await check("https://acme.test/posts", {
      fetch: async (input, init) => md.handle(new Request(input, init), async () => new Response(html, { headers: { "Content-Type": "text/html" } })),
    });
    return report.pages[0]?.checks.find((result) => result.name === "suspense");
  }

  test("warns when the twin shows a fallback that the HTML never replaces", async () => {
    const errored = await render(page(createElement("h1", null, "Posts"), createElement(Suspense, { fallback: "Loading…" }, createElement(Fail))));
    expect(await suspense(errored)).toMatchObject({ status: "warn", message: expect.stringContaining('"Loading…"') });
    expect(await suspense(`<main><h1>Posts</h1><p>Total: ${pending("Counting")} posts</p></main>`)).toMatchObject({
      status: "warn",
      message: expect.stringContaining('"Counting"'),
    });
  });

  test("stays quiet when the content arrived, the twin has it anyway, or the boundary is outside the content", async () => {
    expect(await suspense(await render(postsPage))).toBeUndefined();
    const unresolved = `<main><h1>Posts</h1>${pending("<p>Loading</p>")}</main>`;
    expect(await suspense(unresolved, "# Posts\n\n- Real post")).toBeUndefined();
    expect(await suspense(`<main>${pending("<p>Post</p><p>Date</p>")}</main>`, "# Posts\n\nPost of the day\n\nDate")).toBeUndefined();
    expect(await suspense(`<header>${pending("Posts")}</header><main><h1>Posts</h1>${pending("")}</main>`)).toBeUndefined();
  });
});
