import { Agent, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { Agentside } from "./index.js";
import type { ProxyOptions } from "./types.js";

export type { ProxyOptions } from "./types.js";

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "te", "trailer", "upgrade", "expect"]);
const RESPONSE_HOP_BY_HOP = new Set([...HOP_BY_HOP, "transfer-encoding"]);
const NEGOTIATED = new Set(["GET", "HEAD"]);
const BODILESS = new Set([204, 205, 304]);

function forwardedPairs(message: IncomingMessage, dropped: ReadonlySet<string>) {
  const listed = (message.headers.connection ?? "").toLowerCase().split(",").map((token) => token.trim());
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < message.rawHeaders.length; i += 2) {
    const name = message.rawHeaders[i] as string;
    const key = name.toLowerCase();
    if (!dropped.has(key) && (key === "transfer-encoding" || key === "content-length" || !listed.includes(key))) {
      pairs.push([name, message.rawHeaders[i + 1] as string]);
    }
  }
  return pairs;
}

function outgoingHeaders(pairs: readonly (readonly [string, string])[]) {
  const headers: Record<string, string | string[]> = Object.create(null);
  for (const [name, value] of pairs) {
    const key = name.toLowerCase();
    const existing = headers[key];
    headers[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return headers;
}

function toRequest(incoming: IncomingMessage) {
  const target = incoming.url ?? "";
  if (!target.startsWith("/")) return null;
  try {
    const headers = new Headers();
    for (const [name, value] of forwardedPairs(incoming, HOP_BY_HOP)) headers.append(name, value);
    return new Request(`http://${incoming.headers.host ?? "localhost"}${target}`, { method: incoming.method ?? "GET", headers });
  } catch {
    return null;
  }
}

function sendText(response: ServerResponse, status: number, text: string) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`${text}\n`);
}

export function proxy(twins: Pick<Agentside, "handle">, options: ProxyOptions) {
  const target = new URL(options.target);
  if (target.protocol !== "http:" || target.pathname !== "/" || target.search !== "" || target.username !== "") {
    throw new Error("agentside: proxy() needs a target such as http://127.0.0.1:3001, without a path or credentials");
  }
  const agent = new Agent({ keepAlive: true });
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  const port = target.port || 80;

  const open = (incoming: IncomingMessage, response: ServerResponse, accept?: string | null) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const hasBody = incoming.headers["transfer-encoding"] !== undefined || Number(incoming.headers["content-length"] ?? 0) > 0;
      const reusable = !hasBody && NEGOTIATED.has(incoming.method ?? "GET");
      const headers = outgoingHeaders(forwardedPairs(incoming, HOP_BY_HOP));
      if (accept) headers.accept = accept;
      const attempt = (retry: boolean) => {
        const outgoing = httpRequest({
          hostname,
          port,
          method: incoming.method ?? "GET",
          path: incoming.url ?? "/",
          headers,
          agent: reusable ? agent : false,
        });
        const abort = () => outgoing.destroy();
        response.once("close", abort);
        outgoing.once("response", (message) => {
          message.once("close", () => response.off("close", abort));
          resolve(message);
        });
        outgoing.on("error", (error: NodeJS.ErrnoException) => {
          response.off("close", abort);
          if (retry && outgoing.reusedSocket && error.code === "ECONNRESET" && !response.destroyed) attempt(false);
          else reject(error);
        });
        if (hasBody) incoming.pipe(outgoing);
        else outgoing.end();
      };
      attempt(reusable);
    });

  const passThrough = async (incoming: IncomingMessage, response: ServerResponse) => {
    const message = await open(incoming, response);
    response.writeHead(message.statusCode ?? 502, outgoingHeaders(forwardedPairs(message, RESPONSE_HOP_BY_HOP)));
    await pipeline(message, response);
  };

  const respond = async (incoming: IncomingMessage, response: ServerResponse) => {
    const request = NEGOTIATED.has(incoming.method ?? "GET") ? toRequest(incoming) : null;
    if (!request) return passThrough(incoming, response);

    const result = await twins.handle(request, async () => {
      const message = await open(incoming, response, request.headers.get("accept"));
      const status = message.statusCode ?? 502;
      const headers = new Headers();
      for (const [name, value] of forwardedPairs(message, RESPONSE_HOP_BY_HOP)) headers.append(name, value);
      if (incoming.method === "HEAD" || BODILESS.has(status)) {
        message.resume();
        return new Response(null, { status, headers });
      }
      return new Response(Readable.toWeb(message) as unknown as ReadableStream, { status, headers });
    });

    response.writeHead(result.status, outgoingHeaders([...result.headers]));
    if (!result.body || incoming.method === "HEAD") {
      response.end();
      return;
    }
    await pipeline(Readable.fromWeb(result.body as unknown as Parameters<typeof Readable.fromWeb>[0]), response);
  };

  return (incoming: IncomingMessage, response: ServerResponse): void => {
    respond(incoming, response).catch((error) => {
      if (response.destroyed) return;
      options.onError?.(error);
      sendText(response, 502, "Bad Gateway");
    });
  };
}
