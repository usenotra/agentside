import { afterAll, describe, expect, test } from "bun:test";

import { agentside, remote, type AgentsideConfig, type ServeEvent } from "../src/index.js";

// A local CMS: /ok serves markdown, /missing 404s, /flaky fails once with a 503, /down always 500s, /hang never answers.
let flakyCalls = 0;
const cms = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/ok") return new Response(`# Remote\n\naccept: ${request.headers.get("accept")}\nkey: ${request.headers.get("x-key")}`);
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
const GPTBOT = "compatible; GPTBot/1.4";
const CLAUDEBOT = "compatible; ClaudeBot/1.0";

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
    expect((await serve(config, "/r", GPTBOT)).body).toBe("<h1>html</h1>");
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

describe("variants", () => {
  const events: ServeEvent[] = [];
  const errors: string[] = [];
  const config: AgentsideConfig = {
    routes: { "/pricing": "# Control", "/broken-variant": "# Control" },
    variants: {
      "/pricing": [
        { id: "openai", vendors: ["OpenAI"], source: "# For OpenAI" },
        { id: "trainers", purposes: ["training"], source: "# For training" },
      ],
      "/broken-variant": [
        {
          id: "bad",
          agents: ["GPTBot"],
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
    const { response, body } = await serve(config, "/pricing", GPTBOT);
    expect(body).toBe("# For OpenAI");
    expect(response.headers.get("x-agentside-variant")).toBe("openai");
    expect(events.at(-1)).toMatchObject({ path: "/pricing", variant: "openai", status: 200, agent: { name: "GPTBot" } });
  });

  test("the first matching variant wins, by vendor, agent name or purpose", async () => {
    expect((await serve(config, "/pricing", CLAUDEBOT)).body).toBe("# For training");
  });

  test("everyone else gets the control", async () => {
    const { response, body } = await serve(config, "/pricing.md");
    expect(body).toBe("# Control");
    expect(response.headers.get("x-agentside-variant")).toBe("control");
  });

  test("a failing variant falls back to the control and reports the error", async () => {
    const { response, body } = await serve(config, "/broken-variant", GPTBOT);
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
