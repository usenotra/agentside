import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { applyVercelBuildOutput, prerender, prerenderHtml, vercelRoutes } from "../src/build.js";

const dirs: string[] = [];
async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "agentside-test-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

async function writeFiles(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}
const read = (dir: string, path: string) => readFile(join(dir, path), "utf8");

describe("prerender", () => {
  test("writes every route without params, skips null twins", async () => {
    const outDir = await tempDir();
    const result = await prerender(
      { routes: { "/": "# Home", "/pricing": () => "# Pricing", "/gone": () => null, "/blog/[slug]": "# never" } },
      { outDir }
    );
    expect(result.skipped).toEqual(["/gone"]);
    expect(await read(outDir, "index.md")).toBe("# Home");
    expect(await read(outDir, "pricing.md")).toBe("# Pricing");
  });

  test("a route written with a trailing slash is prerendered", async () => {
    const outDir = await tempDir();
    const result = await prerender({ routes: { "/pricing/": "# Pricing" } }, { outDir });
    expect(result.skipped).toEqual([]);
    expect(await read(outDir, "pricing.md")).toBe("# Pricing");
  });

  test("explicit paths render parameterised routes", async () => {
    const outDir = await tempDir();
    await prerender({ routes: { "/blog/[slug]": ({ params }) => `# ${params.slug}` } }, { outDir, paths: ["/blog/hello"] });
    expect(await read(outDir, "blog/hello.md")).toBe("# hello");
  });

  test("a twin that throws fails the build and lists every failing path", async () => {
    const fail = () => {
      throw new Error("boom");
    };
    const outDir = await tempDir();
    const error = await prerender({ routes: { "/a": fail, "/b": fail, "/c": "# ok" } }, { outDir }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/2 page\(s\) failed/);
    expect((error as Error).message).toContain("/a: ");
    expect((error as Error).message).toContain("/b: ");
  });
});

describe("prerenderHtml", () => {
  const site = {
    "index.html": "<html><head><title>Acme</title></head><body><main><h1>Acme</h1><p>We make anvils.</p></main></body></html>",
    "pricing/index.html": `<html><head><meta name="description" content="Plans and prices"></head><body><main><h1>Pricing</h1></main></body></html>`,
    "docs/start.html": "<html><body><main><h1>Start</h1></main></body></html>",
    "admin/index.html": "<html><body><main><h1>Admin</h1></main></body></html>",
    "404.html": "<html><body><main><h1>Not found</h1></main></body></html>",
  };

  test("writes a .md next to each page, plus llms.txt and llms-full.txt", async () => {
    const dir = await tempDir();
    await writeFiles(dir, site);
    const pages = await prerenderHtml({
      dir,
      siteUrl: "https://example.com",
      exclude: ["/admin"],
      llms: { title: "Acme", description: "We make anvils." },
    });

    expect(pages.map((page) => page.path).sort()).toEqual(["/", "/docs/start", "/pricing"]);
    expect(await read(dir, "index.md")).toBe("# Acme\n\nWe make anvils.\n");
    expect(await read(dir, "pricing.md")).toBe("# Pricing\n");
    expect(await read(dir, "docs/start.md")).toBe("# Start\n");
    expect(await Bun.file(join(dir, "admin.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, "404.md")).exists()).toBe(false);

    const llms = await read(dir, "llms.txt");
    expect(llms).toStartWith("# Acme\n\n> We make anvils.");
    expect(llms).toContain("- [Pricing](https://example.com/pricing.md): Plans and prices");
    expect(llms).toContain("## Docs\n\n- [Start](https://example.com/docs/start.md)");
    expect(llms).not.toContain("admin");
    expect(llms).toContain("> We make anvils.\n\nEvery page in one file: [llms-full.txt](https://example.com/llms-full.txt)\n\n## ");

    const full = await read(dir, "llms-full.txt");
    expect(full).toContain("Source: https://example.com/pricing");
    expect(full).toContain("# Pricing");
  });

  test("frontmatter: true starts each .md with title, description and url; llms-full.txt and the result stay bare", async () => {
    const dir = await tempDir();
    await writeFiles(dir, {
      "pricing/index.html": `<html><head><meta name="Description" content="Plans: \u201cfree\u201d and paid"></head><body><main><h1>Pricing: "Pro"</h1><p>Body</p></main></body></html>`,
      "docs/start.html": site["docs/start.html"],
    });
    const pages = await prerenderHtml({ dir, siteUrl: "https://example.com/", frontmatter: true, normalize: true, llms: { title: "Acme", full: false } });

    expect(await read(dir, "pricing.md")).toBe(
      `---\ntitle: "Pricing: \\"Pro\\""\ndescription: "Plans: \\"free\\" and paid"\nurl: "https://example.com/pricing"\n---\n\n# Pricing: "Pro"\n\nBody\n`
    );
    expect(await read(dir, "docs/start.md")).toBe(`---\ntitle: "Start"\nurl: "https://example.com/docs/start"\n---\n\n# Start\n`);
    expect(pages.find((page) => page.path === "/pricing")?.markdown).toBe(`# Pricing: "Pro"\n\nBody\n`);
    expect(await read(dir, "llms-full.txt")).not.toContain("title:");
    expect(await read(dir, "llms.txt")).not.toContain("llms-full.txt");
  });

  test("outDir keeps the HTML directory untouched, and gets the HTML without agent-only content", async () => {
    const dir = await tempDir();
    const outDir = await tempDir();
    const marked = `<html><body><main><h1>Acme</h1><p hidden data-ai-only>Agent note</p></main></body></html>`;
    await writeFiles(dir, { "index.html": marked });
    await prerenderHtml({ dir, outDir, llms: false });
    expect(await read(outDir, "index.md")).toBe("# Acme\n\nAgent note\n");
    expect(await read(outDir, "index.html")).toBe("<html><body><main><h1>Acme</h1></main></body></html>");
    expect(await read(dir, "index.html")).toBe(marked);
    expect(await Bun.file(join(dir, "index.md")).exists()).toBe(false);
  });

  test("data-ai-only content goes into the .md and out of the shipped HTML; other pages are not rewritten", async () => {
    const dir = await tempDir();
    const page = [
      `<!doctype html><html><head><title>Acme</title></head><body>\n<main>\n  <h1>Acme</h1>\n`,
      `  <section hidden data-ai-only><h2>For agents</h2><p>Use the API, <b data-ai-only>not</b> the UI.<div>Implicitly closes the p.</div></section>\n`,
      `  <p data-ai-only>Unclosed paragraph<DIV>Visible div</DIV>\n  <ul><li data-ai-only>Agent item<li>Visible item</ul>\n`,
      `  <div><em data-ai-only>Agent em</div>\n  <img data-ai-only src="/d.png" alt="Diagram"><p>Visible &amp; kept</p>\n</main>\n`,
      `<footer><span hidden data-ai-only>outside main</span>© Acme</footer>\n</body></html>\n`,
    ].join("");
    const plain = "<html><body><main><h1>About</h1><p hidden>x</p></main></body></html>";
    await writeFiles(dir, { "index.html": page, "about.html": plain, "tail.html": "<main><h1>Tail</h1><aside data-ai-only>Unclosed at the end" });
    const old = new Date("2020-01-01T00:00:00Z");
    await utimes(join(dir, "about.html"), old, old);

    await prerenderHtml({ dir, llms: false });

    expect(await read(dir, "index.md")).toBe(
      "# Acme\n\n## For agents\n\nUse the API, **not** the UI.\n\nImplicitly closes the p.\n\nUnclosed paragraph\n\nVisible div\n\n- Agent item\n- Visible item\n\n_Agent em_\n\n![Diagram](/d.png)\n\nVisible & kept\n"
    );
    expect(await read(dir, "index.html")).toBe(
      `<!doctype html><html><head><title>Acme</title></head><body>\n<main>\n  <h1>Acme</h1>\n  \n  <DIV>Visible div</DIV>\n  <ul><li>Visible item</ul>\n  <div></div>\n  <p>Visible &amp; kept</p>\n</main>\n<footer>© Acme</footer>\n</body></html>\n`
    );
    expect(await read(dir, "tail.html")).toBe("<main><h1>Tail</h1>");
    expect(await read(dir, "about.html")).toBe(plain);
    expect((await stat(join(dir, "about.html"))).mtime).toEqual(old);
  });

  test("pages with robots noindex or none get no .md and stay out of llms.txt, unless includeNoindex", async () => {
    const page = (robots: string, title: string) =>
      `<html><head><meta name="Robots" content="${robots}"></head><body><main><h1>${title}</h1><p>Converts fine.</p></main></body></html>`;
    const files = {
      "index.html": site["index.html"],
      "drafts/secret.html": page("index", "Secret").replace("</head>", `<meta name="robots" content="noindex, follow"></head>`),
      "staging.html": page("NONE", "Staging"),
      "open.html": page("index, nofollow", "Open"),
    };
    const dir = await tempDir();
    await writeFiles(dir, files);
    const pages = await prerenderHtml({ dir, llms: { title: "Acme" } });

    expect(pages.map((p) => p.path).sort()).toEqual(["/", "/open"]);
    expect(await Bun.file(join(dir, "drafts/secret.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, "staging.md")).exists()).toBe(false);
    expect(await read(dir, "open.md")).toBe("# Open\n\nConverts fine.\n");
    const llms = await read(dir, "llms.txt");
    expect(llms).not.toContain("Secret");
    expect(llms).not.toContain("Staging");
    expect(await read(dir, "llms-full.txt")).not.toContain("Secret");

    const included = await tempDir();
    await writeFiles(included, files);
    await prerenderHtml({ dir: included, llms: false, includeNoindex: true });
    expect(await read(included, "drafts/secret.md")).toBe("# Secret\n\nConverts fine.\n");
    expect(await read(included, "staging.md")).toBe("# Staging\n\nConverts fine.\n");
  });
});

describe("vercelRoutes", () => {
  // Vercel matches `has` values case-sensitively against the whole header value.
  const matches = (value: string, header: string) => new RegExp(`^(?:${value})$`).test(header);
  const conditionValue = (routes: ReturnType<typeof vercelRoutes>["routes"], key: string, field: "has" | "missing" = "has") =>
    routes.flatMap((route) => ("dest" in route && route[field] ? route[field] : [])).find((condition) => condition.key === key)?.value ?? "";

  test("the user agent rule matches the agents that get twins, in any case", () => {
    const value = conditionValue(vercelRoutes().routes, "user-agent");
    expect(matches(value, "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (compatible; OAI-SEARCHBOT/1.3)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)")).toBe(false);
    const all = conditionValue(vercelRoutes(undefined, { agents: { training: true } }).routes, "user-agent");
    expect(matches(all, "Mozilla/5.0 (compatible; GPTBOT/1.4)")).toBe(true);
    expect(matches(value, "Cursor/1.2.3 (darwin arm64)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe(false);
    expect(matches(value, "curl/8.7.1")).toBe(false);
  });

  test("robots.txt-only tokens are left out of the user agent rule", () => {
    const value = conditionValue(vercelRoutes().routes, "user-agent");
    expect(matches(value, "Google-Extended")).toBe(false);
  });

  test("the agents option reaches the routes, and agents: false drops the rule", () => {
    const custom = conditionValue(vercelRoutes(undefined, { agents: { include: ["curl/"], exclude: ["OAI-SearchBot"] } }).routes, "user-agent");
    expect(matches(custom, "curl/8.7.1")).toBe(true);
    expect(matches(custom, "compatible; OAI-SearchBot/1.3")).toBe(false);
    expect(conditionValue(vercelRoutes(undefined, { agents: false }).routes, "user-agent")).toBe("");
  });

  test("the Accept rule takes text/markdown and text/x-markdown in any case, but not q=0", () => {
    const { routes } = vercelRoutes();
    const has = conditionValue(routes, "accept");
    const missing = conditionValue(routes, "accept", "missing");
    const markdown = (accept: string) => matches(has, accept) && !matches(missing, accept);
    expect(markdown("text/markdown")).toBe(true);
    expect(markdown("Text/X-Markdown")).toBe(true);
    expect(markdown("text/html, text/markdown;q=0")).toBe(false);
    expect(markdown("text/html,*/*;q=0.8")).toBe(false);
  });

  test("paths limit the .md headers to listed pages too", () => {
    const sources = vercelRoutes(["/pricing"]).routes.filter((route) => !("dest" in route)).map((route) => new RegExp(route.src));
    const covered = (path: string) => sources.some((source) => source.test(path));
    expect(covered("/pricing.md")).toBe(true);
    expect(covered("/README.md")).toBe(false);
    expect(covered("/index.md")).toBe(false);
    expect(vercelRoutes(["/"]).routes.some((route) => route.src === "^/index\\.md$")).toBe(true);
  });

  test("paths limit the rewrite to pages with a twin", () => {
    const { routes } = vercelRoutes(["/", "/pricing"]);
    const rewrites = routes.filter((route) => "dest" in route);
    const page = rewrites.find((route) => route.src !== "^/$");
    expect(new RegExp(page?.src ?? "").test("/pricing")).toBe(true);
    expect(new RegExp(page?.src ?? "").test("/other")).toBe(false);
    expect(rewrites.some((route) => route.src === "^/$" && route.dest === "/index.md")).toBe(true);
  });

  test("/x/.md and listed /x/index.md redirect to /x.md before any other route", () => {
    const target = (routes: ReturnType<typeof vercelRoutes>["routes"], path: string) => {
      const route = routes.find((candidate) => new RegExp(candidate.src).test(path));
      if (!route || !("status" in route) || route.status !== 308) return null;
      return path.replace(new RegExp(route.src), (route.headers as Record<string, string>)["Location"] ?? "");
    };
    const all = vercelRoutes().routes;
    expect(target(all, "/docs/start/.md")).toBe("/docs/start.md");
    expect(target(all, "/.md")).toBe("/index.md");
    expect(target(all, "/docs/index.md")).toBeNull();
    const listed = vercelRoutes(["/pricing", "/docs", "/docs/index"]).routes;
    expect(target(listed, "/pricing/index.md")).toBe("/pricing.md");
    expect(target(listed, "/pricing/.md")).toBe("/pricing.md");
    expect(target(listed, "/docs/index.md")).toBeNull();
    expect(target(listed, "/other/.md")).toBeNull();
  });

  test(".md URLs get noindex, rewritten page URLs don't, and both carry the control variant (0.4.5, 0.4.7)", () => {
    const { routes } = vercelRoutes();
    const headers = (route: (typeof routes)[number] | undefined): Record<string, string> => route?.headers ?? {};
    const indexRoute = headers(routes.find((route) => route.src === "^/index\\.md$"));
    const mdRoute = headers(routes.find((route) => route.src === "^/(?!index\\.md$)(.+)\\.md$"));
    const rewrites = routes.filter((route) => "dest" in route).map(headers);
    for (const md of [indexRoute, mdRoute]) {
      expect(md["X-Robots-Tag"]).toBe("noindex");
      expect(md["X-Agentside-Variant"]).toBe("control");
    }
    expect(rewrites.length).toBeGreaterThan(0);
    for (const rewrite of rewrites) {
      expect(rewrite["X-Robots-Tag"]).toBeUndefined();
      expect(rewrite["X-Agentside-Variant"]).toBe("control");
    }
  });
});

describe("vercelRoutes links", () => {
  const { routes } = vercelRoutes(undefined, { siteUrl: "https://example.com/", llms: true });
  const linkFor = (src: string, dest?: string) =>
    (routes.find((route) => route.src === src && (dest === undefined || ("dest" in route && route.dest === dest)))?.headers as Record<string, string> | undefined)?.["Link"];

  test("markdown files and rewritten pages point back to their page as canonical", () => {
    expect(linkFor("^/index\\.md$")).toStartWith('<https://example.com/>; rel="canonical"');
    expect(linkFor("^/(?!index\\.md$)(.+)\\.md$")).toStartWith('<https://example.com/$1>; rel="canonical"');
    expect(linkFor("^/$", "/index.md")).toStartWith('<https://example.com/>; rel="canonical"');
    expect(linkFor("^/((?!.*\\.).*[^/])/?$", "/$1.md")).toStartWith('<https://example.com/$1>; rel="canonical"');
  });

  test("the generic .md route leaves /index.md to its own route", () => {
    const generic = new RegExp("^/(?!index\\.md$)(.+)\\.md$");
    expect(generic.test("/index.md")).toBe(false);
    expect(generic.exec("/docs/start.md")?.[1]).toBe("docs/start");
  });

  test("llms: true adds a describedby link everywhere, and it is off by default", () => {
    expect(linkFor("^/$")).toBe('</index.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"; type="text/plain"');
    const describedby = '</llms.txt>; rel="describedby"; type="text/plain"';
    expect(linkFor("^/((?!.*\\.).*[^/])/?$")).toBe(`</$1.md>; rel="alternate"; type="text/markdown", ${describedby}`);
    for (const route of routes.filter((candidate) => (candidate.headers as Record<string, string>)["Content-Type"])) {
      expect((route.headers as Record<string, string>)["Link"]).toEndWith(describedby);
    }
    const plain = vercelRoutes().routes.map((route) => (route.headers as Record<string, string>)["Link"] ?? "");
    expect(plain.some((link) => link.includes("llms.txt"))).toBe(false);
    expect(plain.some((link) => link.startsWith('</$1>; rel="canonical"'))).toBe(true);
  });
});

test("applyVercelBuildOutput inserts the routes before the filesystem handler and keeps the rest", async () => {
  const outputDir = await tempDir();
  const existing = { version: 3, routes: [{ src: "^/old$", dest: "/new" }, { handle: "filesystem" }, { src: "/(.*)", dest: "/404" }] };
  await writeFile(join(outputDir, "config.json"), JSON.stringify(existing));
  await applyVercelBuildOutput({ outputDir, paths: ["/pricing"] });
  const config = JSON.parse(await read(outputDir, "config.json"));
  const filesystem = config.routes.findIndex((route: { handle?: string }) => route.handle === "filesystem");
  expect(config.version).toBe(3);
  expect(config.routes[0]).toEqual({ src: "^/old$", dest: "/new" });
  expect(config.routes.at(-1)).toEqual({ src: "/(.*)", dest: "/404" });
  expect(config.routes.slice(1, filesystem).some((route: { dest?: string }) => route.dest === "/$1.md")).toBe(true);
});

describe("browserView builds", () => {
  test("prerenderHtml writes a viewer next to each twin and never converts its own viewers", async () => {
    const dir = await tempDir();
    await writeFiles(dir, {
      "index.html": "<html><body><main><h1>Acme</h1></main></body></html>",
      "pricing/index.html": "<html><body><main><h1>Pricing</h1></main></body></html>",
    });
    await prerenderHtml({ dir, siteUrl: "https://acme.dev", browserView: true });
    const viewer = await read(dir, "pricing.md.html");
    expect(viewer).toContain("<title>Pricing</title>");
    expect(viewer).toContain('<link rel="canonical" href="https://acme.dev/pricing">');
    expect(await read(dir, "index.md.html")).toContain("<title>Acme</title>");

    const again = await prerenderHtml({ dir, siteUrl: "https://acme.dev", browserView: true, includeNoindex: true });
    expect(again.map((page) => page.path).sort()).toEqual(["/", "/pricing"]);
    expect(await Bun.file(join(dir, "pricing.md.md")).exists()).toBe(false);
  });

  test("prerender writes viewers only with browserView", async () => {
    const outDir = await tempDir();
    await prerender({ routes: { "/about": "# About" } }, { outDir, browserView: true });
    expect(await read(outDir, "about.md.html")).toContain("<title>About</title>");
    const plain = await tempDir();
    await prerender({ routes: { "/about": "# About" } }, { outDir: plain });
    expect(await Bun.file(join(plain, "about.md.html")).exists()).toBe(false);
  });

  test("vercelRoutes sends browsers on listed .md URLs to the viewer before the markdown headers apply", () => {
    const { routes } = vercelRoutes(["/", "/pricing"], { siteUrl: "https://acme.dev", browserView: true });
    const viewers = routes.filter((route) => "dest" in route && String(route.dest).endsWith(".md.html"));
    expect(viewers.map((route) => [route.src, "dest" in route && route.dest])).toEqual([
      ["^/index\\.md$", "/index.md.html"],
      ["^/(pricing)\\.md$", "/$1.md.html"],
    ]);
    const first = viewers[0]!;
    expect(routes.indexOf(first)).toBeLessThan(routes.findIndex((route) => route.src === "^/(pricing)\\.md$" && "continue" in route));
    const accept = "has" in first ? (first.has?.[0]?.value ?? "") : "";
    const matches = (value: string, header: string) => new RegExp(`^(?:${value})$`).test(header);
    expect(matches(accept, "text/html,application/xhtml+xml,*/*;q=0.8")).toBe(true);
    expect(matches(accept, "*/*")).toBe(false);
    const missing = "missing" in first ? (first.missing ?? []) : [];
    expect(matches(missing[0]?.value ?? "", "text/html, text/Markdown")).toBe(true);
    expect(matches(missing[1]?.value ?? "", "text/html;q=0, */*")).toBe(true);
    expect(matches(missing[1]?.value ?? "", "text/html;q=0.5, */*")).toBe(false);
    expect(matches(missing[2]?.value ?? "", "Mozilla/5.0 (compatible; GPTBot/1.4)")).toBe(true);
    expect("headers" in first && first.headers).toMatchObject({ "Content-Type": "text/html; charset=utf-8", Link: '<https://acme.dev/>; rel="canonical"' });
    expect(vercelRoutes(["/pricing"]).routes.some((route) => "dest" in route && String(route.dest).endsWith(".md.html"))).toBe(false);
    expect(vercelRoutes(undefined, { browserView: true }).routes.some((route) => "dest" in route && String(route.dest).endsWith(".md.html"))).toBe(false);
  });
});
