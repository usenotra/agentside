import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { vercelRoutes, writeNetlifyEdgeFunction } from "../src/build.js";
import { agentside, type AgentsideConfig } from "../src/index.js";

type Redirect = (url: URL) => Promise<string | null>;
type EdgeHandler = (request: Request, context: { next: () => Promise<Response> }) => Promise<Response | undefined>;

const ORIGIN = "https://example.com";
const FRAGMENTS = ["/", "\\", "%2F", "%5C", "%09", "\t", "..", "%2e%2e", "@", "pricing", "other.com"];
const ENDINGS = ["/.md", "//.md", "/index.md", "//index.md"];
const MAX_FRAGMENTS = 3;
const LISTED = ["/", "/pricing"];

function unusualUrls() {
  let prefixes = [""];
  const all = [...prefixes];
  for (let length = 0; length < MAX_FRAGMENTS; length++) {
    prefixes = prefixes.flatMap((prefix) => FRAGMENTS.map((fragment) => prefix + fragment));
    all.push(...prefixes);
  }
  const hrefs = all.flatMap((prefix) => ENDINGS.map((ending) => new URL(`${ORIGIN}/${prefix}${ending}`).href));
  return [...new Set(hrefs)].map((href) => new URL(href));
}

const urls = unusualUrls();
const next = async () => new Response("<h1>Page</h1>", { headers: { "Content-Type": "text/html" } });

async function check(redirect: Redirect) {
  const offsite: string[] = [];
  let redirects = 0;
  for (const url of urls) {
    const location = await redirect(url);
    if (location === null) continue;
    redirects++;
    if (URL.parse(location, url)?.origin !== ORIGIN) offsite.push(`${url.href} -> ${location}`);
  }
  expect(redirects).toBeGreaterThan(0);
  expect(offsite).toEqual([]);
}

function handleRedirect(routes: AgentsideConfig["routes"], extra: Record<string, unknown> = {}): Redirect {
  const site = agentside({ routes, siteUrl: ORIGIN });
  return async (url) => (await site.handle(Object.assign(new Request(url), extra), next)).headers.get("location");
}

function vercelRedirect(paths?: readonly string[]): Redirect {
  const { routes } = vercelRoutes(paths);
  return async ({ pathname }) => {
    const route = routes.find((candidate) => "status" in candidate && candidate.status === 308 && new RegExp(candidate.src).test(pathname));
    if (!route) return null;
    const location = new Headers(route.headers as Record<string, string>).get("location") ?? "";
    return pathname.replace(new RegExp(route.src), location);
  };
}

describe("redirects stay on the site", () => {
  test("the URLs include repeated leading slashes", () => {
    const hrefs = urls.map((url) => url.href);
    expect(hrefs).toContain(`${ORIGIN}//other.com/.md`);
    expect(hrefs).toContain(`${ORIGIN}//other.com/index.md`);
    expect(hrefs).toContain(`${ORIGIN}///other.com/.md`);
  });

  describe("handle", () => {
    const catchAll = { "/": "# Home", "/[...path]": "# Page" };
    const nested = { "/": "# Home", "/pricing": "# Pricing", "/[section]/[...path]": "# Page" };
    test("root catch-all route", () => check(handleRedirect(catchAll)));
    test("static and nested catch-all routes", () => check(handleRedirect(nested)));
    test("Next.js proxy", () => check(handleRedirect(catchAll, { sourcePage: "/proxy" })));
    test("Next.js middleware", () => check(handleRedirect(catchAll, { sourcePage: "/middleware" })));
  });

  describe("Netlify edge function", () => {
    let dir = "";
    const handlers = new Map<string, EdgeHandler>();
    const netlifyRedirect = (name: string): Redirect => async (url) =>
      (await handlers.get(name)!(new Request(url), { next }))?.headers.get("location") ?? null;

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "agentside-redirects-"));
      for (const [name, options] of [["all", {}], ["listed", { paths: LISTED }]] as const) {
        const file = await writeNetlifyEdgeFunction({ dir, name, ...options });
        handlers.set(name, ((await import(file)) as { default: EdgeHandler }).default);
      }
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    test("every page", () => check(netlifyRedirect("all")));
    test("listed pages", () => check(netlifyRedirect("listed")));
  });

  describe("Vercel routes", () => {
    test("every page", () => check(vercelRedirect()));
    test("listed pages", () => check(vercelRedirect(LISTED)));

    test("a raw backslash path never produces an off-site Location", () => {
      const { routes } = vercelRoutes();
      const redirects = routes.filter((route): route is typeof route & { status: number } => "status" in route && route.status === 308);
      for (const raw of ["/\\other.com/.md", "//\\other.com/.md", "/\\\\other.com/.md", "/\\other.com/index.md"]) {
        const route = redirects.find((candidate) => new RegExp(candidate.src).test(raw));
        if (!route) continue;
        const location = raw.replace(new RegExp(route.src), new Headers(route.headers as Record<string, string>).get("location") ?? "");
        expect(new URL(location, ORIGIN).origin).toBe(ORIGIN);
      }
    });
  });
});
