import { afterAll, describe, expect, test } from "bun:test";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import { Agentside, layerFetch } from "../src/effect.js";
import { agentside, remote, type RemoteSource } from "../src/index.js";

const other = Bun.serve({ port: 0, fetch: () => new Response("# Other") });
const cms = Bun.serve({
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/moved") return new Response(null, { status: 302, headers: { Location: "/page" } });
    if (pathname === "/loop") return new Response(null, { status: 302, headers: { Location: "/loop" } });
    if (pathname === "/away") return Response.redirect(`http://localhost:${other.port}/page`, 302);
    return new Response(`# Page ${request.headers.get("authorization") ?? ""}`.trim());
  },
});
const at = (path: string) => `http://localhost:${cms.port}${path}`;

afterAll(() => {
  cms.stop(true);
  other.stop(true);
});

async function load(source: RemoteSource) {
  const errors: unknown[] = [];
  const twins = agentside({ routes: { "/r": source }, retries: 0, onError: (error) => errors.push(error) });
  const response = await twins.serve(new Request("https://example.com/r.md"));
  return { status: response.status, body: await response.text(), errors };
}

describe("remote() redirects", () => {
  test("a redirect on the same origin is followed with the same headers", async () => {
    expect(await load(remote(at("/moved"), { headers: { authorization: "Bearer t" } }))).toMatchObject({ status: 200, body: "# Page Bearer t" });
  });

  test("a redirect to another origin is only followed when it is listed in origins", async () => {
    const blocked = await load(remote(at("/away")));
    expect(blocked.status).toBe(503);
    expect(blocked.errors).toHaveLength(1);
    expect(blocked.errors[0]).toMatchObject({ _tag: "RemoteFailed" });
    expect(await load(remote(at("/away"), { origins: [`http://localhost:${other.port}`] }))).toMatchObject({ status: 200, body: "# Other" });
  });

  test("an upgrade to https is followed, along with later redirects on that host", async () => {
    const hops: Record<string, string> = { "http://cms.test/a": "https://cms.test/a", "https://cms.test/a": "https://cms.test/b" };
    const seen: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push(url);
      return hops[url] ? new Response(null, { status: 301, headers: { Location: hops[url] } }) : new Response("# Secure");
    }) as typeof globalThis.fetch;
    const program = Effect.gen(function* () {
      const twins = yield* Agentside;
      return yield* twins.serve("/r", new Request("https://example.com/r.md"), null);
    }).pipe(Effect.provide(layerFetch({ routes: { "/r": remote("http://cms.test/a") } })), Effect.provideService(FetchHttpClient.Fetch, fetch));
    expect((await Effect.runPromise(program)).body).toBe("# Secure");
    expect(seen).toEqual(["http://cms.test/a", "https://cms.test/a", "https://cms.test/b"]);
  });

  test("a redirect loop fails", async () => {
    expect((await load(remote(at("/loop")))).status).toBe(503);
  });
});
