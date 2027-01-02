import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { agentside, fromHtml, type Agentside, type AgentsideConfig } from "../src/index.js";

const SEARCHBOT = "Mozilla/5.0 (compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)";

const PAGE = `<!doctype html><html><head><title>Guide</title></head><body>
<nav><a href="/">Home</a></nav>
<main><aside class="promo"><p>Sale banner</p></aside>
<article class="body"><h1>Guide</h1><p>Read the <a href="other">other page</a>.</p></article></main>
</body></html>`;

let instance: Agentside | null = null;
let hits: Record<string, number> = {};
let seen: Headers[] = [];
const html = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

function page(pathname: string): Response | Promise<Response> {
  if (pathname === "/docs/guide") return html(PAGE);
  if (pathname === "/docs/slow") return Bun.sleep(30).then(() => html("<h1>Slow</h1>"));
  if (pathname === "/docs/flaky") return hits[pathname] === 1 ? html("busy", 503) : html("<h1>Recovered</h1>");
  if (pathname === "/docs/down") return html("down", 500);
  if (pathname === "/docs/htmlx") return new Response("<h1>X</h1>", { headers: { "Content-Type": "text/htmlx" } });
  if (pathname === "/docs/vnd") return new Response("<h1>V</h1>", { headers: { "Content-Type": "application/vnd.foo+html" } });
  if (pathname === "/docs/xhtml") return new Response("<h1>Xhtml</h1>", { headers: { "Content-Type": "Application/XHTML+XML; charset=utf-8" } });
  if (pathname === "/docs/plain") return new Response("# Already markdown", { headers: { "Content-Type": "text/markdown" } });
  if (pathname === "/docs/old") return new Response(null, { status: 301, headers: { Location: "/docs/guide" } });
  if (pathname === "/docs/away") return new Response(null, { status: 302, headers: { Location: elsewhere("/docs/guide") } });
  return html("<h1>No such page</h1>", 404);
}

const site = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const next = async () => {
      hits[pathname] = (hits[pathname] ?? 0) + 1;
      seen.push(request.headers);
      return page(pathname);
    };
    return instance ? instance.handle(request, next) : next();
  },
});

let elsewhereHits = 0;
const other = Bun.serve({
  port: 0,
  fetch() {
    elsewhereHits++;
    return html("<h1>Elsewhere</h1>");
  },
});
const elsewhere = (path: string) => `http://localhost:${other.port}${path}`;

afterAll(() => {
  site.stop(true);
  other.stop(true);
});

const origin = `http://localhost:${site.port}`;

beforeEach(() => {
  instance = null;
  hits = {};
  seen = [];
  elsewhereHits = 0;
});

async function get(config: Partial<AgentsideConfig>, path: string, headers: Record<string, string> = {}) {
  instance = agentside({ routes: { "/docs/[...path]": fromHtml({ siteUrl: origin }) }, retries: 0, ...config });
  const response = await fetch(`${origin}${path}`, { headers });
  return { response, body: await response.text() };
}

describe("fromHtml()", () => {
  test("converts the page's own HTML, fetched through handle as plain HTML", async () => {
    const { response, body } = await get({}, "/docs/guide.md");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("text/markdown");
    expect(body).toContain("# Guide");
    expect(body).toContain(`[other page](${origin}/docs/other)`);
    expect(body).not.toContain("Home");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.get("accept")).toBe("text/html");
    expect(seen[0]?.get("user-agent")).toBe("agentside");
  });

  test("an agent on the page URL gets the twin, rendered once and then cached", async () => {
    const { body } = await get({}, "/docs/guide", { "user-agent": SEARCHBOT });
    expect(body).toContain("# Guide");
    const again = await fetch(`${origin}/docs/guide`, { headers: { accept: "text/markdown" } });
    expect(await again.text()).toContain("# Guide");
    expect(hits["/docs/guide"]).toBe(1);
  });

  test("selector picks the content", async () => {
    const routes = { "/docs/[...path]": fromHtml({ siteUrl: origin, selector: "article.body" }) };
    const { body } = await get({ routes }, "/docs/guide.md");
    expect(body).toContain("# Guide");
    expect(body).not.toContain("Sale banner");
    expect((await get({}, "/docs/guide.md")).body).toContain("Sale banner");
  });

  test("excludeSelectors leaves elements out", async () => {
    const routes = { "/docs/[...path]": fromHtml({ siteUrl: origin, excludeSelectors: [".promo"] }) };
    const { body } = await get({ routes }, "/docs/guide.md");
    expect(body).toContain("# Guide");
    expect(body).not.toContain("Sale banner");
  });

  test("a page that 404s has no twin, and an agent gets the HTML", async () => {
    expect((await get({}, "/docs/missing.md")).response.status).toBe(404);
    const { response, body } = await get({}, "/docs/missing", { "user-agent": SEARCHBOT });
    expect(response.status).toBe(404);
    expect(body).toBe("<h1>No such page</h1>");
  });

  test("a 5xx is retried", async () => {
    const { body } = await get({ retries: 2 }, "/docs/flaky.md");
    expect(body).toBe("# Recovered\n");
    expect(hits["/docs/flaky"]).toBe(2);
  });

  test("a page that keeps failing gets a 503 and is reported", async () => {
    const errors: unknown[] = [];
    const { response } = await get({ onError: (error) => errors.push(error) }, "/docs/down.md");
    expect(response.status).toBe(503);
    expect(errors[0]).toMatchObject({ _tag: "RemoteFailed", status: 500 });
  });

  test("a response that is not HTML is not converted", async () => {
    for (const path of ["/docs/plain.md", "/docs/htmlx.md", "/docs/vnd.md"]) {
      expect((await get({}, path)).response.status).toBe(503);
    }
    expect((await get({}, "/docs/xhtml.md")).body).toBe("# Xhtml\n");
  });

  test("the fetch is never negotiated into markdown, whatever the handler's agents and headers", async () => {
    const routes = { "/docs/[...path]": fromHtml({ siteUrl: origin, headers: { accept: "text/markdown", "user-agent": SEARCHBOT } }) };
    const { body } = await get({ routes, agents: { include: ["agentside"] } }, "/docs/guide.md");
    expect(body).toContain("# Guide");
    expect(hits["/docs/guide"]).toBe(1);
  });

  test("the HTML for a fetch varies on its marker, so a shared cache never serves it to an agent", async () => {
    instance = agentside({ routes: { "/docs/[...path]": fromHtml({ siteUrl: origin }) } });
    const response = await fetch(`${origin}/docs/guide`, { headers: { "x-agentside-fetch": "html", "user-agent": SEARCHBOT } });
    expect(await response.text()).toContain("<h1>Guide</h1>");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("x-agentside-fetch");
  });

  test("follows redirects on a trusted origin", async () => {
    expect((await get({}, "/docs/old.md")).body).toContain("# Guide");
  });

  test("concurrent requests for one page fetch it once", async () => {
    instance = agentside({ routes: { "/docs/[...path]": fromHtml({ siteUrl: origin }) } });
    const bodies = await Promise.all(Array.from({ length: 10 }, () => fetch(`${origin}/docs/slow.md`).then((r) => r.text())));
    expect(bodies.every((body) => body === "# Slow\n")).toBe(true);
    expect(hits["/docs/slow"]).toBe(1);
  });

  test("html renders the page in-process, with no fetch and no siteUrl", async () => {
    const md = agentside({ routes: { "/p/[slug]": fromHtml({ html: ({ params }) => `<h1>${params.slug}</h1><p>x</p>` }) } });
    const response = await md.serve(new Request("https://example.com/p/hello.md"));
    expect(await response.text()).toBe("# hello\n\nx\n");
  });

  test("a noindex page, such as a soft 404, has no twin unless includeNoindex is set", async () => {
    const soft = `<html><head><meta name="robots" content="noindex"></head><body><main><h1>Not found</h1></main></body></html>`;
    const md = agentside({
      routes: { "/ui/[slug]": fromHtml({ html: () => soft }), "/internal": fromHtml({ html: () => soft, includeNoindex: true }) },
    });
    expect((await md.serve(new Request("https://example.com/ui/nope.md"))).status).toBe(404);
    expect((await md.serve(new Request("https://example.com/internal.md"))).status).toBe(200);
    const request = new Request("https://example.com/ui/nope", { headers: { "user-agent": SEARCHBOT } });
    const response = await md.handle(request, async () => html(soft));
    expect(await response.text()).toBe(soft);
  });

  test("a page found to have no twin stops advertising one until it has one again", async () => {
    let robots = "noindex";
    const page = () => `<html><head><meta name="robots" content="${robots}"></head><body><main><h1>Page</h1></main></body></html>`;
    const md = agentside({ routes: { "/ui/[slug]": fromHtml({ html: page }) }, llms: { title: "Acme" } });
    const link = async (path: string) => (await md.handle(new Request(`https://example.com${path}`), async () => html(page()))).headers.get("link");
    const describedby = '</llms.txt>; rel="describedby"; type="text/plain"';
    const twin = (path: string) => `<${path}.md>; rel="alternate"; type="text/markdown", ${describedby}`;
    expect((await md.serve(new Request("https://example.com/ui/a.md"))).status).toBe(404);
    expect(await link("/ui/a")).toBe(describedby);
    expect(await link("/ui/a?utm_source=x")).toBe(describedby);
    expect(await link("/ui/b")).toBe(twin("/ui/b"));
    robots = "all";
    expect((await md.serve(new Request("https://example.com/ui/a.md"))).status).toBe(200);
    expect(await link("/ui/a")).toBe(twin("/ui/a"));
  });

  test("llms.txt describes pages with their meta description", async () => {
    const source = (title: string, meta: string) => `<html><head>${meta}</head><body><h1>${title}</h1></body></html>`;
    const md = agentside({
      llms: { title: "Acme", full: false },
      routes: {
        "/pricing": fromHtml({ html: () => source("Pricing", `<meta name="description" content="Plans &amp; prices">`) }),
        "/plain": fromHtml({ html: () => source("Plain", "") }),
      },
    });
    const llms = async () => (await md.handle(new Request("https://example.com/llms.txt"), async () => html(""))).text();
    const expected = "# Acme\n\n## Pages\n\n- [Pricing](https://example.com/pricing.md): Plans & prices\n- [Plain](https://example.com/plain.md)\n";
    expect(await llms()).toBe(expected);
    expect(await llms()).toBe(expected);
  });

  test("an empty page is still a twin; only null or undefined means none", async () => {
    const md = agentside({ routes: { "/empty": fromHtml({ html: () => "" }), "/none": fromHtml({ html: () => null }) } });
    expect((await md.serve(new Request("https://example.com/empty.md"))).status).toBe(200);
    expect((await md.serve(new Request("https://example.com/none.md"))).status).toBe(404);
  });
});

describe("fromHtml() origins", () => {
  test("a preview can fetch its own pages while links and the canonical stay on siteUrl", async () => {
    const md = agentside({
      siteUrl: "https://example.com",
      routes: { "/docs/[...path]": fromHtml({ url: ({ path }) => `${origin}${path}`, origins: [origin], headers: { "x-bypass": "secret" } }) },
    });
    const response = await md.serve(new Request("https://preview.example.com/docs/guide.md"));
    expect(await response.text()).toContain("[other page](https://example.com/docs/other)");
    expect(response.headers.get("link")).toContain("<https://example.com/docs/guide>");
    expect(seen[0]?.get("x-bypass")).toBe("secret");
  });

  test("a fetching source needs a siteUrl or origins", () => {
    expect(() => agentside({ routes: { "/docs/[...path]": fromHtml() } })).toThrow(/siteUrl/);
    expect(() => agentside({ routes: { "/a": "# A" }, variants: { "/a": [{ id: "v", agents: ["OAI-SearchBot"], source: fromHtml() }] } })).toThrow(
      /siteUrl/
    );
    expect(() => agentside({ routes: { "/a": fromHtml({ siteUrl: "not a url" }) } })).toThrow(/not a URL/);
    expect(() => agentside({ routes: { "/a": fromHtml({ html: () => "<h1>A</h1>", siteUrl: "not a url" }) } })).toThrow(/not a URL/);
  });

  test("a bare fromHtml() uses the config's siteUrl, and its own siteUrl wins", async () => {
    const md = agentside({ siteUrl: origin, routes: { "/docs/[...path]": fromHtml(), "/x": fromHtml({ siteUrl: elsewhere("") }) } });
    expect(await (await md.serve(new Request(elsewhere("/docs/guide.md")))).text()).toContain(`[other page](${origin}/docs/other)`);
    expect(hits["/docs/guide"]).toBe(1);
    expect(elsewhereHits).toBe(0);
    await md.serve(new Request(`${origin}/x.md`));
    expect(elsewhereHits).toBe(1);
    expect(() => agentside({ siteUrl: "not a url", routes: { "/a": fromHtml() } })).toThrow(/not a URL/);
    const internal = agentside({ siteUrl: "https://example.com", routes: { "/x": fromHtml({ origins: [origin], url: `${origin}/docs/guide` }) } });
    expect(await (await internal.serve(new Request("https://example.com/x.md"))).text()).toContain("[other page](https://example.com/docs/other)");
  });

  test("siteUrl pins the origin: a request's Host does not move the fetch", async () => {
    const md = agentside({ routes: { "/docs/[...path]": fromHtml({ siteUrl: origin }) } });
    const response = await md.serve(new Request(`${elsewhere("/docs/guide.md")}`));
    expect(await response.text()).toContain("# Guide");
    expect(elsewhereHits).toBe(0);
    expect(hits["/docs/guide"]).toBe(1);
  });

  test("without siteUrl, a request from an origin that is not listed is not fetched", async () => {
    const errors: unknown[] = [];
    const md = agentside({ routes: { "/docs/[...path]": fromHtml({ origins: [origin] }) }, onError: (error) => errors.push(error) });
    expect((await md.serve(new Request(elsewhere("/docs/guide.md")))).status).toBe(503);
    expect(elsewhereHits).toBe(0);
    expect(errors[0]).toMatchObject({ _tag: "RenderFailed" });
    expect(await (await md.serve(new Request(`${origin}/docs/guide.md`))).text()).toContain("# Guide");
  });

  test("a url on an untrusted origin is not fetched", async () => {
    const routes = { "/x": fromHtml({ siteUrl: origin, url: () => elsewhere("/docs/guide") }) };
    expect((await get({ routes }, "/x.md")).response.status).toBe(503);
    expect(elsewhereHits).toBe(0);
  });

  test("a redirect to an untrusted origin is not followed", async () => {
    expect((await get({}, "/docs/away.md")).response.status).toBe(503);
    expect(elsewhereHits).toBe(0);
  });

  test("a url on a listed origin is fetched, with links resolved against siteUrl", async () => {
    const routes = { "/x": fromHtml({ siteUrl: "https://example.com", origins: [origin], url: `${origin}/docs/guide` }) };
    const md = agentside({ routes });
    const body = await (await md.serve(new Request("https://example.com/x.md"))).text();
    expect(body).toContain("[other page](https://example.com/docs/other)");
  });
});
