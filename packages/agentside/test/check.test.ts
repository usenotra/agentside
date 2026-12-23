import { afterAll, describe, expect, spyOn, test } from "bun:test";

import { check } from "../src/build.js";
import { main } from "../src/cli.js";
import { agentside, type AgentsideConfig } from "../src/index.js";
import type { CheckReport, CheckStatus } from "../src/types.js";

const routes: AgentsideConfig["routes"] = {
  "/": "# Acme\n\nWe make anvils.",
  "/pricing": "# Pricing\n\nAnvils cost $10.",
  "/docs": "# Docs\n\nRead the manual.",
};

const pageHtml = (title: string) =>
  `<!doctype html><html><head><title>${title} | Acme</title></head><body><main><h1>${title}</h1></main></body></html>`;

const TITLES: Record<string, string> = { "/": "Acme", "/pricing": "Pricing", "/docs": "Docs" };

function site(config: Partial<AgentsideConfig> = {}) {
  const md = agentside({ routes, llms: { title: "Acme", paths: ["/", "/pricing", "/docs"] }, ...config });
  return (request: Request) =>
    md.handle(request, async () => {
      const title = TITLES[new URL(request.url).pathname];
      return title
        ? new Response(pageHtml(title), { headers: { "Content-Type": "text/html; charset=utf-8" } })
        : new Response("not found", { status: 404 });
    });
}

type Handler = (request: Request) => Response | Promise<Response>;

const via = (handler: Handler) => ({
  fetch: async (input: string, init: RequestInit) => handler(new Request(input, init)),
});

function status(report: CheckReport, name: string, path = "/pricing"): CheckStatus | undefined {
  const page = report.pages.find((candidate) => candidate.path === path);
  return [...report.site, ...(page?.checks ?? [])].find((result) => result.name === name)?.status;
}

function failures(report: CheckReport) {
  return [...report.site, ...report.pages.flatMap((page) => page.checks)].filter((result) => result.status === "fail");
}

describe("check against a correct agentside site", () => {
  test("every check passes", async () => {
    const report = await check("https://acme.test/pricing", via(site()));
    expect(failures(report)).toEqual([]);
    expect(report.ok).toBe(true);
    const all = [...report.site, ...report.pages.flatMap((page) => page.checks)];
    expect(all.filter((result) => result.status !== "pass")).toEqual([]);
    expect(all.map((result) => result.name).sort()).toEqual(
      ["accept", "agent", "alternate", "canonical", "heading", "html", "llms.txt", "markdown", "vary"].sort()
    );
  });

  test("paths: llms checks every page llms.txt lists", async () => {
    const report = await check("https://acme.test", { paths: "llms", ...via(site()) });
    expect(report.pages.map((page) => page.path)).toEqual(["/", "/pricing", "/docs"]);
    expect(report.ok).toBe(true);
  });

  test("limit caps the pages taken from llms.txt", async () => {
    const report = await check("https://acme.test", { paths: "llms", limit: 2, ...via(site()) });
    expect(report.pages.map((page) => page.path)).toEqual(["/", "/pricing"]);
  });

  test("extra headers reach every request", async () => {
    const seen: (string | null)[] = [];
    const handler = site();
    await check("https://acme.test/pricing", {
      headers: { "x-vercel-protection-bypass": "secret" },
      ...via((request) => {
        seen.push(request.headers.get("x-vercel-protection-bypass"));
        return handler(request);
      }),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((value) => value === "secret")).toBe(true);
  });
});

describe("check catches broken deployments", () => {
  test("markdown served to browsers fails html", async () => {
    const md = agentside({ routes });
    const report = await check("https://acme.test/pricing", via((request) => md.serve(request) as Promise<Response>));
    expect(status(report, "html")).toBe("fail");
    expect(report.ok).toBe(false);
  });

  test("an HTML fallback on the .md URL fails markdown", async () => {
    const handler = site();
    const report = await check(
      "https://acme.test/pricing",
      via((request) =>
        new URL(request.url).pathname.endsWith(".md")
          ? new Response(pageHtml("Pricing"), { headers: { "Content-Type": "text/markdown" } })
          : handler(request)
      )
    );
    expect(status(report, "markdown")).toBe("fail");
  });

  test("markdown relabeled as text/html fails html", async () => {
    const md = agentside({ routes });
    const report = await check(
      "https://acme.test/pricing",
      via(async (request) => {
        const response = await md.serve(request);
        const headers = new Headers(response.headers);
        headers.set("content-type", "text/html");
        return new Response(response.body, { status: response.status, headers });
      })
    );
    expect(status(report, "html")).toBe("fail");
  });

  test("an HTML document behind a leading comment on the .md URL fails markdown", async () => {
    const handler = site();
    const report = await check(
      "https://acme.test/pricing",
      via((request) =>
        new URL(request.url).pathname.endsWith(".md")
          ? new Response(`<!-- built -->\n<html><body><h1>Pricing</h1></body></html>`, { headers: { "Content-Type": "text/markdown" } })
          : handler(request)
      )
    );
    expect(status(report, "markdown")).toBe("fail");
  });

  test("a missing Vary still fails on the Next.js App Router and says what to do", async () => {
    const md = agentside({ routes });
    const vary = async (value: string) => {
      const report = await check(
        "https://acme.test/pricing",
        via(async (request) => {
          const response = await md.handle(request, async () => new Response(pageHtml("Pricing"), { headers: { "Content-Type": "text/html" } }));
          if (response.headers.get("content-type") === "text/html") response.headers.set("vary", value);
          return response;
        })
      );
      expect(report.ok).toBe(false);
      return report.pages[0]?.checks.find((result) => result.name === "vary");
    };
    const next = await vary("rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding");
    expect(next?.status).toBe("fail");
    expect(next?.message).toContain("Next.js App Router");
    expect(next?.message).toContain("https://useagentside.com/docs/frameworks/nextjs#vary-on-the-app-router");
    const other = await vary("Accept-Encoding");
    expect(other?.status).toBe("fail");
    expect(other?.message).not.toContain("Next.js");
  });

  test("a page without a heading or title warns instead of matching", async () => {
    const md = agentside({ routes });
    const report = await check(
      "https://acme.test/pricing",
      via((request) =>
        md.handle(request, async () => new Response("<!doctype html><html><body><main><p>Hi</p></main></body></html>", { headers: { "Content-Type": "text/html" } }))
      )
    );
    expect(status(report, "heading")).toBe("warn");
    expect(report.pages[0]?.checks.find((result) => result.name === "heading")?.message).toContain("no <h1> or <title>");
  });

  test("ignoring Accept: text/markdown fails accept", async () => {
    const handler = site();
    const report = await check(
      "https://acme.test/pricing",
      via((request) => {
        const headers = new Headers(request.headers);
        headers.set("accept", "text/html");
        return handler(new Request(request.url, { headers }));
      })
    );
    expect(status(report, "accept")).toBe("fail");
    expect(status(report, "markdown")).toBe("pass");
  });

  test("HTML without Vary: Accept fails vary", async () => {
    const handler = site();
    const report = await check(
      "https://acme.test/pricing",
      via(async (request) => {
        const response = await handler(request);
        if (!response.headers.get("content-type")?.startsWith("text/html")) return response;
        const headers = new Headers(response.headers);
        headers.set("vary", "User-Agent");
        return new Response(response.body, { status: response.status, headers });
      })
    );
    expect(status(report, "vary")).toBe("fail");
  });

  test("missing discovery signals and agent detection only warn", async () => {
    const report = await check(
      "https://acme.test/pricing",
      via(site({ agents: false, linkHeader: false, llms: false }))
    );
    expect(status(report, "agent")).toBe("warn");
    expect(status(report, "alternate")).toBe("warn");
    expect(status(report, "llms.txt")).toBe("warn");
    expect(report.ok).toBe(true);
  });

  test("a twin without a canonical link warns", async () => {
    const handler = site();
    const report = await check(
      "https://acme.test/pricing",
      via(async (request) => {
        const response = await handler(request);
        if (!new URL(request.url).pathname.endsWith(".md")) return response;
        const headers = new Headers(response.headers);
        headers.delete("link");
        return new Response(response.body, { status: response.status, headers });
      })
    );
    expect(status(report, "canonical")).toBe("warn");
    expect(status(report, "markdown")).toBe("pass");
  });

  test("a markdown heading that differs from the page warns", async () => {
    const report = await check(
      "https://acme.test/pricing",
      via(site({ routes: { ...routes, "/pricing": "# Old pricing\n\nAnvils." } }))
    );
    expect(status(report, "heading")).toBe("warn");
  });

  test("a frontmatter title counts as the twin's heading", async () => {
    const report = await check(
      "https://acme.test/pricing",
      via(site({ routes: { ...routes, "/pricing": '---\ntitle: "Pricing"\n---\n\nAnvils cost $10.' } }))
    );
    expect(status(report, "heading")).toBe("pass");
  });

  test("a failing request fails its check instead of throwing", async () => {
    const report = await check("https://acme.test/pricing", {
      fetch: async () => {
        throw new Error("connection refused");
      },
    });
    expect(status(report, "html")).toBe("fail");
    expect(report.pages[0]?.checks.find((result) => result.name === "html")?.message).toContain("connection refused");
  });

  test("same-origin redirects are followed, cross-origin ones fail without sending headers there", async () => {
    const handler = site();
    const leaked: string[] = [];
    const report = await check("https://acme.test/pricing", {
      headers: { "x-vercel-protection-bypass": "secret" },
      fetch: async (input, init) => {
        const url = new URL(input);
        if (url.origin !== "https://acme.test") {
          leaked.push(new Headers(init.headers).get("x-vercel-protection-bypass") ?? "");
          return new Response("ok");
        }
        if (url.pathname === "/pricing.md") return new Response(null, { status: 301, headers: { Location: "/pricing-v2.md" } });
        if (url.pathname === "/pricing-v2.md") return handler(new Request("https://acme.test/pricing.md", init));
        if (url.pathname === "/llms.txt") return new Response(null, { status: 302, headers: { Location: "https://evil.test/llms.txt" } });
        return handler(new Request(input, init));
      },
    });
    expect(status(report, "markdown")).toBe("pass");
    expect(status(report, "llms.txt")).toBe("warn");
    expect(report.site.find((result) => result.name === "llms.txt")?.message).toContain("another origin");
    expect(leaked).toEqual([]);
  });

  test("redirect loops stop after five hops and 300 responses are not followed", async () => {
    const handler = site();
    let hops = 0;
    const report = await check("https://acme.test/pricing", {
      fetch: async (input, init) => {
        const url = new URL(input);
        if (url.pathname.endsWith(".md")) hops++;
        if (url.pathname.endsWith(".md")) return new Response(null, { status: 302, headers: { Location: `/loop${Math.random()}.md` } });
        if (url.pathname === "/llms.txt") return new Response("# Choices", { status: 300, headers: { Location: "/elsewhere.txt" } });
        return handler(new Request(input, init));
      },
    });
    expect(report.pages[0]?.checks.find((result) => result.name === "markdown")?.message).toContain("more than 5 redirects");
    expect(hops).toBe(6);
    expect(report.site.find((result) => result.name === "llms.txt")?.message).toContain("300");
  });

  test("paths: llms without an llms.txt fails", async () => {
    const report = await check("https://acme.test", { paths: "llms", ...via(site({ llms: false })) });
    expect(report.ok).toBe(false);
    expect(status(report, "paths")).toBe("fail");
  });

  test("an invalid URL rejects", async () => {
    await expect(check("not a url")).rejects.toThrow("invalid URL");
  });
});

describe("agentside check CLI", () => {
  const good = Bun.serve({ port: 0, fetch: site() });
  const broken = Bun.serve({ port: 0, fetch: () => new Response("<!doctype html><h1>hi</h1>", { headers: { "Content-Type": "text/html" } }) });
  afterAll(() => {
    void good.stop(true);
    void broken.stop(true);
  });

  async function run(args: string[]) {
    const out: string[] = [];
    const spy = spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    try {
      return { code: await main(args), output: out.join("") };
    } finally {
      spy.mockRestore();
    }
  }

  test("rejects extra arguments with the usage exit code", async () => {
    const spy = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await main(["check", `${good.url.origin}/pricing`, `${broken.url.origin}/pricing`])).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("exits 0 on a working site and 1 on a broken one", async () => {
    const ok = await run(["check", `${good.url.origin}/pricing`, "--json"]);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.output).ok).toBe(true);
    const bad = await run(["check", `${broken.url.origin}/pricing`]);
    expect(bad.code).toBe(1);
    expect(bad.output).toContain("✗ markdown");
  });
});
