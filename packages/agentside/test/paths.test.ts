import { describe, expect, test } from "bun:test";

import { agentside, type AgentsideConfig } from "../src/index.js";
import { plainPath } from "../src/text.js";

const next = async () => new Response("next");

async function body(config: AgentsideConfig, path: string) {
  return (await agentside(config).handle(new Request(`https://example.com${path}`), next)).text();
}

describe("path normalization", () => {
  test("plainPath decodes, collapses slashes and resolves dot segments", () => {
    for (const [path, plain] of [
      ["/docs/setup", "/docs/setup"],
      ["/", "/"],
      ["/docs%2Fsetup", "/docs/setup"],
      ["/%64ocs/setup", "/docs/setup"],
      ["//docs//setup", "/docs/setup"],
      ["/a%2F..%2Fdocs/setup", "/docs/setup"],
      ["/docs%5Csetup", "/docs/setup"],
      ["/caf%C3%A9", "/café"],
      ["/50%", "/50%"],
    ] as const) {
      expect(plainPath(path)).toBe(plain);
    }
  });

  test("skip covers every spelling of a prefix", async () => {
    const config = { routes: { "/[...path]": ({ params }) => `# ${params.path}` }, skip: ["/admin"] } satisfies AgentsideConfig;
    for (const path of ["/admin.md", "/admin/x.md", "/admin%2Fx.md", "/%61dmin/x.md", "//admin/x.md", "/a%2F..%2Fadmin/x.md", "/admin%5Cx.md"]) {
      expect(await body(config, path)).toBe("next");
    }
    for (const path of ["/administrators.md", "/docs/admin.md"]) expect(await body(config, path)).toStartWith("# ");
  });

  test("reserved prefixes cover encoded spellings", async () => {
    const config = { routes: { "/[...path]": "# Page" } };
    const agent = { "user-agent": "OAI-SearchBot/1.3" };
    for (const path of ["/api/x", "/api%2Fx", "/%61pi/x", "/_next%2Fx"]) {
      const response = await agentside(config).handle(new Request(`https://example.com${path}`, { headers: agent }), next);
      expect(await response.text()).toBe("next");
    }
  });
});

describe("route params", () => {
  const routes = {
    "/docs/[slug]": ({ params }) => `slug ${params.slug}`,
    "/[lang]/posts/[slug]": ({ params }) => `${params.lang} ${params.slug}`,
    "/files/[...path]": ({ params }) => `path ${params.path}`,
  } satisfies AgentsideConfig["routes"];

  test("values are decoded", async () => {
    expect(await body({ routes }, "/docs/caf%C3%A9%20au%20lait.md")).toBe("slug café au lait");
    expect(await body({ routes }, "/docs/v1..2.md")).toBe("slug v1..2");
    expect(await body({ routes }, "/files/a/b%20c.md")).toBe("path a/b c");
    expect(await body({ routes }, "/files/a%2Fb.md")).toBe("path a/b");
  });

  test("a single segment never decodes to several", async () => {
    for (const path of ["/docs/a%2Fb.md", "/docs/a%2F..%2Fb.md", "/docs/a%5Cb.md", "/de/posts/a%2Fb.md", "/d%2Fe/posts/a.md"]) {
      expect(await body({ routes }, path)).toBe("next");
    }
  });

  test("a rest param never contains encoded dot segments", async () => {
    for (const path of ["/files/a/..%2Fb.md", "/files/..%2F..%2Fb.md", "/files/a%5C..%5Cb.md"]) {
      expect(await body({ routes }, path)).toBe("next");
    }
  });
});
