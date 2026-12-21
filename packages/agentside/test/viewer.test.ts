import { describe, expect, test } from "bun:test";

import { viewerPage, wantsViewer } from "../src/viewer.js";

const page = { path: "/docs", canonical: "https://acme.dev/docs" };

describe("viewerPage", () => {
  test("the title is the first h1 outside frontmatter and code fences, falling back to the path", () => {
    const markdown = '---\n# draft\ntitle: "x"\n---\n\n```sh\n# not a title\n```\n\n## Section\n\n# Getting started\n\n# Later\n';
    const html = viewerPage(markdown, page);
    expect(html).toContain("<title>Getting started</title>");
    expect(html).toContain('<span class="c cs">```sh</span>\n<span class="c"># not a title</span>\n<span class="c ce">```</span>');
    expect(html).toContain("<header><span><b>/docs.md</b></span>");
    expect(viewerPage("no heading", page)).toContain("<title>/docs</title>");
  });

  test("links with a safe scheme become anchors and quotes in URLs stay inside the attribute", () => {
    const html = viewerPage('[a](https://x.dev/a"b) <https://y.dev> [m](mailto:hi@acme.dev) [d](data:text/html,x) https://z.dev/p.', page);
    expect(html).toContain('<a href="https://x.dev/a&quot;b">');
    expect(html).toContain('&lt;<a href="https://y.dev">https://y.dev</a>&gt;');
    expect(html).toContain('<a href="mailto:hi@acme.dev">');
    expect(html).not.toContain('href="data:');
    expect(html).toContain('<a href="https://z.dev/p">https://z.dev/p</a>.');
  });
});

describe("wantsViewer", () => {
  test("only Accept headers that lead with text/html and never mention markdown", () => {
    expect(wantsViewer("text/html,application/xhtml+xml,*/*;q=0.8")).toBe(true);
    expect(wantsViewer("TEXT/HTML")).toBe(true);
    expect(wantsViewer("*/*")).toBe(false);
    expect(wantsViewer(null)).toBe(false);
    expect(wantsViewer("text/html-foo")).toBe(false);
    expect(wantsViewer("text/html, text/markdown;q=0.5")).toBe(false);
    expect(wantsViewer("application/json, text/html")).toBe(false);
    expect(wantsViewer("text/html;q=0, */*")).toBe(false);
    expect(wantsViewer("text/html;q=0.5, */*")).toBe(true);
  });
});

describe("viewerPage inline code", () => {
  test("code spans are shaded and never linked, table pipes are dimmed", () => {
    const html = viewerPage("Run `curl https://x.dev` now\n| `a` | b |\n| [c](https://x.dev/a|b) |", page);
    expect(html).toContain('<span class="k">`curl https://x.dev`</span>');
    expect(html).not.toContain('href="https://x.dev"');
    expect(html).toContain('<span class="m">|</span> <span class="k">`a`</span> <span class="m">|</span> b <span class="m">|</span>');
    expect(html).toContain('<a href="https://x.dev/a|b">');
  });
});

describe("viewerPage hardening", () => {
  test("a path with extra leading slashes never links to another host", () => {
    const html = viewerPage("# x", { path: "//evil.com", canonical: "https://site.dev//evil.com" });
    expect(html).toContain('<a href="/evil.com">View page</a>');
    expect(html).not.toContain('href="//evil.com"');
  });

  test("CRLF markdown keeps its title and shading", () => {
    const html = viewerPage("# Hello\r\n\r\n- item\r\n", page);
    expect(html).toContain("<title>Hello</title>");
    expect(html).toContain('<span class="m">-</span>');
  });

  test("long runs of pipes and backticks render in linear time", () => {
    const started = performance.now();
    viewerPage(`|${"|".repeat(200_000)}|\nx${"`".repeat(200_000)}a`, page);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
