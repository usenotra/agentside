import { describe, expect, test } from "bun:test";

import { agentside, type AgentsideConfig } from "../src/index.js";

const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const SEARCHBOT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)";
const CLAUDE_CODE = "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)";

const routes: AgentsideConfig["routes"] = {
  "/": "# Home",
  "/pricing": "# Pricing",
  "/blog/[slug]": ({ params }) => (params.slug === "missing" ? null : `# ${params.slug}`),
  "/broken": () => {
    throw new Error("CMS down");
  },
};

function get(path: string, headers: Record<string, string> = {}, method = "GET") {
  return new Request(`https://example.com${path}`, { method, headers });
}

/** The app's own HTML response, recording what `next()` saw. */
function app() {
  const seen: Request[] = [];
  return {
    seen,
    next: (request: Request) => async () => {
      seen.push(request);
      return new Response("<h1>html</h1>", { headers: { "Content-Type": "text/html" } });
    },
  };
}

async function handle(config: Partial<AgentsideConfig>, request: Request) {
  const md = agentside({ routes, ...config });
  const html = app();
  const response = await md.handle(request, html.next(request));
  return { response, body: await response.text(), seen: html.seen };
}

const isMarkdown = (response: Response) => response.headers.get("content-type")?.startsWith("text/markdown") ?? false;

describe("which requests get markdown", () => {
  test("a .md URL gets the twin", async () => {
    const { response, body } = await handle({}, get("/pricing.md", { "user-agent": BROWSER_UA, accept: BROWSER_ACCEPT }));
    expect(response.status).toBe(200);
    expect(isMarkdown(response)).toBe(true);
    expect(body).toBe("# Pricing");
  });

  test("/index.md is the home page", async () => {
    const { body } = await handle({}, get("/index.md"));
    expect(body).toBe("# Home");
  });

  test("Accept: text/markdown gets the twin on the page URL", async () => {
    const { response, body } = await handle({}, get("/pricing", { accept: "text/markdown" }));
    expect(isMarkdown(response)).toBe(true);
    expect(body).toBe("# Pricing");
  });

  test("Accept: text/x-markdown counts as markdown", async () => {
    const { response } = await handle({}, get("/pricing", { accept: "text/x-markdown" }));
    expect(isMarkdown(response)).toBe(true);
  });

  test("a known agent gets the twin on the page URL even when it asks for HTML", async () => {
    const { response } = await handle({}, get("/pricing", { "user-agent": SEARCHBOT, accept: BROWSER_ACCEPT }));
    expect(isMarkdown(response)).toBe(true);
  });

  test("training crawlers get HTML on the page URL, and markdown when they ask or are opted in", async () => {
    for (const userAgent of ["compatible; GPTBot/1.4", "compatible; ClaudeBot/1.0", "CCBot/2.0 (https://commoncrawl.org/faq/)"]) {
      const page = await handle({}, get("/pricing", { "user-agent": userAgent, accept: "*/*" }));
      expect(page.body).toBe("<h1>html</h1>");
      expect(page.response.headers.get("vary")).toBe("Accept, User-Agent");
      expect((await handle({}, get("/pricing", { "user-agent": userAgent, accept: "application/json" }))).body).toBe("<h1>html</h1>");
      expect((await handle({}, get("/pricing", { "user-agent": userAgent, accept: "text/markdown" }))).body).toBe("# Pricing");
      expect((await handle({}, get("/pricing.md", { "user-agent": userAgent }))).body).toBe("# Pricing");
      expect((await handle({ agents: { training: true } }, get("/pricing", { "user-agent": userAgent }))).body).toBe("# Pricing");
    }
    const one = { agents: { include: ["CCBot"] } };
    expect((await handle(one, get("/pricing", { "user-agent": "CCBot/2.0" }))).body).toBe("# Pricing");
    expect((await handle(one, get("/pricing", { "user-agent": "GPTBot/1.4" }))).body).toBe("<h1>html</h1>");
  });

  test("Claude Code gets the twin", async () => {
    const { response } = await handle({}, get("/pricing", { "user-agent": CLAUDE_CODE, accept: "*/*" }));
    expect(isMarkdown(response)).toBe(true);
  });

  test("a parameterised route renders with its params", async () => {
    const { body } = await handle({}, get("/blog/hello.md"));
    expect(body).toBe("# hello");
  });

  test("a browser gets HTML with a Link header to the twin", async () => {
    const { response, body } = await handle({}, get("/pricing", { "user-agent": BROWSER_UA, accept: BROWSER_ACCEPT }));
    expect(body).toBe("<h1>html</h1>");
    expect(response.headers.get("link")).toBe('</pricing.md>; rel="alternate"; type="text/markdown"');
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
  });

  test("linkHeader: false leaves the Link header off but keeps Vary", async () => {
    const { response } = await handle({ linkHeader: false }, get("/pricing", { accept: BROWSER_ACCEPT }));
    expect(response.headers.get("link")).toBeNull();
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
  });

  test.each([
    "application/vnd.vessel+json",
    "application/x-farm-deferred+json, application/json",
    "text/x-component",
  ])("a framework's own media type reaches the app: %s", async (accept) => {
    const { response, body, seen } = await handle({}, get("/pricing", { accept }));
    expect(response.status).toBe(200);
    expect(body).toBe("<h1>html</h1>");
    expect(seen).toHaveLength(1);
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
    expect(response.headers.get("link")).toBeNull();
  });

  test("Accept that rules out HTML and markdown gets a 406 on a route", async () => {
    const { response } = await handle({}, get("/pricing", { accept: "application/json" }));
    expect(response.status).toBe(406);
  });

  test("text/markdown;q=0 gets HTML", async () => {
    const { body } = await handle({}, get("/pricing", { accept: "text/html, text/markdown;q=0" }));
    expect(body).toBe("<h1>html</h1>");
  });
});

describe("what never gets touched", () => {
  test("paths without a route go straight to next(), untouched (0.4.2, 0.4.3)", async () => {
    for (const path of ["/api/users", "/missing.md", "/logo.png"]) {
      const request = get(path, { "user-agent": SEARCHBOT, accept: "application/json" });
      const { response, seen } = await handle({}, request);
      expect(response.status).toBe(200);
      expect(response.headers.get("link")).toBeNull();
      expect(response.headers.get("vary")).toBeNull();
      expect(seen[0]?.headers.get("accept")).toBe("application/json");
    }
  });

  test("skip prefixes go to next(), for agents and nested .md URLs too", async () => {
    expect((await handle({ skip: ["/blog"] }, get("/blog/hello.md"))).body).toBe("<h1>html</h1>");
    expect((await handle({ skip: ["/pricing"] }, get("/pricing", { "user-agent": SEARCHBOT }))).body).toBe("<h1>html</h1>");
  });

  test("skip covers the skipped page's own .md URL, and /index.md for a skipped home page (#13)", async () => {
    expect((await handle({ skip: ["/pricing"] }, get("/pricing.md"))).body).toBe("<h1>html</h1>");
    expect((await handle({ skip: ["/"] }, get("/index.md"))).body).toBe("<h1>html</h1>");
    expect((await handle({ skip: ["/pricing"] }, get("/blog/hello.md"))).body).toBe("# hello");
  });

  test("non-GET methods go to next()", async () => {
    const { body } = await handle({}, get("/pricing", { accept: "text/markdown" }, "POST"));
    expect(body).toBe("<h1>html</h1>");
  });

  test("HEAD gets the headers without a body", async () => {
    const { response, body } = await handle({}, get("/pricing.md", {}, "HEAD"));
    expect(response.status).toBe(200);
    expect(isMarkdown(response)).toBe(true);
    expect(body).toBe("");
  });
});

describe("failures never break a page", () => {
  test("an agent asking for a page whose twin throws gets the HTML page", async () => {
    const { response, body } = await handle({}, get("/broken", { "user-agent": SEARCHBOT }));
    expect(response.status).toBe(200);
    expect(body).toBe("<h1>html</h1>");
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
  });

  test("an agent asking for a page without a twin gets the HTML page", async () => {
    const { body } = await handle({}, get("/blog/missing", { accept: "text/markdown" }));
    expect(body).toBe("<h1>html</h1>");
  });

  test("the fallback asks next() for HTML when Accept ruled it out", async () => {
    const { seen } = await handle({}, get("/blog/missing", { accept: "text/markdown" }));
    expect(seen[0]?.headers.get("accept")).toBe("text/html");
  });

  test("a .md URL whose twin throws gets a 503 with Retry-After, and onError hears about it", async () => {
    const errors: string[] = [];
    const { response } = await handle({ onError: (_, path) => errors.push(path) }, get("/broken.md"));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(errors).toEqual(["/broken"]);
  });

  test("a .md URL without a twin gets a markdown 404", async () => {
    const { response } = await handle({}, get("/blog/missing.md"));
    expect(response.status).toBe(404);
    expect(isMarkdown(response)).toBe(true);
  });

  test("notFound replaces the 404 body, as a string or per path", async () => {
    const fixed = await handle({ notFound: "# Gone\n" }, get("/blog/missing.md"));
    expect(fixed.response.status).toBe(404);
    expect(fixed.body).toBe("# Gone\n");
    const perPath = await handle({ notFound: ({ path }) => `# No twin for ${path}\n` }, get("/blog/missing.md"));
    expect(perPath.body).toBe("# No twin for /blog/missing\n");
    const head = await handle({ notFound: "# Gone\n" }, get("/blog/missing.md", {}, "HEAD"));
    expect(head.response.status).toBe(404);
    expect(head.body).toBe("");
  });

  test("notFound only runs for explicit .md requests, not negotiated ones that fall back to HTML", async () => {
    const calls: string[] = [];
    const { response } = await handle(
      { notFound: ({ path }) => (calls.push(path), "# Gone\n") },
      get("/blog/missing", { accept: "text/markdown" })
    );
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(calls).toEqual([]);
  });

  test("the default 404 points agents at llms.txt when it is served", async () => {
    const { body } = await handle({ llms: { title: "Acme" } }, get("/blog/missing.md"));
    expect(body).toContain("(https://example.com/llms.txt)");
    const without = await handle({}, get("/blog/missing.md"));
    expect(without.body).not.toContain("llms.txt");
  });

  test("a throwing notFound falls back to the default body and reports to onError", async () => {
    const errors: string[] = [];
    const { response, body } = await handle(
      {
        notFound: () => {
          throw new Error("template broke");
        },
        onError: (_, path) => errors.push(path),
      },
      get("/blog/missing.md")
    );
    expect(response.status).toBe(404);
    expect(body).toContain("No markdown version of /blog/missing exists.");
    expect(errors).toEqual(["/blog/missing"]);
  });
});

describe("markdown response headers", () => {
  test("a .md URL carries noindex, Vary, tokens and the variant", async () => {
    const { response } = await handle({}, get("/pricing.md"));
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
    expect(response.headers.get("x-agentside-variant")).toBe("control");
    expect(Number(response.headers.get("x-markdown-tokens"))).toBeGreaterThan(0);
  });

  test("a twin served on the page URL has no noindex, so AI search keeps the page (0.4.5)", async () => {
    const { response } = await handle({}, get("/pricing", { "user-agent": SEARCHBOT }));
    expect(isMarkdown(response)).toBe(true);
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });

  test("noindex: true puts noindex on the page URL too", async () => {
    const { response } = await handle({ noindex: true }, get("/pricing", { "user-agent": SEARCHBOT }));
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });

  test("noindex: false leaves it off .md URLs", async () => {
    const { response } = await handle({ noindex: false }, get("/pricing.md"));
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });

  test("Vary merges with the app's own Vary instead of replacing it", async () => {
    const md = agentside({ routes });
    const response = await md.handle(get("/pricing", { accept: BROWSER_ACCEPT }), async () =>
      new Response("<h1>html</h1>", { headers: { Vary: "Cookie" } })
    );
    expect(response.headers.get("vary")).toBe("Cookie, Accept, User-Agent");
  });

  test("a 304 keeps existing links and adds only missing Vary tokens", async () => {
    const md = agentside({ routes });
    const response = await md.handle(get("/pricing", { accept: BROWSER_ACCEPT }), async () =>
      new Response(null, { status: 304, headers: { Link: "</style.css>; rel=preload", Vary: "Cookie, ACCEPT" } })
    );
    expect(response.headers.get("link")).toBe('</style.css>; rel=preload, </pricing.md>; rel="alternate"; type="text/markdown"');
    expect(response.headers.get("vary")).toBe("Cookie, ACCEPT, User-Agent");
  });

  test("app responses with immutable headers are copied, not broken", async () => {
    // Workers and browsers make fetch() and Response.redirect() headers immutable; Bun doesn't, so fake it.
    class ImmutableHeaders extends Headers {
      override set(): never {
        throw new TypeError("immutable");
      }
    }
    const immutable = new Response("<h1>html</h1>", { status: 302 });
    Object.defineProperty(immutable, "headers", { value: new ImmutableHeaders({ Location: "https://example.com/x" }) });

    const md = agentside({ routes });
    const response = await md.handle(get("/pricing", { accept: BROWSER_ACCEPT }), async () => immutable);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://example.com/x");
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
    expect(response.headers.get("link")).toBeNull();
  });
});

describe("the agents option", () => {
  test("include adds an agent, such as curl", async () => {
    const { response } = await handle({ agents: { include: ["curl/"] } }, get("/pricing", { "user-agent": "curl/8.7.1", accept: "*/*" }));
    expect(isMarkdown(response)).toBe(true);
  });

  test("curl is not an agent by default", async () => {
    const { body } = await handle({}, get("/pricing", { "user-agent": "curl/8.7.1", accept: "*/*" }));
    expect(body).toBe("<h1>html</h1>");
  });

  test("exclude removes an agent", async () => {
    const { body } = await handle({ agents: { exclude: ["OAI-SearchBot"] } }, get("/pricing", { "user-agent": SEARCHBOT }));
    expect(body).toBe("<h1>html</h1>");
  });

  test("agents: false turns user agent detection off but keeps Accept and .md", async () => {
    const off = { agents: false } as const;
    expect((await handle(off, get("/pricing", { "user-agent": SEARCHBOT }))).body).toBe("<h1>html</h1>");
    expect((await handle(off, get("/pricing", { accept: "text/markdown" }))).body).toBe("# Pricing");
    expect((await handle(off, get("/pricing.md"))).body).toBe("# Pricing");
  });
});

describe("canonical links", () => {
  test("a twin points to its HTML page as canonical, on .md and page URLs", async () => {
    expect((await handle({}, get("/pricing.md"))).response.headers.get("link")).toBe('<https://example.com/pricing>; rel="canonical"');
    expect((await handle({}, get("/index.md"))).response.headers.get("link")).toBe('<https://example.com/>; rel="canonical"');
    expect((await handle({}, get("/pricing", { "user-agent": SEARCHBOT }))).response.headers.get("link")).toBe(
      '<https://example.com/pricing>; rel="canonical"'
    );
  });

  test("siteUrl overrides the request origin", async () => {
    const { response } = await handle({ siteUrl: "https://acme.dev/" }, get("/pricing.md"));
    expect(response.headers.get("link")).toBe('<https://acme.dev/pricing>; rel="canonical"');
  });

  test("errors have no canonical link", async () => {
    expect((await handle({}, get("/blog/missing.md"))).response.headers.get("link")).toBeNull();
    expect((await handle({}, get("/broken.md"))).response.headers.get("link")).toBeNull();
  });
});

describe("trailing slash twins", () => {
  test("/x/.md and /x/index.md redirect to /x.md with the query, when /x is a route", async () => {
    const slash = await handle({}, get("/pricing/.md?ref=a"));
    expect(slash.response.status).toBe(308);
    expect(slash.response.headers.get("location")).toBe("/pricing.md?ref=a");
    expect((await handle({}, get("/pricing/index.md"))).response.headers.get("location")).toBe("/pricing.md");
    expect((await handle({}, get("/.md"))).response.headers.get("location")).toBe("/index.md");
    expect((await handle({}, get("/blog/index.md"))).body).toBe("# index");
    expect((await handle({}, get("/nope/.md"))).body).toBe("<h1>html</h1>");
  });

  test("a negotiated request on /x/ gets the /x twin with /x as canonical", async () => {
    const { response, body } = await handle({}, get("/pricing/", { accept: "text/markdown" }));
    expect(body).toBe("# Pricing");
    expect(response.headers.get("link")).toBe('<https://example.com/pricing>; rel="canonical"');
  });
});

describe("trailing slash redirects", () => {
  const catchAll = { "/": "# Home", "/[...path]": "# Page" } satisfies AgentsideConfig["routes"];
  const nextRequest = (url: string) => Object.assign(new Request(url), { nextUrl: new URL(url), sourcePage: "/proxy" });
  const location = async (request: Request, config: Partial<AgentsideConfig> = {}) =>
    (await handle(config, request)).response.headers.get("location") ?? "";

  test("a Next.js proxy request gets an absolute Location on its own origin, which Next.js needs", async () => {
    for (const [path, target] of [
      ["/.md", "/index.md"],
      ["/pricing/.md?ref=a&q=%20b", "/pricing.md?ref=a&q=%20b"],
      ["/pricing/index.md", "/pricing.md"],
    ]) {
      expect(await location(nextRequest(`http://localhost:3000${path}`), { siteUrl: "https://acme.dev" })).toBe(`http://localhost:3000${target}`);
    }
  });

  test("middleware.ts on a localhost-bound server never redirects a visitor to localhost", async () => {
    const middleware = (host: string, path = "/pricing/.md") =>
      Object.assign(new Request(`http://localhost:3000${path}`, { headers: { host } }), { sourcePage: "/middleware" });
    const config = { siteUrl: "https://acme.dev" };
    // A reverse proxy can rewrite Host to localhost, so that case can't be told apart from a local visit.
    for (const [host, options] of [["app.internal:3000", {}], ["localhost:3000", {}], ["localhost:3000", config]] as const) {
      for (const path of ["/pricing/.md", "/pricing/index.md"]) {
        const { response, body } = await handle(options, middleware(host, path));
        expect(response.status).toBe(200);
        expect(response.headers.get("location")).toBeNull();
        expect(body).toBe("# Pricing");
      }
    }
    for (const host of ["acme.dev", "127.0.0.1:3000", "app.internal:3000"]) {
      expect(await location(middleware(host), config)).toBe("https://acme.dev/pricing.md");
    }
  });

  test("any other request keeps a path, so an internal host never reaches the visitor", async () => {
    const url = "http://app.internal:3000/pricing/.md?ref=a";
    const routeHandlerRequest = Object.assign(new Request(url), { nextUrl: new URL(url) });
    for (const request of [new Request(url), routeHandlerRequest]) {
      expect(await location(request, { siteUrl: "https://acme.dev" })).toBe("/pricing.md?ref=a");
    }
  });

  test("the alternate Link of a double slash path stays on the site", async () => {
    const { response } = await handle({ routes: catchAll }, get("//evil.com", { accept: BROWSER_ACCEPT }));
    expect(response.headers.get("link")).toBe('</evil.com.md>; rel="alternate"; type="text/markdown"');
  });

  test("leading slashes never redirect to another site, with a catch-all route", async () => {
    for (const path of ["//evil.com/.md", "///evil.com//.md", "/\\evil.com/.md", "//evil.com/index.md"]) {
      for (const request of [new Request(`https://example.com${path}`), nextRequest(`https://example.com${path}`)]) {
        const target = await location(request, { routes: catchAll });
        expect(target).not.toBe("");
        expect(new URL(target, "https://example.com").href).toBe("https://example.com/evil.com.md");
      }
    }
  });
});

describe("cacheControl as a function", () => {
  test("gets the path, status and variant of every markdown response, and undefined keeps the default", async () => {
    const seen: string[] = [];
    const config: Partial<AgentsideConfig> = {
      variants: { "/pricing": [{ id: "short", agents: ["OAI-SearchBot"], source: "# Short" }] },
      llms: { title: "Acme", paths: ["/pricing"] },
      cacheControl: ({ path, status, variant }) => {
        seen.push(`${path} ${status} ${variant}`);
        return status === 200 ? `max-age=${path.length}` : undefined;
      },
    };
    expect((await handle(config, get("/pricing", { "user-agent": SEARCHBOT }))).response.headers.get("cache-control")).toBe("max-age=8");
    expect((await handle(config, get("/blog/missing.md"))).response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect((await handle(config, get("/llms.txt"))).response.headers.get("cache-control")).toBe("max-age=9");
    expect(seen).toEqual(["/pricing 200 short", "/blog/missing 404 null", "/llms.txt 200 null"]);
  });
});

describe("llms.txt", () => {
  const DESCRIBEDBY = '</llms.txt>; rel="describedby"; type="text/plain"';
  const llmsRoutes: AgentsideConfig["routes"] = {
    "/": "# Acme\n\nWe make anvils.",
    "/pricing": "# Pricing\n\nPlans.",
    "/docs/start": "Intro without a heading",
    "/docs/gone": () => null,
    "/docs/broken": () => {
      throw new Error("CMS down");
    },
    "/admin": "# Admin",
    "/blog/[slug]": ({ params }) => `# Post ${params.slug}`,
  };
  const config = (llms: AgentsideConfig["llms"], extra: Partial<AgentsideConfig> = {}): Partial<AgentsideConfig> => ({
    routes: llmsRoutes,
    ...(llms === undefined ? {} : { llms }),
    skip: ["/admin"],
    ...extra,
  });

  test("lists every page without params, titled by its first heading, with absolute .md URLs", async () => {
    const errors: string[] = [];
    const { response, body } = await handle(config({ title: "Acme", description: "Anvils" }, { onError: (_, path) => errors.push(path) }), get("/llms.txt"));
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(body).toBe(
      [
        "# Acme",
        "",
        "> Anvils",
        "",
        "Every page in one file: [llms-full.txt](https://example.com/llms-full.txt)",
        "",
        "## Pages",
        "",
        "- [Acme](https://example.com/index.md)",
        "- [Pricing](https://example.com/pricing.md)",
        "",
        "## Docs",
        "",
        "- [/docs/start](https://example.com/docs/start.md)",
        "",
      ].join("\n")
    );
    expect(errors).toEqual(["/docs/broken"]);
  });

  test("paths can list pages of parameterised routes, and order sorts them", async () => {
    const llms = { title: "Acme", paths: () => ["/blog/b", "/blog/a"], order: ["/blog/a"] };
    const { body } = await handle(config(llms, { siteUrl: "https://acme.dev" }), get("/llms.txt"));
    expect(body.indexOf("[Post a](https://acme.dev/blog/a.md)")).toBeGreaterThan(-1);
    expect(body.indexOf("Post a")).toBeLessThan(body.indexOf("Post b"));
  });

  test("links can be a function of the request, sync or async, and is not called for llms-full.txt", async () => {
    const seen: string[] = [];
    const links = (request: Request) => {
      seen.push(new URL(request.url).pathname);
      return { API: [{ title: "OpenAPI", url: "https://example.com/openapi.json" }] };
    };
    for (const source of [links, async (request: Request) => links(request)]) {
      const { body } = await handle(config({ title: "Acme", paths: ["/"], links: source }), get("/llms.txt"));
      expect(body).toEndWith("## API\n\n- [OpenAPI](https://example.com/openapi.json)\n");
    }
    await handle(config({ title: "Acme", paths: ["/"], links }), get("/llms-full.txt"));
    expect(seen).toEqual(["/llms.txt", "/llms.txt"]);
    const errors: string[] = [];
    const broken = () => {
      throw new Error("CMS down");
    };
    const { body } = await handle(config({ title: "Acme", paths: ["/"], links: broken }, { onError: (_, path) => errors.push(path) }), get("/llms.txt"));
    expect(body).toContain("[Acme](https://example.com/index.md)");
    expect(errors).toEqual(["/llms.txt"]);
  });

  test("full: false leaves the llms-full.txt link out", async () => {
    const { body } = await handle(config({ title: "Acme", full: false }), get("/llms.txt"));
    expect(body).not.toContain("llms-full.txt");
  });

  test("llms-full.txt has every page's markdown with its source URL", async () => {
    const { body } = await handle(config({ title: "Acme", paths: ["/", "/pricing"] }), get("/llms-full.txt"));
    expect(body).toBe("Source: https://example.com/\n\n# Acme\n\nWe make anvils.\n\n---\n\nSource: https://example.com/pricing\n\n# Pricing\n\nPlans.\n");
  });

  test("llms-full.txt follows order too", async () => {
    const { body } = await handle(config({ title: "Acme", paths: ["/", "/pricing"], order: ["/pricing"] }), get("/llms-full.txt"));
    expect(body.indexOf("# Pricing")).toBeLessThan(body.indexOf("# Acme"));
  });

  test("titles skip headings in code blocks and keep a trailing # that is part of the text", async () => {
    const routes = {
      "/csharp": "# C#\n\nA language.",
      "/closed": "# Closed #",
      "/markdown": "```md\n# Example heading\n```\n\n# Markdown guide",
      "/windows": "```\r\n# Not this\r\n```\r\n\r\n# Windows line endings\r\n\r\nText.",
    };
    const { body } = await handle({ routes, llms: { title: "Docs" } }, get("/llms.txt"));
    expect(body).toContain("- [C#](https://example.com/csharp.md)");
    expect(body).toContain("- [Closed](https://example.com/closed.md)");
    expect(body).toContain("- [Markdown guide](https://example.com/markdown.md)");
    expect(body).toContain("- [Windows line endings](https://example.com/windows.md)");
  });

  test("a route written with a trailing slash is listed", async () => {
    const { body } = await handle({ routes: { "/pricing/": "# Pricing" }, llms: { title: "Acme" } }, get("/llms.txt"));
    expect(body).toContain("- [Pricing](https://example.com/pricing.md)");
  });

  test("pages render at most 16 at a time", async () => {
    let active = 0;
    let peak = 0;
    const slow = async () => {
      peak = Math.max(peak, ++active);
      await Bun.sleep(5);
      active--;
      return "# Page";
    };
    const routes = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`/p${i}`, slow]));
    const { body } = await handle({ routes, llms: { title: "Many" } }, get("/llms.txt"));
    expect(body.match(/- \[Page\]/g)?.length).toBe(40);
    expect(peak).toBe(16);
  });

  test("HEAD gets headers only", async () => {
    const { response, body } = await handle(config({ title: "Acme" }), get("/llms.txt", {}, "HEAD"));
    expect(response.status).toBe(200);
    expect(body).toBe("");
  });

  test("with llms set, pages and twins link to llms.txt", async () => {
    const html = await handle(config({ title: "Acme" }), get("/pricing", { accept: BROWSER_ACCEPT }));
    expect(html.response.headers.get("link")).toBe(`</pricing.md>; rel="alternate"; type="text/markdown", ${DESCRIBEDBY}`);
    const md = await handle(config({ title: "Acme" }), get("/pricing.md"));
    expect(md.response.headers.get("link")).toBe(`<https://example.com/pricing>; rel="canonical", ${DESCRIBEDBY}`);
  });

  test("without llms, /llms.txt goes to the app and nothing links to it", async () => {
    const { body } = await handle(config(undefined), get("/llms.txt"));
    expect(body).toBe("<h1>html</h1>");
    const md = await handle(config(false), get("/pricing.md"));
    expect(md.response.headers.get("link")).not.toContain("llms.txt");
  });
});

describe("serve", () => {
  test("serves the twin for any request, as an explicit markdown request", async () => {
    const md = agentside({ routes });
    const response = await md.serve(get("/whatever", { accept: "text/html" }), "/pricing");
    expect(await response.text()).toBe("# Pricing");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });
});

describe("edge cases", () => {
  const catchAll: AgentsideConfig["routes"] = { "/[...path]": ({ params }) => `# ${params.path}`, "/feed.xml": "# Feed" };

  test("a catch-all route never answers agents on assets or API paths, but exact routes still do", async () => {
    for (const path of ["/logo.png", "/assets/app.js", "/api/users", "/_next/data/x"]) {
      const { response, seen } = await handle({ routes: catchAll }, get(path, { "user-agent": SEARCHBOT }));
      expect(response.headers.get("content-type")).toBe("text/html");
      expect(response.headers.get("link")).toBeNull();
      expect(seen).toHaveLength(1);
    }
    expect(isMarkdown((await handle({ routes: catchAll }, get("/docs/v1.2", { "user-agent": SEARCHBOT }))).response)).toBe(true);
    expect(isMarkdown((await handle({ routes: catchAll }, get("/blog/my.post", { "user-agent": SEARCHBOT }))).response)).toBe(true);
    expect(isMarkdown((await handle({ routes: catchAll }, get("/api/docs.md"))).response)).toBe(true);
    expect(isMarkdown((await handle({ routes: catchAll }, get("/feed.xml", { "user-agent": SEARCHBOT }))).response)).toBe(true);
    expect(isMarkdown((await handle({ routes: catchAll }, get("/guide.md"))).response)).toBe(true);
  });

  test("404 and 503 twins are never cached, unlike the 200", async () => {
    expect((await handle({}, get("/blog/missing.md"))).response.headers.get("cache-control")).toBe("no-store");
    expect((await handle({}, get("/broken.md"))).response.headers.get("cache-control")).toBe("no-store");
    expect((await handle({ cacheControl: "public, max-age=60" }, get("/pricing.md"))).response.headers.get("cache-control")).toBe("public, max-age=60");
    const decided = await handle({ cacheControl: ({ status }) => (status === 404 ? "public, max-age=30" : "public, max-age=60") }, get("/blog/missing.md"));
    expect(decided.response.headers.get("cache-control")).toBe("public, max-age=30");
  });

  test("the alternate link keeps the query string so it points at the same twin", async () => {
    const { response } = await handle({}, get("/pricing?plan=team&utm_source=x&gclid=1", { "user-agent": BROWSER_UA, accept: BROWSER_ACCEPT }));
    expect(response.headers.get("link")).toContain("</pricing.md?plan=team>");
  });

  test("error and redirect pages get Vary but no alternate link, and Vary: * is left alone", async () => {
    const md = agentside({ routes });
    const failing = await md.handle(get("/pricing", { accept: BROWSER_ACCEPT }), async () => new Response("<h1>oops</h1>", { status: 500, headers: { "Content-Type": "text/html" } }));
    expect(failing.headers.get("link")).toBeNull();
    expect(failing.headers.get("vary")).toBe("Accept, User-Agent");
    const star = await md.handle(get("/pricing", { accept: BROWSER_ACCEPT }), async () => new Response("<h1>x</h1>", { headers: { "Content-Type": "text/html", Vary: "*" } }));
    expect(star.headers.get("vary")).toBe("*");
  });
});

test("an invalid route pattern fails at startup", () => {
  expect(() => agentside({ routes: { pricing: "# x" } })).toThrow(/must start with "\/"/);
});

describe("browserView", () => {
  const page = { "/": "# Home", "/pricing": "# Pricing\n\nSee [plans](/plans) and [x](javascript:alert(1)).\n\n<script>alert(1)</script>" };
  const browser = { accept: BROWSER_ACCEPT, "user-agent": BROWSER_UA };

  test("a browser opening a .md URL gets an HTML page with the escaped markdown, a title and safe links", async () => {
    const { response, body } = await handle({ routes: page, browserView: true }, get("/pricing.md", browser));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toStartWith("default-src 'none'");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("vary")).toBe("Accept, User-Agent");
    expect(response.headers.get("link")).toBe('<https://example.com/pricing>; rel="canonical"');
    expect(body).toContain("<title>Pricing</title>");
    expect(body).toContain('<a href="/plans">/plans</a>');
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).not.toContain("<script>");
    expect(body).not.toContain('href="javascript:');
    expect(body).toContain('<a href="/pricing">View page</a>');
  });

  test("agents, curl, explicit markdown and a disabled option keep raw markdown", async () => {
    const requests = [
      get("/pricing.md", { accept: BROWSER_ACCEPT, "user-agent": CLAUDE_CODE }),
      get("/pricing.md", { accept: "*/*", "user-agent": "curl/8.7.1" }),
      get("/pricing.md"),
      get("/pricing.md", { accept: "text/html, text/markdown", "user-agent": BROWSER_UA }),
    ];
    for (const request of requests) {
      const { response, body } = await handle({ routes: page, browserView: true }, request);
      expect(isMarkdown(response)).toBe(true);
      expect(body).toStartWith("# Pricing");
    }
    expect(isMarkdown((await handle({ routes: page }, get("/pricing.md", browser))).response)).toBe(true);
  });

  test("page URLs keep serving HTML to browsers", async () => {
    const { body } = await handle({ routes: page, browserView: true }, get("/pricing", browser));
    expect(body).toBe("<h1>html</h1>");
  });

  test("HEAD gets the viewer headers without a body, and a missing twin keeps its 404 status", async () => {
    const head = await handle({ routes: page, browserView: true }, get("/pricing.md", browser, "HEAD"));
    expect(head.response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(head.body).toBe("");
    const missing = await handle({ browserView: true }, get("/blog/missing.md", browser));
    expect(missing.response.status).toBe(404);
    expect(missing.response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(missing.body).toContain("<title>Not found</title>");
  });
});
