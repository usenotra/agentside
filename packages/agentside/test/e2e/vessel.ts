import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BROWSER, CLAUDE_CODE, EFFECT, freePort, packAgentside, run, type Running, startServer, stop } from "./harness.js";

const VESSEL = process.env.VESSEL_VERSION ?? "0.2.0-alpha.18";

let temporary = "";
let app = "";

const inApp = (command: string, ...args: string[]) => run(command, args, { cwd: app });

async function start(...args: string[]) {
  const [port, inner] = [await freePort(), await freePort()];
  const target = `http://127.0.0.1:${inner}`;
  const child = await startServer(["node", "server.mjs", ...args], {
    cwd: app,
    env: { PORT: String(port), VESSEL_TARGET: target },
    ready: `${target}/pricing`,
  });
  return { child, origin: `http://127.0.0.1:${port}` };
}

beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "agentside-vessel-"));
  app = join(temporary, "app");
  const tarball = join(temporary, "agentside.tgz");
  await Promise.all([
    run("npx", ["-y", `create-vessel-app@${VESSEL}`, "app"], { cwd: temporary }),
    packAgentside(tarball),
  ]);
  await rm(join(app, "app"), { recursive: true });
  await cp(join(import.meta.dir, "vessel-app"), app, { recursive: true });
  await inApp("npm", "install", "--no-audit", "--no-fund", "--ignore-scripts", tarball, `effect@${EFFECT}`);
  await inApp("npm", "run", "build");
}, 120_000);

afterAll(() => rm(temporary, { recursive: true, force: true }));

describe.each([
  ["production on Blood", ["start"]],
  ["production on Node", ["start", "--engine", "node"]],
  ["development", ["dev", "--no-open"]],
])("%s", (_name, args) => {
  let origin = "";
  let child: Running;

  beforeAll(async () => {
    ({ child, origin } = await start(...args));
  }, 30_000);

  afterAll(async () => {
    await stop(child);
  });

  const get = (path: string, headers: Record<string, string> = BROWSER, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, { redirect: "manual", ...init, headers });

  test("browsers get the page, with a Link to its twin", async () => {
    const response = await get("/pricing");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toStartWith("text/html");
    expect(response.headers.get("link")).toContain('</pricing.md>; rel="alternate"; type="text/markdown"');
    expect(response.headers.get("vary")).toBe("Accept, Accept-Encoding, User-Agent");
    expect(await response.text()).toContain("<h1>Pricing</h1>");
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

  test("a dynamic route's .md URL reaches its twin, not the [slug] page", async () => {
    const response = await get("/blog/hello.md");
    expect(response.headers.get("content-type")).toStartWith("text/markdown");
    expect((await response.text()).trim()).toBe("# Post hello\n\nWritten for people.");
  });

  test("hand-written twins and llms.txt are served", async () => {
    expect(await (await get("/index.md")).text()).toBe("# Acme\n\nHand-written for agents.");
    const llms = await (await get("/llms.txt")).text();
    expect(llms).toContain("https://acme.dev/pricing.md");
    expect(llms).toContain("https://acme.dev/blog/hello.md");
  });

  test("404s and redirects keep their status", async () => {
    expect((await get("/blog/missing")).status).toBe(404);
    expect((await get("/blog/missing.md")).status).toBe(404);
    const moved = await get("/blog/old");
    expect([moved.status, moved.headers.get("location")]).toEqual([308, "/blog/hello"]);
  });

  test("client navigation data and browser assets pass through", async () => {
    const data = await get("/pricing", { accept: "application/vnd.vessel+json" });
    expect(data.headers.get("content-type")).toStartWith("application/json");
    const script = /src="(\/_bless\/[^"]+\.js)"/.exec(await (await get("/pricing")).text())?.[1];
    expect(script).toBeDefined();
    const asset = await get(script as string);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toStartWith("text/javascript");
  });

  test("form actions pass the same-origin check through the proxy", async () => {
    const submit = (from: string) =>
      get("/contact", { ...BROWSER, origin: from, "content-type": "application/x-www-form-urlencoded" }, { method: "POST", body: "plan=pro" });
    const accepted = await submit(origin);
    expect([accepted.status, accepted.headers.get("location")]).toEqual([303, "/pricing?plan=pro"]);
    expect((await submit("https://evil.example")).status).toBe(403);
  });

  test("API routes get the body and the public host, and keep both cookies", async () => {
    const response = await get("/api/echo", {}, { method: "POST", body: "x".repeat(300_000) });
    expect(await response.text()).toBe("300000");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await (await get("/api/echo?q=1")).json()).toEqual({ url: `${origin}/api/echo?q=1` });
  });

  test("streamed pages arrive before the slow part is ready", async () => {
    const started = performance.now();
    const first = await new Promise<{ at: number; text: string }>((resolve, reject) => {
      let text = "";
      let at = 0;
      httpRequest(`${origin}/live`, { headers: BROWSER }, (message) => {
        message.on("data", (chunk) => {
          at ||= performance.now() - started;
          text += chunk;
        });
        message.on("end", () => resolve({ at, text }));
      })
        .on("error", reject)
        .end();
    });
    expect(first.at).toBeLessThan(500);
    expect(performance.now() - started).toBeGreaterThan(600);
    expect(first.text).toContain("waiting");
    expect(first.text).toContain("arrived");
  });

  test("SIGTERM stops both servers", async () => {
    expect(await stop(child)).toBe(0);
    expect(await get("/pricing").then(() => "up", () => "down")).toBe("down");
  });
});

test("a taken port stops the server without leaving Vessel running", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, resolve));
  const { port } = blocker.address() as AddressInfo;
  const inner = await freePort();
  const child = Bun.spawn(["node", "server.mjs", "start"], {
    cwd: app,
    env: { ...process.env, PORT: String(port), VESSEL_TARGET: `http://127.0.0.1:${inner}` },
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await child.exited).not.toBe(0);
  await Bun.sleep(1500);
  const left = await fetch(`http://127.0.0.1:${inner}/pricing`).then(() => "running", () => "stopped");
  await new Promise((resolve) => blocker.close(resolve));
  expect(left).toBe("stopped");
}, 15_000);

test("a static export converts twice without breaking the next export", async () => {
  await rm(join(app, "app", "contact"), { recursive: true });
  await rm(join(app, "app", "live"), { recursive: true });
  await rm(join(app, "app", "api"), { recursive: true });
  for (let round = 0; round < 2; round++) {
    await inApp("npm", "run", "export");
    await inApp("node", "scripts/agentside.mjs");
  }
  expect(await readFile(join(app, "site", "pricing.md"), "utf8")).toContain("| Pro | $20 |");
  expect(await readFile(join(app, "site", "blog", "hello.md"), "utf8")).toContain("# Post hello");
  expect(await readFile(join(app, "site", "llms.txt"), "utf8")).toContain("https://acme.dev/blog/hello.md");
}, 60_000);
