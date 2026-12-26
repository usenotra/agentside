import { afterEach, describe, expect, test } from "bun:test";
import { createServer, request as httpRequest, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { gzipSync, gunzipSync } from "node:zlib";

import { agentside, fromHtml, type AgentsideConfig } from "../src/index.js";
import { proxy } from "../src/node.js";

const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const CLAUDE_CODE = "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)";
const PAGE = "<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Anvils cost $20.</p></main></body></html>";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    })
  );
});

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const routes: AgentsideConfig["routes"] = {
  "/pricing": "# Pricing twin",
  "/broken": () => {
    throw new Error("CMS down");
  },
};

async function start(app: RequestListener, config: Partial<AgentsideConfig> = {}, onError?: (error: unknown) => void) {
  const target = `http://127.0.0.1:${await listen(app)}`;
  const twins = agentside({ routes, ...config });
  return listen(proxy(twins, onError ? { target, onError } : { target }));
}

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

function send(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const outgoing = httpRequest(
      { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers ?? {}, agent: false },
      (message) => {
        const chunks: Buffer[] = [];
        message.on("data", (chunk) => chunks.push(chunk));
        message.on("error", reject);
        message.on("end", () => resolve({ status: message.statusCode ?? 0, headers: message.headers, body: Buffer.concat(chunks) }));
      }
    );
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

function raw(port: number, payload: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(payload));
    let received = "";
    socket.on("data", (chunk) => (received += chunk));
    socket.on("end", () => resolve(received));
    socket.on("error", reject);
  });
}

const html: RequestListener = (_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html", Vary: "Accept, Accept-Encoding" });
  response.end(PAGE);
};

describe("negotiation", () => {
  test("agents, Accept and .md URLs get the twin without reaching the app", async () => {
    let hits = 0;
    const port = await start((request, response) => {
      hits++;
      html(request, response);
    });
    const replies = await Promise.all([
      send(port, "/pricing.md"),
      send(port, "/pricing", { headers: { accept: "text/markdown" } }),
      send(port, "/pricing", { headers: { "user-agent": CLAUDE_CODE } }),
    ]);
    for (const reply of replies) {
      expect(reply.status).toBe(200);
      expect(reply.headers["content-type"]).toStartWith("text/markdown");
      expect(reply.body.toString()).toBe("# Pricing twin");
    }
    expect(hits).toBe(0);
  });

  test("browsers get the app's page with Link and Vary added", async () => {
    const port = await start(html);
    const reply = await send(port, "/pricing", { headers: { accept: BROWSER_ACCEPT } });
    expect(reply.body.toString()).toBe(PAGE);
    expect(reply.headers.link).toBe('</pricing.md>; rel="alternate"; type="text/markdown"');
    expect(reply.headers.vary).toBe("Accept, Accept-Encoding, User-Agent");
  });

  test("a failing twin falls back to the page and asks the app for HTML", async () => {
    let accept: string | undefined;
    const port = await start((request, response) => {
      accept = request.headers.accept;
      html(request, response);
    });
    const reply = await send(port, "/broken", { headers: { accept: "text/markdown" } });
    expect(reply.body.toString()).toBe(PAGE);
    expect(accept).toBe("text/html");
  });

  test("fromHtml converts the app's own pages", async () => {
    const upstream = await listen(html);
    const target = `http://127.0.0.1:${upstream}`;
    const twins = agentside({
      siteUrl: "https://acme.dev",
      routes: { "/[...path]": fromHtml({ origins: [target], url: ({ path }) => `${target}${path}` }) },
    });
    const port = await listen(proxy(twins, { target }));
    const reply = await send(port, "/pricing.md");
    expect(reply.body.toString().trim()).toBe("# Pricing\n\nAnvils cost $20.");
    expect(reply.headers.link).toBe('<https://acme.dev/pricing>; rel="canonical"');
  });
});

describe("pass through", () => {
  test("keeps the method, raw path, host, body and repeated cookies", async () => {
    const port = await start((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, { "Set-Cookie": ["a=1", "b=2"] });
        response.end(`${request.method} ${request.url} ${request.headers.host} ${Buffer.concat(chunks)}`);
      });
    });
    const reply = await send(port, "/a%20b/%E2%9C%93?x=1&x=2", { method: "POST", body: "x=1", headers: { host: "acme.dev" } });
    expect(reply.status).toBe(201);
    expect(reply.body.toString()).toBe("POST /a%20b/%E2%9C%93?x=1&x=2 acme.dev x=1");
    expect(reply.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
  });

  test("repeated cookies survive on pages with a twin", async () => {
    const port = await start((_request, response) => {
      response.setHeader("Set-Cookie", ["a=1", "b=2"]);
      response.end(PAGE);
    });
    expect((await send(port, "/pricing", { headers: { accept: BROWSER_ACCEPT } })).headers["set-cookie"]).toEqual(["a=1", "b=2"]);
  });

  test("compressed responses stay compressed", async () => {
    const zipped = gzipSync(PAGE);
    const port = await start((_request, response) => {
      response.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": zipped.length });
      response.end(zipped);
    });
    const reply = await send(port, "/pricing", { headers: { accept: BROWSER_ACCEPT, "accept-encoding": "gzip" } });
    expect(reply.headers["content-encoding"]).toBe("gzip");
    expect(reply.headers["content-length"]).toBe(String(zipped.length));
    expect(gunzipSync(reply.body).toString()).toBe(PAGE);
  });

  test("HEAD, 304 and redirects have no body and keep their headers", async () => {
    const port = await start((request, response) => {
      if (request.url === "/old") response.writeHead(308, { Location: "/pricing" }).end();
      else if (request.headers["if-none-match"]) response.writeHead(304, { ETag: '"1"' }).end();
      else response.writeHead(200, { "Content-Length": PAGE.length }).end();
    });
    const head = await send(port, "/pricing", { method: "HEAD", headers: { accept: BROWSER_ACCEPT } });
    expect([head.status, head.headers["content-length"], head.body.length]).toEqual([200, String(PAGE.length), 0]);
    const cached = await send(port, "/pricing", { headers: { accept: BROWSER_ACCEPT, "if-none-match": '"1"' } });
    expect([cached.status, cached.headers.etag]).toEqual([304, '"1"']);
    const moved = await send(port, "/old");
    expect([moved.status, moved.headers.location]).toEqual([308, "/pricing"]);
  });

  test("streams reach the client before the app has finished", async () => {
    let finish = () => {};
    const port = await start((_request, response) => {
      response.write("first");
      finish = () => response.end("second");
    });
    const received = await new Promise<string[]>((resolve, reject) => {
      const chunks: string[] = [];
      httpRequest({ host: "127.0.0.1", port, path: "/pricing", headers: { accept: BROWSER_ACCEPT }, agent: false }, (message) => {
        message.on("data", (chunk) => {
          chunks.push(String(chunk));
          if (chunks.length === 1) finish();
        });
        message.on("end", () => resolve(chunks));
      })
        .on("error", reject)
        .end();
    });
    expect(received).toEqual(["first", "second"]);
  });

  test("a client that disconnects cancels the app's request", async () => {
    let cancelled = () => {};
    const closed = new Promise<void>((resolve) => (cancelled = resolve));
    const port = await start((_request, response) => {
      response.on("close", cancelled);
      response.write("first");
    });
    const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/pricing", headers: { accept: BROWSER_ACCEPT }, agent: false }, (message) => {
      message.on("error", () => {});
      message.once("data", () => outgoing.destroy());
    });
    outgoing.on("error", () => {});
    outgoing.end();
    await closed;
  });
});

describe("failures", () => {
  test("an unreachable app is a 502, while twins keep working", async () => {
    const errors: unknown[] = [];
    const closed = await listen(html);
    const server = servers.pop() as Server;
    await new Promise((resolve) => server.close(resolve));
    const port = await listen(proxy(agentside({ routes }), { target: `http://127.0.0.1:${closed}`, onError: (error) => errors.push(error) }));
    expect((await send(port, "/other")).status).toBe(502);
    expect(errors).toHaveLength(1);
    expect((await send(port, "/pricing.md")).body.toString()).toBe("# Pricing twin");
  });

  test("a double slash path is never read as another host", async () => {
    let seen: string | undefined;
    const port = await start((request, response) => {
      seen = request.url;
      response.end("app");
    });
    const reply = await raw(port, "GET //evil.example/pricing HTTP/1.1\r\nHost: acme.dev\r\nConnection: close\r\n\r\n");
    expect(reply).toEndWith("app");
    expect(seen).toBe("//evil.example/pricing");
  });

  test("hop-by-hop headers are not forwarded", async () => {
    let seen: IncomingMessage["headers"] = {};
    const port = await start((request, response) => {
      seen = request.headers;
      response.end();
    });
    await raw(port, "GET /x HTTP/1.1\r\nHost: acme.dev\r\nX-Secret: 1\r\nTE: trailers\r\nX-Kept: 1\r\nConnection: close, x-secret, te\r\n\r\n");
    expect(seen["x-secret"]).toBeUndefined();
    expect(seen.te).toBeUndefined();
    expect(seen["x-kept"]).toBe("1");
  });

  test("rejects targets it can't proxy to", () => {
    for (const target of ["https://acme.dev", "http://127.0.0.1:3001/app", "http://user@127.0.0.1:3001"]) {
      expect(() => proxy(agentside({ routes }), { target })).toThrow("proxy() needs a target");
    }
  });
});
