import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    expect(Bun.file(join(dir, "admin.md")).size).toBe(0);
    expect(Bun.file(join(dir, "404.md")).size).toBe(0);

    const llms = await read(dir, "llms.txt");
    expect(llms).toStartWith("# Acme\n\n> We make anvils.");
    expect(llms).toContain("- [Pricing](https://example.com/pricing.md): Plans and prices");
    expect(llms).toContain("## Docs\n\n- [Start](https://example.com/docs/start.md)");
    expect(llms).not.toContain("admin");

    const full = await read(dir, "llms-full.txt");
    expect(full).toContain("Source: https://example.com/pricing");
    expect(full).toContain("# Pricing");
  });

  test("outDir keeps the HTML directory untouched", async () => {
    const dir = await tempDir();
    const outDir = await tempDir();
    await writeFiles(dir, { "index.html": site["index.html"] });
    await prerenderHtml({ dir, outDir, llms: false });
    expect(await read(outDir, "index.md")).toContain("# Acme");
    expect(Bun.file(join(dir, "index.md")).size).toBe(0);
  });
});

describe("vercelRoutes", () => {
  // Vercel matches `has` values case-sensitively against the whole header value.
  const matches = (value: string, header: string) => new RegExp(`^(?:${value})$`).test(header);
  const conditionValue = (routes: ReturnType<typeof vercelRoutes>["routes"], key: string, field: "has" | "missing" = "has") =>
    routes.flatMap((route) => ("dest" in route && route[field] ? route[field] : [])).find((condition) => condition.key === key)?.value ?? "";

  test("the user agent rule matches the same agents as detectAgent, in any case", () => {
    const value = conditionValue(vercelRoutes().routes, "user-agent");
    expect(matches(value, "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (compatible; GPTBOT/1.4)")).toBe(true);
    expect(matches(value, "Cursor/1.2.3 (darwin arm64)")).toBe(true);
    expect(matches(value, "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe(false);
    expect(matches(value, "curl/8.7.1")).toBe(false);
  });

  test("robots.txt-only tokens are left out of the user agent rule", () => {
    const value = conditionValue(vercelRoutes().routes, "user-agent");
    expect(matches(value, "Google-Extended")).toBe(false);
  });

  test("the agents option reaches the routes, and agents: false drops the rule", () => {
    const custom = conditionValue(vercelRoutes(undefined, { agents: { include: ["curl/"], exclude: ["GPTBot"] } }).routes, "user-agent");
    expect(matches(custom, "curl/8.7.1")).toBe(true);
    expect(matches(custom, "compatible; GPTBot/1.4")).toBe(false);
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

  test("paths limit the rewrite to pages with a twin", () => {
    const { routes } = vercelRoutes(["/", "/pricing"]);
    const rewrites = routes.filter((route) => "dest" in route);
    const page = rewrites.find((route) => route.src !== "^/$");
    expect(new RegExp(page?.src ?? "").test("/pricing")).toBe(true);
    expect(new RegExp(page?.src ?? "").test("/other")).toBe(false);
    expect(rewrites.some((route) => route.src === "^/$" && route.dest === "/index.md")).toBe(true);
  });

  test(".md URLs get noindex, rewritten page URLs don't, and both carry the control variant (0.4.5, 0.4.7)", () => {
    const { routes } = vercelRoutes();
    const headers = (route: (typeof routes)[number] | undefined): Record<string, string> => route?.headers ?? {};
    const mdRoute = headers(routes.find((route) => route.src === "^/(.+)\\.md$"));
    const rewrite = headers(routes.find((route) => "dest" in route));
    expect(mdRoute["X-Robots-Tag"]).toBe("noindex");
    expect(rewrite["X-Robots-Tag"]).toBeUndefined();
    expect(mdRoute["X-Agentside-Variant"]).toBe("control");
    expect(rewrite["X-Agentside-Variant"]).toBe("control");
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
