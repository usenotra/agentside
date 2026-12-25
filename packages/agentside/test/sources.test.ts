import { afterAll, describe, expect, test } from "bun:test";

import { agentside, fromHtml, remote, type AgentsideConfig, type ServeEvent } from "../src/index.js";

// A local CMS: /ok serves markdown, /missing 404s, /flaky fails once with a 503, /down always 500s, /hang never answers.
let flakyCalls = 0;
let echoCalls = 0;
const cms = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/ok") return new Response(`# Remote\n\naccept: ${request.headers.get("accept")}\nkey: ${request.headers.get("x-key")}`);
    if (pathname === "/echo") return new Response(`# Echo ${++echoCalls}${new URL(request.url).search}`);
    if (pathname === "/missing") return new Response("nope", { status: 404 });
    if (pathname === "/flaky") return ++flakyCalls === 1 ? new Response("busy", { status: 503 }) : new Response("# Recovered");
    if (pathname === "/down") return new Response("down", { status: 500 });
    if (pathname === "/hang") {
      return new Promise<Response>((resolve) => request.signal.addEventListener("abort", () => resolve(new Response(null))));
    }
    return new Response("?", { status: 400 });
  },
});
afterAll(() => {
  void cms.stop(true);
});
const at = (path: string) => `http://localhost:${cms.port}${path}`;

const md = (path: string) => new Request(`https://example.com${path}`);
const SEARCHBOT = "Mozilla/5.0 (compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)";
const CLAUDE_SEARCHBOT = "compatible; Claude-SearchBot/1.0";

async function serve(config: AgentsideConfig, path: string, userAgent?: string) {
  const request = new Request(`https://example.com${path}`, userAgent ? { headers: { "user-agent": userAgent } } : {});
  const response = await agentside(config).handle(request, async () => new Response("<h1>html</h1>"));
  return { response, body: await response.text() };
}

describe("remote sources", () => {
  test("fetch markdown, asking for text/markdown and sending custom headers", async () => {
    const { body } = await serve({ routes: { "/r": remote(at("/ok"), { headers: { "x-key": "secret" } }) } }, "/r.md");
    expect(body).toContain("# Remote");
    expect(body).toContain("accept: text/markdown");
    expect(body).toContain("key: secret");
  });

  test("the URL can depend on route params", async () => {
    const { body } = await serve({ routes: { "/docs/[...path]": remote(({ params }) => at(`/${params.path}`)) } }, "/docs/ok.md");
    expect(body).toContain("# Remote");
  });

  test("a remote 404 means no twin", async () => {
    const { response } = await serve({ routes: { "/r": remote(at("/missing")) } }, "/r.md");
    expect(response.status).toBe(404);
  });

  test("a 5xx is retried", async () => {
    flakyCalls = 0;
    const { body } = await serve({ routes: { "/r": remote(at("/flaky")) } }, "/r.md");
    expect(body).toBe("# Recovered");
    expect(flakyCalls).toBe(2);
  });

  test("a source that keeps failing gets a 503", async () => {
    const { response } = await serve({ routes: { "/r": remote(at("/down")) }, retries: 0 }, "/r.md");
    expect(response.status).toBe(503);
  });

  test("a source that hangs times out with a 503, and an agent on the page URL gets HTML", async () => {
    const config = { routes: { "/r": remote(at("/hang")) }, timeoutMs: 100, retries: 0 };
    const started = performance.now();
    expect((await serve(config, "/r.md")).response.status).toBe(503);
    expect(performance.now() - started).toBeLessThan(2000);
    expect((await serve(config, "/r", SEARCHBOT)).body).toBe("<h1>html</h1>");
  });
});

describe("cache", () => {
  test("concurrent requests for one page render it once", async () => {
    let renders = 0;
    const instance = agentside({
      routes: {
        "/slow": async () => {
          renders++;
          await Bun.sleep(20);
          return "# Slow";
        },
      },
    });
    const bodies = await Promise.all(Array.from({ length: 10 }, () => instance.serve(md("/slow")).then((r) => r.text())));
    expect(bodies.every((body) => body === "# Slow")).toBe(true);
    expect(renders).toBe(1);
    await instance.serve(md("/slow"));
    expect(renders).toBe(1);
  });

  test("failures are not cached", async () => {
    let calls = 0;
    const instance = agentside({
      routes: {
        "/r": () => {
          if (++calls === 1) throw new Error("first call fails");
          return "# Second";
        },
      },
    });
    expect((await instance.serve(md("/r"))).status).toBe(503);
    expect(await (await instance.serve(md("/r"))).text()).toBe("# Second");
  });

  test("cache: false renders every time", async () => {
    let renders = 0;
    const instance = agentside({ routes: { "/r": () => `# ${++renders}` }, cache: false });
    await instance.serve(md("/r"));
    expect(await (await instance.serve(md("/r"))).text()).toBe("# 2");
  });

  test("each path of a parameterised route is cached separately", async () => {
    const instance = agentside({ routes: { "/blog/[slug]": ({ params }) => `# ${params.slug}` } });
    expect(await (await instance.serve(md("/blog/a"))).text()).toBe("# a");
    expect(await (await instance.serve(md("/blog/b"))).text()).toBe("# b");
  });
});

describe("query strings", () => {
  const counted = () => {
    const seen: string[] = [];
    const events: ServeEvent[] = [];
    const instance = (cache?: AgentsideConfig["cache"]) =>
      agentside({
        routes: {
          "/p": ({ searchParams }) => {
            seen.push(searchParams.toString());
            return `# ${searchParams.toString()}`;
          },
        },
        onServe: (event) => events.push(event),
        ...(cache === undefined ? {} : { cache }),
      });
    return { seen, events, instance };
  };
  const text = async (instance: ReturnType<typeof agentside>, path: string) => (await instance.serve(md(path))).text();

  test("different queries render separately, and the source sees them", async () => {
    const { instance } = counted();
    const twins = instance();
    expect(await text(twins, "/p.md?q=a")).toBe("# q=a");
    expect(await text(twins, "/p.md?q=b")).toBe("# q=b");
    expect(await text(twins, "/p.md")).toBe("# ");
  });

  test("param order does not matter, but repeated values keep their order", async () => {
    const { instance, seen } = counted();
    const twins = instance();
    expect(await text(twins, "/p.md?a=1&b=2")).toBe("# a=1&b=2");
    expect(await text(twins, "/p.md?b=2&a=1")).toBe("# a=1&b=2");
    expect(seen).toEqual(["a=1&b=2"]);
    expect(await text(twins, "/p.md?a=2&a=1")).toBe("# a=2&a=1");
    expect(await text(twins, "/p.md?a=1&a=2")).toBe("# a=1&a=2");
    expect(seen).toHaveLength(3);
  });

  test("tracking params are left out of the key by default", async () => {
    const { instance, seen } = counted();
    const twins = instance();
    await text(twins, "/p.md?q=a");
    expect(await text(twins, "/p.md?utm_campaign=x&q=a&fbclid=y")).toBe("# q=a");
    expect(await text(twins, "/p.md?gclid=z&q=a&utm_source=w")).toBe("# q=a");
    expect(seen).toEqual(["q=a"]);
    expect(await text(twins, "/p.md?q=a&utmost=1")).toBe("# q=a&utmost=1");
    expect(seen).toHaveLength(2);
  });

  test("cache.ignoreParams replaces the default list", async () => {
    const { instance, seen } = counted();
    const twins = instance({ ignoreParams: ["ref", "src_*"] });
    await text(twins, "/p.md?q=a");
    expect(await text(twins, "/p.md?q=a&ref=x&src_id=y")).toBe("# q=a");
    expect(await text(twins, "/p.md?q=a&utm_source=x")).toBe("# q=a&utm_source=x");
    expect(seen).toEqual(["q=a", "q=a&utm_source=x"]);
    const everything = counted();
    const all = everything.instance({ ignoreParams: [] });
    await text(all, "/p.md");
    await text(all, "/p.md?fbclid=y");
    expect(everything.seen).toEqual(["", "fbclid=y"]);
  });

  test("onServe reports cached per query, and concurrent equivalent queries render once", async () => {
    const { instance, seen, events } = counted();
    const twins = instance();
    await Promise.all(["/p.md?a=1&b=2", "/p.md?b=2&a=1", "/p.md?utm_source=x&b=2&a=1"].map((path) => text(twins, path)));
    expect(seen).toEqual(["a=1&b=2"]);
    events.length = 0;
    await text(twins, "/p.md?b=2&a=1");
    await text(twins, "/p.md?a=3");
    await text(twins, "/p.md?a=3");
    expect(events.map((event) => event.cached)).toEqual([true, false, true]);
  });

  test("cache: false still renders every query", async () => {
    const { instance, seen } = counted();
    const twins = instance(false);
    await text(twins, "/p.md?q=a");
    await text(twins, "/p.md?q=a");
    expect(seen).toEqual(["q=a", "q=a"]);
  });

  test("variants are keyed by query too", async () => {
    const config: AgentsideConfig = {
      routes: { "/p": ({ searchParams }) => `# control ${searchParams.get("q")}` },
      variants: { "/p": [{ id: "openai", vendors: ["OpenAI"], source: ({ searchParams }) => `# openai ${searchParams.get("q")}` }] },
    };
    const twins = agentside(config);
    const get = async (path: string, userAgent?: string) =>
      (await twins.handle(new Request(`https://example.com${path}`, userAgent ? { headers: { "user-agent": userAgent } } : {}), async () => new Response("html"))).text();
    expect(await get("/p?q=a", SEARCHBOT)).toBe("# openai a");
    expect(await get("/p?q=b", SEARCHBOT)).toBe("# openai b");
    expect(await get("/p.md?q=a")).toBe("# control a");
    expect(await get("/p.md?q=b")).toBe("# control b");
  });

  test("a remote URL built from the query is fetched per query", async () => {
    const twins = agentside({ routes: { "/r": remote(({ searchParams }) => at(`/echo?${searchParams}`)) } });
    const first = await text(twins, "/r.md?q=a");
    expect(first).toMatch(/^# Echo \d+\?q=a$/);
    expect(await text(twins, "/r.md?q=b")).toMatch(/^# Echo \d+\?q=b$/);
    expect(await text(twins, "/r.md?q=a")).toBe(first);
  });

  test("the source sees only the params that are in the key", async () => {
    const hidden = counted();
    const twins = hidden.instance();
    await text(twins, "/p.md?utm_source=a&q=1");
    expect(await text(twins, "/p.md?utm_source=b&q=1")).toBe("# q=1");
    expect(hidden.seen).toEqual(["q=1"]);
    const visible = counted();
    const all = visible.instance({ ignoreParams: [] });
    await text(all, "/p.md?utm_source=a");
    expect(await text(all, "/p.md?utm_source=b")).toBe("# utm_source=b");
  });

  test("cache.queryParams keeps only the listed params in the key and the source", async () => {
    const { instance, seen } = counted();
    const twins = instance({ queryParams: ["q", "filter_*"] });
    await text(twins, "/p.md?q=a&x=1");
    expect(await text(twins, "/p.md?x=2&q=a&utm_source=y")).toBe("# q=a");
    expect(await text(twins, "/p.md?q=a&filter_tag=t")).toBe("# filter_tag=t&q=a");
    expect(seen).toEqual(["q=a", "filter_tag=t&q=a"]);
  });

  test("fromHtml with an html function is keyed by query", async () => {
    const twins = agentside({ routes: { "/h": fromHtml({ html: ({ searchParams }) => `<h1>${searchParams.get("q")}</h1>` }) } });
    expect(await text(twins, "/h.md?q=a")).toContain("a");
    expect(await text(twins, "/h.md?q=b")).toContain("b");
  });

  test("a string source shares one entry across queries", async () => {
    const events: ServeEvent[] = [];
    const twins = agentside({ routes: { "/s": "# Static" }, onServe: (event) => events.push(event) });
    await text(twins, "/s.md?q=a");
    await text(twins, "/s.md?q=b");
    expect(events.map((event) => event.cached)).toEqual([false, true]);
  });

  test("a fixed remote URL is fetched once whatever the query", async () => {
    echoCalls = 0;
    const twins = agentside({ routes: { "/r": remote(at("/echo")) } });
    await text(twins, "/r.md?q=a");
    await text(twins, "/r.md?q=b");
    await text(twins, "/r.md");
    expect(echoCalls).toBe(1);
  });

  test("llms.txt loads each page without the query of the llms.txt request", async () => {
    const twins = agentside({
      routes: { "/p": ({ searchParams }) => `# Page ${searchParams.get("q") ?? "plain"}` },
      llms: { title: "Acme", paths: ["/p"] },
    });
    await text(twins, "/p.md?q=a");
    const response = await twins.handle(new Request("https://example.com/llms.txt?q=b"), async () => new Response("html"));
    const body = await response.text();
    expect(body).toContain("Page plain");
    expect(body).not.toContain("Page a");
    expect(body).not.toContain("Page b");
  });
});

describe("variants", () => {
  const events: ServeEvent[] = [];
  const errors: string[] = [];
  const config: AgentsideConfig = {
    routes: { "/pricing": "# Control", "/broken-variant": "# Control" },
    variants: {
      "/pricing": [
        { id: "openai", vendors: ["OpenAI"], source: "# For OpenAI" },
        { id: "searchers", purposes: ["search"], source: "# For search" },
      ],
      "/broken-variant": [
        {
          id: "bad",
          agents: ["OAI-SearchBot"],
          source: () => {
            throw new Error("variant down");
          },
        },
      ],
    },
    onServe: (event) => events.push(event),
    onError: (_, path) => errors.push(path),
  };

  test("a matching agent gets its variant, and the response and onServe say which", async () => {
    const { response, body } = await serve(config, "/pricing", SEARCHBOT);
    expect(body).toBe("# For OpenAI");
    expect(response.headers.get("x-agentside-variant")).toBe("openai");
    expect(events.at(-1)).toMatchObject({ path: "/pricing", variant: "openai", status: 200, agent: { name: "OAI-SearchBot" } });
  });

  test("the first matching variant wins, by vendor, agent name or purpose", async () => {
    expect((await serve(config, "/pricing", CLAUDE_SEARCHBOT)).body).toBe("# For search");
  });

  test("everyone else gets the control", async () => {
    const { response, body } = await serve(config, "/pricing.md");
    expect(body).toBe("# Control");
    expect(response.headers.get("x-agentside-variant")).toBe("control");
  });

  test("a failing variant falls back to the control and reports the error", async () => {
    const { response, body } = await serve(config, "/broken-variant", SEARCHBOT);
    expect(body).toBe("# Control");
    expect(response.headers.get("x-agentside-variant")).toBe("control");
    expect(errors).toContain("/broken-variant");
  });
});

test("normalize replaces typographic Unicode unless turned off", async () => {
  const routes = { "/r": "“Starter” – €29…" };
  expect((await serve({ routes }, "/r.md")).body).toBe('"Starter" - EUR 29...');
  expect((await serve({ routes, normalize: false }, "/r.md")).body).toBe("“Starter” – €29…");
});

describe("cache hits", () => {
  const page = (twins: ReturnType<typeof agentside>, path: string, init: RequestInit = {}) =>
    twins.handle(new Request(`https://example.com${path}`, init), async () => new Response("html"));

  test("repeat requests for the control and a variant each keep their own body and headers", async () => {
    let renders = 0;
    const events: ServeEvent[] = [];
    const twins = agentside({
      routes: { "/p": () => `# control ${++renders}` },
      variants: { "/p": [{ id: "openai", vendors: ["OpenAI"], source: () => `# openai ${++renders}` }] },
      onServe: (event) => events.push(event),
    });
    for (let i = 0; i < 3; i++) {
      const variant = await page(twins, "/p", { headers: { "user-agent": SEARCHBOT } });
      expect(await variant.text()).toBe("# openai 1");
      expect(variant.headers.get("x-agentside-variant")).toBe("openai");
      expect(variant.headers.get("x-robots-tag")).toBeNull();
      const control = await page(twins, "/p.md");
      expect(await control.text()).toBe("# control 2");
      expect(control.headers.get("x-agentside-variant")).toBe("control");
      expect(control.headers.get("x-robots-tag")).toBe("noindex");
      expect(control.headers.get("x-markdown-tokens")).toBe("3");
      expect(control.headers.get("link")).toBe('<https://example.com/p>; rel="canonical"');
    }
    expect(renders).toBe(2);
    expect(events.map((event) => event.cached)).toEqual([false, false, true, true, true, true]);
  });

  test("a hit answers HEAD with no body", async () => {
    const twins = agentside({ routes: { "/p": () => "# P" } });
    await page(twins, "/p.md");
    const head = await page(twins, "/p.md", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  test("an entry renders again once its ttl has passed", async () => {
    let renders = 0;
    const twins = agentside({ routes: { "/p": () => `# ${++renders}` }, cache: { ttlMs: 20 } });
    expect(await (await page(twins, "/p.md")).text()).toBe("# 1");
    expect(await (await page(twins, "/p.md")).text()).toBe("# 1");
    await Bun.sleep(40);
    expect(await (await page(twins, "/p.md")).text()).toBe("# 2");
  });

  test("capacity bounds how many entries stay cached", async () => {
    let renders = 0;
    const twins = agentside({ routes: { "/[slug]": ({ params }) => `# ${params.slug} ${++renders}` }, cache: { capacity: 2 } });
    for (const slug of ["a", "b", "c", "a"]) await page(twins, `/${slug}.md`);
    expect(renders).toBe(4);
  });

  test("a failing variant is not cached and falls back to the control each time", async () => {
    let variantCalls = 0;
    const twins = agentside({
      routes: { "/p": "# control" },
      variants: {
        "/p": [
          {
            id: "openai",
            vendors: ["OpenAI"],
            source: () => {
              variantCalls++;
              throw new Error("down");
            },
          },
        ],
      },
      onError: () => {},
    });
    for (let i = 0; i < 2; i++) {
      const response = await page(twins, "/p", { headers: { "user-agent": SEARCHBOT } });
      expect(await response.text()).toBe("# control");
      expect(response.headers.get("x-agentside-variant")).toBe("control");
    }
    expect(variantCalls).toBe(2);
  });
});

test("a variant cannot reuse the reserved control id", () => {
  expect(() => agentside({ routes: { "/p": "# P" }, variants: { "/p": [{ id: "control", agents: ["OAI-SearchBot"], source: "# V" }] } })).toThrow(
    /"control" is reserved/
  );
});
