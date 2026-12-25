import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { netlifyEdgeFunction, writeNetlifyEdgeFunction } from "../src/build.js";
import { cdnAgentPatterns } from "../src/vercel.js";

type Handler = (request: Request, context: { next: () => Promise<Response> }) => Promise<Response | undefined>;
interface EdgeModule {
  readonly default: Handler;
  readonly config: { readonly pattern: readonly string[]; readonly onError: string };
}

const BROWSER = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CLAUDE_CODE = "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)";
const SEARCHBOT = "Mozilla/5.0 (compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)";
const HTML_ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";

const site: Record<string, { body: string; type: string; link?: string; robots?: string }> = {
  "/": { body: "<h1>Home</h1>", type: "text/html; charset=utf-8" },
  "/pricing": { body: "<h1>Pricing</h1>", type: "text/html; charset=utf-8" },
  "/about": { body: "<h1>About</h1>", type: "text/html; charset=utf-8" },
  "/style.css": { body: "body{}", type: "text/css" },
  "/index.md": { body: "# Home", type: "text/plain; charset=utf-8" },
  "/pricing.md": { body: "# Pricing", type: "text/plain; charset=utf-8" },
};

function origin(request: Request) {
  const { pathname } = new URL(request.url);
  const file = site[pathname] ?? site[pathname.replace(/\/$/, "")];
  if (!file) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/html" } });
  return new Response(request.method === "HEAD" ? null : file.body, {
    headers: {
      "Content-Type": file.type,
      "Cache-Control": "public, max-age=0, must-revalidate",
      Vary: "Accept-Encoding",
      ...(file.link ? { Link: file.link } : {}),
      ...(file.robots ? { "X-Robots-Tag": file.robots } : {}),
    },
  });
}

const dirs: string[] = [];
const realFetch = globalThis.fetch;
const modules = new Map<string, EdgeModule>();
let active: EdgeModule | undefined;

async function load(paths?: readonly string[], options: Parameters<typeof netlifyEdgeFunction>[1] = {}) {
  const dir = await mkdtemp(join(tmpdir(), "agentside-netlify-"));
  dirs.push(dir);
  const file = await writeNetlifyEdgeFunction({ dir, ...(paths ? { paths } : {}), ...options });
  return (await import(file)) as EdgeModule;
}

async function edge(module: EdgeModule, request: Request): Promise<Response> {
  const matched = module.config.pattern.some((pattern) => new RegExp(pattern).test(new URL(request.url).pathname));
  if (!matched) return origin(request);
  const previous = active;
  active = module;
  try {
    return (await module.default(request, { next: async () => origin(request) })) ?? origin(request);
  } finally {
    active = previous;
  }
}

beforeAll(async () => {
  modules.set("all", await load());
  modules.set("paths", await load(["/", "/pricing", "/about"], { siteUrl: "https://acme.dev/", llms: true }));
  modules.set("viewer", await load(["/", "/pricing"], { siteUrl: "https://acme.dev", browserView: true }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!active) throw new Error("fetch outside the edge function");
    return edge(active, new Request(input, init));
  }) as typeof fetch;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const get = (name: string, path: string, headers: Record<string, string> = {}, method = "GET") =>
  edge(modules.get(name)!, new Request(`https://acme.dev${path}`, { method, headers }));

describe("netlify edge function", () => {
  test("a browser gets the HTML page with a Link to its twin and Vary", async () => {
    const response = await get("all", "/pricing", { accept: HTML_ACCEPT, "user-agent": BROWSER });
    expect(await response.text()).toBe("<h1>Pricing</h1>");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("link")).toBe('</pricing.md>; rel="alternate"; type="text/markdown"');
    expect(response.headers.get("vary")).toBe("Accept-Encoding, Accept, User-Agent");
    expect(response.headers.get("x-agentside-variant")).toBeNull();
    const home = await get("all", "/", { accept: HTML_ACCEPT, "user-agent": BROWSER });
    expect(home.headers.get("link")).toBe('</index.md>; rel="alternate"; type="text/markdown"');
  });

  test("a known agent gets the twin on the page URL with markdown headers and no noindex", async () => {
    for (const userAgent of [CLAUDE_CODE, SEARCHBOT, "mozilla/5.0 (compatible; oai-searchbot/1.3)"]) {
      const response = await get("all", "/pricing/", { accept: "*/*", "user-agent": userAgent });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("# Pricing");
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(response.headers.get("vary")).toBe("Accept-Encoding, Accept, User-Agent");
      expect(response.headers.get("x-agentside-variant")).toBe("control");
      expect(response.headers.get("link")).toBe('</pricing>; rel="canonical"');
      expect(response.headers.get("x-robots-tag")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    }
  });

  test("training crawlers get HTML on the page URL unless agents.training is set", async () => {
    const request = () => new Request("https://acme.dev/pricing", { headers: { "user-agent": "CCBot/2.0" } });
    expect(await (await edge(await load(), request())).text()).toBe("<h1>Pricing</h1>");
    expect(await (await edge(await load(undefined, { agents: { training: true } }), request())).text()).toBe("# Pricing");
  });

  test("Accept: text/markdown in any case gets markdown, q=0 gets HTML", async () => {
    for (const accept of ["text/markdown", "Text/X-Markdown", "text/html;q=0.9, text/markdown"]) {
      const response = await get("all", "/", { accept, "user-agent": BROWSER });
      expect(await response.text()).toBe("# Home");
      expect(response.headers.get("link")).toBe('</>; rel="canonical"');
    }
    for (const accept of ["text/html, text/markdown;q=0", "text/markdown; q=0.0", HTML_ACCEPT]) {
      const response = await get("all", "/", { accept, "user-agent": BROWSER });
      expect(await response.text()).toBe("<h1>Home</h1>");
    }
  });

  test("a known agent still gets markdown with q=0, like handle and vercelRoutes", async () => {
    const response = await get("all", "/pricing", { accept: "text/markdown;q=0", "user-agent": SEARCHBOT });
    expect(await response.text()).toBe("# Pricing");
  });

  test(".md URLs get markdown headers, a canonical link and noindex", async () => {
    const twin = await get("all", "/pricing.md", { "user-agent": BROWSER });
    expect(await twin.text()).toBe("# Pricing");
    expect(twin.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(twin.headers.get("x-robots-tag")).toBe("noindex");
    expect(twin.headers.get("x-agentside-variant")).toBe("control");
    expect(twin.headers.get("link")).toBe('</pricing>; rel="canonical"');
    site["/pricing.md"]!.link = '<https://acme.dev/pricing.md>; rel="self"';
    try {
      const linked = await get("all", "/pricing.md");
      expect(linked.headers.get("link")).toBe('<https://acme.dev/pricing.md>; rel="self", </pricing>; rel="canonical"');
      const negotiated = await get("all", "/pricing", { "user-agent": SEARCHBOT });
      expect(negotiated.headers.get("link")).toBe('<https://acme.dev/pricing.md>; rel="self", </pricing>; rel="canonical"');
      expect(negotiated.headers.get("x-robots-tag")).toBeNull();
    } finally {
      delete site["/pricing.md"]!.link;
    }
    site["/pricing.md"]!.robots = "noai";
    try {
      const negotiated = await get("all", "/pricing", { "user-agent": SEARCHBOT });
      expect(negotiated.headers.get("x-robots-tag")).toBe("noai");
      const linked = await get("all", "/pricing.md");
      expect(linked.headers.get("x-robots-tag")).toBe("noindex");
    } finally {
      delete site["/pricing.md"]!.robots;
    }
    const index = await get("all", "/index.md");
    expect(index.headers.get("link")).toBe('</>; rel="canonical"');
    expect(index.headers.get("x-robots-tag")).toBe("noindex");
  });

  test("a page without a twin falls back to HTML for agents, with Vary and no Link", async () => {
    const response = await get("all", "/about", { accept: "text/markdown", "user-agent": CLAUDE_CODE });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>About</h1>");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("vary")).toBe("Accept-Encoding, Accept, User-Agent");
    expect(response.headers.get("link")).toBeNull();
    const missing = await get("all", "/missing.md");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-robots-tag")).toBeNull();
  });

  test("files with an extension and other methods pass through untouched", async () => {
    const css = await get("all", "/style.css", { accept: "text/markdown", "user-agent": SEARCHBOT });
    expect(await css.text()).toBe("body{}");
    expect(css.headers.get("vary")).toBe("Accept-Encoding");
    const post = await get("all", "/pricing", { accept: "text/markdown" }, "POST");
    expect(await post.text()).toBe("<h1>Pricing</h1>");
    expect(post.headers.get("link")).toBeNull();
  });

  test("HEAD gets the markdown headers without a body", async () => {
    const response = await get("all", "/pricing", { "user-agent": SEARCHBOT }, "HEAD");
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await response.text()).toBe("");
  });

  test("robots.txt-only tokens and agents: false don't get markdown", async () => {
    const extended = await get("all", "/pricing", { "user-agent": "Google-Extended" });
    expect(await extended.text()).toBe("<h1>Pricing</h1>");
    const off = await load(undefined, { agents: false });
    const response = await edge(off, new Request("https://acme.dev/pricing", { headers: { "user-agent": SEARCHBOT } }));
    expect(await response.text()).toBe("<h1>Pricing</h1>");
    const custom = await load(undefined, { agents: { include: ["curl/"], exclude: ["OAI-SearchBot"] } });
    const curl = await edge(custom, new Request("https://acme.dev/pricing", { headers: { "user-agent": "curl/8.7.1" } }));
    expect(await curl.text()).toBe("# Pricing");
    const gptbot = await edge(custom, new Request("https://acme.dev/pricing", { headers: { "user-agent": SEARCHBOT } }));
    expect(await gptbot.text()).toBe("<h1>Pricing</h1>");
  });

  test("paths limit coverage, siteUrl makes the canonical absolute and llms adds describedby", async () => {
    const describedby = '</llms.txt>; rel="describedby"; type="text/plain"';
    const page = await get("paths", "/pricing", { "user-agent": BROWSER });
    expect(page.headers.get("link")).toBe(`</pricing.md>; rel="alternate"; type="text/markdown", ${describedby}`);
    const twin = await get("paths", "/pricing", { "user-agent": SEARCHBOT });
    expect(await twin.text()).toBe("# Pricing");
    expect(twin.headers.get("link")).toBe(`<https://acme.dev/pricing>; rel="canonical", ${describedby}`);
    const md = await get("paths", "/index.md");
    expect(md.headers.get("link")).toBe(`<https://acme.dev/>; rel="canonical", ${describedby}`);
    site["/blog"] = { body: "<h1>Blog</h1>", type: "text/html; charset=utf-8" };
    site["/blog.md"] = { body: "# Blog", type: "text/plain; charset=utf-8" };
    try {
      const outside = await get("paths", "/blog", { accept: "text/markdown", "user-agent": SEARCHBOT });
      expect(await outside.text()).toBe("<h1>Blog</h1>");
      expect(outside.headers.get("link")).toBeNull();
      expect(outside.headers.get("vary")).toBe("Accept-Encoding");
      const covered = await get("all", "/blog", { accept: "text/markdown" });
      expect(await covered.text()).toBe("# Blog");
    } finally {
      delete site["/blog"];
      delete site["/blog.md"];
    }
  });
});

describe("netlify trailing slash twins", () => {
  test("/x/.md and /x/index.md redirect to /x.md with the query, only for listed pages", async () => {
    const slash = await get("paths", "/pricing/.md?ref=a");
    expect(slash.status).toBe(308);
    expect(slash.headers.get("location")).toBe("/pricing.md?ref=a");
    expect((await get("paths", "/pricing/index.md")).headers.get("location")).toBe("/pricing.md");
    expect((await get("all", "/docs/start/.md")).headers.get("location")).toBe("/docs/start.md");
    expect((await get("all", "/.md")).headers.get("location")).toBe("/index.md");
    expect((await get("paths", "/blog/.md")).status).not.toBe(308);
  });
});

describe("netlify redirects stay on the site", () => {
  test("leading slashes never redirect to another host without paths", async () => {
    for (const path of ["//evil.com/.md", "///evil.com//.md", "/\\evil.com/.md"]) {
      const response = await modules.get("all")!.default(new Request(`https://acme.dev${path}`), {
        next: async () => new Response("next"),
      });
      expect(response?.headers.get("location")).toBe("/evil.com.md");
    }
  });

  test("a negotiated request on a double slash path is left alone", async () => {
    for (const path of ["//evil", "//evil/", "/\\evil"]) {
      const response = await modules.get("all")!.default(new Request(`https://acme.dev${path}`, { headers: { accept: "text/markdown" } }), {
        next: async () => new Response("next"),
      });
      expect(response).toBeUndefined();
    }
  });
});

describe("netlify edge function without its config", () => {
  const direct = (name: string, path: string, headers: Record<string, string> = {}) =>
    modules.get(name)!.default(new Request(`https://acme.dev${path}`, { headers }), {
      next: async () => new Response("next"),
    });

  test("leaves paths outside paths and files with an extension to Netlify, even when routed to it", async () => {
    expect(await direct("paths", "/blog", { accept: "text/markdown", "user-agent": SEARCHBOT })).toBeUndefined();
    expect(await direct("paths", "/blog/", { "user-agent": BROWSER })).toBeUndefined();
    expect(await direct("all", "/style.css", { accept: "text/markdown", "user-agent": SEARCHBOT })).toBeUndefined();
    expect(await direct("all", "/docs/v1.2", { "user-agent": BROWSER })).toBeUndefined();
    expect(await direct("paths", "/blog.md")).toBeUndefined();
    expect((await direct("paths", "/pricing.md"))?.headers.get("x-robots-tag")).toBe("noindex");
  });
});

describe("netlifyEdgeFunction source", () => {
  test("embeds the package's agent pattern and has no comments or imports", () => {
    const source = netlifyEdgeFunction();
    expect(source).toContain(JSON.stringify(cdnAgentPatterns(undefined).twin));
    expect(source).not.toContain("Google-Extended");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\/\/|\/\*/);
    expect(source).toMatch(/^export default /m);
  });

  test("the config pattern covers pages and .md files but not assets, and bypasses on error", () => {
    const match = (source: string, path: string) => {
      const config = JSON.parse(/^export const config = (.*);$/m.exec(source)?.[1] ?? "{}") as { pattern: string[]; method: string[]; onError: string };
      expect(config.onError).toBe("bypass");
      expect(config.method).toEqual(["GET", "HEAD"]);
      return config.pattern.some((pattern) => new RegExp(pattern).test(path));
    };
    const all = netlifyEdgeFunction();
    for (const path of ["/", "/pricing", "/docs/start/", "/pricing.md", "/index.md"]) expect(match(all, path)).toBe(true);
    for (const path of ["/style.css", "/img/logo.png", "/llms.txt"]) expect(match(all, path)).toBe(false);
    const listed = netlifyEdgeFunction(["/pricing", "/docs/a.b"]);
    expect(match(listed, "/pricing/")).toBe(true);
    expect(match(listed, "/docs/a.b")).toBe(true);
    expect(match(listed, "/docs/aXb")).toBe(false);
    expect(match(listed, "/")).toBe(false);
    expect(match(listed, "/other")).toBe(false);
    expect(match(listed, "/pricing.md")).toBe(true);
    expect(match(listed, "/docs/a.b.md")).toBe(true);
    expect(match(listed, "/other.md")).toBe(false);
    expect(match(listed, "/index.md")).toBe(false);
    expect(match(netlifyEdgeFunction(["/"]), "/index.md")).toBe(true);
  });

  test("writeNetlifyEdgeFunction writes to the Netlify Frameworks API folder by default", async () => {
    const cwd = process.cwd();
    const dir = await mkdtemp(join(tmpdir(), "agentside-netlify-"));
    dirs.push(dir);
    process.chdir(dir);
    try {
      const file = await writeNetlifyEdgeFunction({ paths: ["/"] });
      expect(file).toBe(join(".netlify", "v1", "edge-functions", "agentside.js"));
      expect(await readFile(join(dir, file), "utf8")).toBe(netlifyEdgeFunction(["/"]));
      await writeFile(join(dir, file), "stale");
      await writeNetlifyEdgeFunction({ paths: ["/"] });
      expect(await readFile(join(dir, file), "utf8")).toBe(netlifyEdgeFunction(["/"]));
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("netlify browserView", () => {
  test("a browser opening a .md URL gets the viewer, agents and curl get raw markdown", async () => {
    const response = await get("viewer", "/pricing.md", { accept: HTML_ACCEPT, "user-agent": BROWSER });
    const body = await response.text();
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toStartWith("default-src 'none'");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("link")).toBe('<https://acme.dev/pricing>; rel="canonical"');
    expect(body).toContain("<title>Pricing</title>");
    expect(body).toContain('<link rel="canonical" href="https://acme.dev/pricing">');

    for (const headers of [{ accept: HTML_ACCEPT, "user-agent": SEARCHBOT }, { accept: "*/*", "user-agent": "curl/8.7.1" }]) {
      const raw = await get("viewer", "/pricing.md", headers);
      expect(raw.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(await raw.text()).toBe("# Pricing");
    }
    const off = await get("paths", "/pricing.md", { accept: HTML_ACCEPT, "user-agent": BROWSER });
    expect(off.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  });

  test("HEAD gets the viewer headers without a body", async () => {
    const response = await get("viewer", "/index.md", { accept: HTML_ACCEPT, "user-agent": BROWSER }, "HEAD");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe("");
  });
});
