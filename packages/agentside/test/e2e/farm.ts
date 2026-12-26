import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BROWSER, CLAUDE_CODE, EFFECT, freePort, packAgentside, run, type Running, startServer, stop } from "./harness.js";

const FARM = process.env.FARM_VERSION ?? "0.2.18";

let temporary = "";
let app = "";

const inApp = (command: string, ...args: string[]) => run(command, args, { cwd: app });

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "agentside-farm-"));
  app = join(temporary, "app");
  const tarball = join(temporary, "agentside.tgz");
  await Promise.all([
    run("npx", ["-y", `@farm.js/create-app@${FARM}`, "app", "--template", "basic", "--skip-install"], { cwd: temporary }),
    packAgentside(tarball),
  ]);
  await cp(join(import.meta.dir, "farm-app"), app, { recursive: true });
  await inApp("npm", "install", "--no-audit", "--no-fund", "--ignore-scripts", tarball, `effect@${EFFECT}`);
  await inApp("npm", "run", "build");
}, 120_000);

afterAll(() => rm(temporary, { recursive: true, force: true }));

describe.each([
  ["production", (_port: number) => ["node", ".farm/.output/server/index.mjs"]],
  ["development", (port: number) => ["node", "node_modules/.bin/farm", "dev", "--port", String(port)]],
])("%s", (mode, command) => {
  let origin = "";
  let child: Running;

  beforeAll(async () => {
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    child = await startServer(command(port), { cwd: app, env: { PORT: String(port) }, ready: `${origin}/about` });
  }, 30_000);

  afterAll(async () => {
    await stop(child);
  });

  const get = (path: string, headers: Record<string, string> = BROWSER, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, { redirect: "manual", ...init, headers });

  test("browsers get the page, with Vary for both representations", async () => {
    const response = await get("/pricing");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("text/html");
    expect(response.headers.get("vary")).toStartWith("Accept, User-Agent");
    const html = await response.text();
    expect(html).toContain("interactive table");
    expect(html).toContain('type="text/markdown"');
  });

  test("agents get markdown converted from the rendered page", async () => {
    const responses = await Promise.all([
      get("/pricing.md"),
      get("/pricing", { accept: "text/markdown" }),
      get("/pricing", { "user-agent": CLAUDE_CODE }),
    ]);
    for (const response of responses) {
      expect(response.headers.get("content-type")).toStartWith("text/markdown");
      expect(response.headers.get("link")).toContain('<https://acme.dev/pricing>; rel="canonical"');
      expect((await response.text()).trim()).toBe("# Pricing\n\n| Plan | Price |\n| --- | --- |\n| Pro | $20 |");
    }
  });

  test("hand-written twins and llms.txt replace Farm's own", async () => {
    expect(await (await get("/index.md")).text()).toBe("# Acme\n\nAcme sends invoices your customers actually pay.");
    expect(await (await get("/llms.txt")).text()).toContain("https://acme.dev/blog/hello.md");
  });

  test("404s keep their status, and redirects apply to browsers", async () => {
    expect((await get("/blog/missing")).status).toBe(404);
    expect((await get("/blog/missing.md")).status).toBe(404);
    const moved = await get("/old");
    expect([moved.status, moved.headers.get("location")]).toEqual([307, "/pricing"]);
  });

  test("skipped paths keep Farm's own markdown", async () => {
    const response = await get("/account.md");
    expect(response.headers.get("content-type")).toStartWith("text/markdown");
    expect(response.headers.get("x-agentside-variant")).toBeNull();
    expect(await response.text()).toContain("# Account");
  });

  test("API routes get the body", async () => {
    const response = await get("/api/echo", {}, { method: "POST", body: "x".repeat(300_000) });
    expect(await response.text()).toBe("300000");
  });

  test.if(mode === "development")("client navigation gets its page data", async () => {
    const response = await get("/__farm/page-data?path=/pricing", { accept: "application/x-farm-deferred+json, application/json" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("json");
  });

  test.if(mode === "production")("an excluded page stays prerendered", async () => {
    const response = await get("/about", { "user-agent": CLAUDE_CODE });
    expect(response.headers.get("content-type")).toStartWith("text/html");
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    expect((await get("/pricing")).headers.get("cache-control")).toBe("private, no-store");
  });
});
