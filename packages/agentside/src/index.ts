import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import { createAgentDetector, createTwinDetector, detectAgent } from "./agents.js";
import { cacheControlFor, HTML_FETCH_HEADER, make, markdownResponse, queryFilter, type Served } from "./core.js";
export { TRACKING_PARAMS } from "./core.js";
import { llmsFullTxt, llmsTxt, markdownTitle } from "./llms.js";
import { negotiateFormat } from "./negotiate.js";
import { plainPath, staticRoutePaths, toMarkdownPath, toPagePath } from "./text.js";
import type { Agent, AgentsideConfig, PrerenderedPage, RemoteSource, RenderContext } from "./types.js";
import { VIEWER_CSP, viewerPage, wantsViewer } from "./viewer.js";

export { createAgentDetector, detectAgent, KNOWN_AGENTS, type AgentDetector } from "./agents.js";
export { InvalidConfig, NotFound, PrerenderFailed, RemoteFailed, RenderFailed, SourceTimeout, FileFailed, type ServeError } from "./errors.js";
export { fromHtml } from "./html-source.js";
export { negotiateFormat } from "./negotiate.js";
export { estimateTokens, normalizeUnicode, toMarkdownPath } from "./text.js";
export { viewerPage, wantsViewer, type ViewerPage } from "./viewer.js";
export type * from "./types.js";

const SERVABLE_METHODS = new Set(["GET", "HEAD"]);
const LLMS_CONCURRENCY = 16;
const LLMS_LINK = '</llms.txt>; rel="describedby"; type="text/plain"';
const NO_STORE = { "Cache-Control": "no-store" };
const RESERVED = ["/api", "/_next"];
const ASSET_EXTENSION =
  /\.(avif|bmp|css|csv|cjs|eot|gif|gz|ico|jpe?g|js|json|map|mjs|mp3|mp4|ogg|otf|pdf|png|rss|svg|tiff?|ttf|txt|wasm|wav|webm|webmanifest|webp|woff2?|xml|zip)$/i;
const CUSTOM_TYPE = /(^|,)\s*(application|text)\/(vnd\.|x-)/i;
const ACCEPTS_HTML = /(^|,)\s*(\*\/\*|text\/html)/i;

function requestHtml(request: Request) {
  if (ACCEPTS_HTML.test(request.headers.get("accept") ?? "*/*")) return;
  try {
    request.headers.set("accept", "text/html");
  } catch {}
}

export function remote(
  url: string | ((context: RenderContext) => string),
  options: { headers?: Record<string, string>; origins?: readonly string[] } = {}
): RemoteSource {
  return { _tag: "remote", url, ...options };
}

function setHeaders(response: Response, headers: { Link?: string; Vary: string }) {
  try {
    if (headers.Link) {
      const link = response.headers.get("Link");
      response.headers.set("Link", link ? `${link}, ${headers.Link}` : headers.Link);
    }
    const existing = response.headers.get("Vary");
    if (!existing) {
      response.headers.set("Vary", headers.Vary);
    } else {
      const tokens = existing.toLowerCase().split(",").map((token) => token.trim());
      if (tokens.includes("*")) return response;
      const missing = headers.Vary.split(", ").filter((token) => !tokens.includes(token.toLowerCase()));
      if (missing.length > 0) response.headers.set("Vary", `${existing}, ${missing.join(", ")}`);
    }
    return response;
  } catch {
    return setHeaders(new Response(response.body, response), headers);
  }
}

export function agentside(config: AgentsideConfig) {
  const service = Effect.runSync(
    make(config).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.catchTag("InvalidConfig", (error) => Effect.die(new Error(`agentside: ${error.message}`)))
    )
  );
  const skip = config.skip ?? [];
  const detect =
    config.agents === undefined ? detectAgent : config.agents === false ? () => null : createAgentDetector(config.agents).detect;
  const twinAgents = config.agents === false ? null : createTwinDetector(config.agents);

  const isUnderPrefix = (pathname: string) =>
    skip.some((prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
  const isReservedPath = (pathname: string) =>
    !pathname.endsWith(".md") &&
    (ASSET_EXTENSION.test(pathname) || RESERVED.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)));
  const isReserved = (pathname: string) => isReservedPath(pathname) || isReservedPath(plainPath(pathname));
  const linkParams = queryFilter(config);
  const linkSearch = (url: URL) => {
    const search = linkParams(url.searchParams).toString();
    return search ? `?${search}` : "";
  };
  const isSkipped = (pathname: string) => {
    if (skip.length === 0) return false;
    const plain = plainPath(pathname);
    return [pathname, plain].some((path) => isUnderPrefix(path) || isUnderPrefix(toPagePath(path)));
  };
  const llms = config.llms || null;
  const origin = (request: Request, url?: URL) => (config.siteUrl ?? (url ?? new URL(request.url)).origin).replace(/\/+$/, "");

  // Next.js rejects a relative Location from its proxy and drops the request's own origin again. A self-hosted
  // middleware.ts that sees localhost can't count on that, so it only redirects to siteUrl, and only when the
  // visitor asked for another host. `null` means there is no safe address to redirect to.
  const redirectLocation = (request: Request, url: URL, path: string) => {
    if (!("sourcePage" in request)) return path;
    const local = String(request.sourcePage).endsWith("middleware") && url.hostname === "localhost";
    const base = !local ? url.origin : request.headers.get("host") !== url.host ? config.siteUrl : undefined;
    return base ? new URL(path, base).href : null;
  };

  const twinRedirect = (pathname: string) => {
    const slash = /^(.*?)\/+\.md$/.exec(pathname);
    if (slash) {
      const page = slash[1] ?? "";
      return service.match(toPagePath(page)) ? toMarkdownPath(page) : null;
    }
    const index = /^(.+?)\/+index\.md$/.exec(pathname);
    if (!index) return null;
    const page = index[1] ?? "";
    const own = `${page}/index`;
    return service.match(own)?.pattern !== own && service.match(page) ? toMarkdownPath(page) : null;
  };

  const defaultNotFound = (request: Request, path: string) =>
    `# Not found\n\nNo markdown version of ${path} exists.\n${llms ? `\nEvery page with one is listed in [llms.txt](${origin(request)}/llms.txt).\n` : ""}`;

  const notFoundBody = (request: Request, path: string) => {
    const custom = config.notFound;
    if (custom === undefined) return defaultNotFound(request, path);
    if (typeof custom === "string") return custom;
    try {
      return custom({ path, request });
    } catch (error) {
      config.onError?.(error, path);
      return defaultNotFound(request, path);
    }
  };

  const viewer = async (request: Request, url: URL, path: string, response: Response) => {
    const headers = new Headers(response.headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Content-Security-Policy", VIEWER_CSP);
    headers.delete("X-Markdown-Tokens");
    const body = request.method === "HEAD" ? null : viewerPage(await response.text(), { path, canonical: `${origin(request, url)}${path}` });
    return new Response(body, { status: response.status, headers });
  };

  const errorCache = typeof config.cacheControl === "function" ? {} : NO_STORE;

  // A twin on its own .md URL is a duplicate, so it keeps noindex. A twin served on the page URL is the page
  // itself for AI search crawlers such as OAI-SearchBot, and a crawler that honors the header could drop the
  // page from its index, so it only gets noindex when the config asks for it explicitly with `noindex: true`.
  const markdownFor = (path: string, onPageUrl: boolean) =>
    (body: string, status: number, extra?: Record<string, string>, tokens?: number, variant: string | null = null) =>
      markdownResponse(body, config, status, extra, tokens, { path, variant, onPageUrl });

  const served = (
    request: Request,
    url: URL,
    path: string,
    agent: Agent | null,
    onPageUrl: boolean,
    started: number,
    { body, tokens, variant, cached }: Served
  ) => {
    config.onServe?.({ path, variant, agent, status: 200, cached, durationMs: performance.now() - started });
    return markdownFor(path, onPageUrl)(
      request.method === "HEAD" ? "" : body,
      200,
      {
        "X-Agentside-Variant": variant,
        Link: llms ? `<${origin(request, url)}${path}>; rel="canonical", ${LLMS_LINK}` : `<${origin(request, url)}${path}>; rel="canonical"`,
      },
      tokens,
      variant
    );
  };

  const respond = Effect.fnUntraced(function* (
    request: Request,
    url: URL,
    path: string,
    agent: Agent | null,
    onPageUrl: boolean,
    started: number
  ) {
    const markdown = markdownFor(path, onPageUrl);
    return yield* service.serve(path, request, agent).pipe(
      Effect.matchEffect({
        onSuccess: (result) => Effect.sync(() => served(request, url, path, agent, onPageUrl, started, result)),
        onFailure: (error) =>
          Effect.sync(() => {
            if (error._tag === "NotFound") return markdown(request.method === "HEAD" || onPageUrl ? "" : notFoundBody(request, path), 404, errorCache);
            config.onError?.(error, path);
            return markdown("# Temporarily unavailable\n\nTry again shortly.\n", 503, {
              ...errorCache,
              "Retry-After": "30",
            });
          }),
      })
    );
  });

  const render = async (
    request: Request,
    url: URL,
    pathname: string,
    onPageUrl: boolean,
    agent = detect(request.headers.get("user-agent"))
  ) => {
    const started = performance.now();
    const path = toPagePath(pathname);
    const hit = service.peek(path, url.search, agent);
    if (hit) return served(request, url, path, agent, onPageUrl, started, hit);
    return Effect.runPromise(respond(request, url, path, agent, onPageUrl, started));
  };

  const llmsPages = async (request: Request, options: NonNullable<typeof llms>) => {
    const paths = typeof options.paths === "function" ? await options.paths(request) : (options.paths ?? staticRoutePaths(config.routes));
    const rank = new Map((options.order ?? []).map((path, index) => [path, index]));
    const load = (path: string) => {
      const page = new Request(new URL(path, request.url), { headers: request.headers });
      return service.serve(path, page, null).pipe(
        Effect.map(({ body, description = "" }): PrerenderedPage | null => ({ path, title: markdownTitle(body) ?? path, description, markdown: body })),
        Effect.catch((error) =>
          Effect.sync(() => {
            if (error._tag !== "NotFound") config.onError?.(error, path);
            return null;
          })
        )
      );
    };
    const pages = await Effect.runPromise(
      Effect.forEach(
        paths.filter((path) => !isSkipped(path)),
        load,
        { concurrency: LLMS_CONCURRENCY }
      )
    );
    return pages
      .filter((page): page is PrerenderedPage => page !== null)
      .sort((left, right) => (rank.get(left.path) ?? Infinity) - (rank.get(right.path) ?? Infinity));
  };

  const llmsLinks = async (request: Request, { links }: NonNullable<typeof llms>) => {
    if (typeof links !== "function") return links;
    try {
      return await links(request);
    } catch (error) {
      config.onError?.(error, "/llms.txt");
      return undefined;
    }
  };

  const serveLlms = async (request: Request, full: boolean, options: NonNullable<typeof llms>) => {
    const [pages, links] = await Promise.all([llmsPages(request, options), full ? undefined : llmsLinks(request, options)]);
    const siteUrl = origin(request);
    const body = full ? llmsFullTxt(pages, { siteUrl }) : llmsTxt(pages, { ...options, links, full: options.full ?? true, siteUrl });
    return new Response(request.method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": cacheControlFor(config, { path: full ? "/llms-full.txt" : "/llms.txt", status: 200, variant: null }),
      },
    });
  };

  return {
    serve: (request: Request, pathname?: string) => {
      const url = new URL(request.url);
      return render(request, url, pathname ?? url.pathname, false);
    },

    async handle(request: Request, next: () => Promise<Response>): Promise<Response> {
      if (!SERVABLE_METHODS.has(request.method)) return next();
      if (request.headers.has(HTML_FETCH_HEADER)) {
        return setHeaders(await next(), { Vary: `Accept, User-Agent, ${HTML_FETCH_HEADER}` });
      }
      const url = new URL(request.url);
      const { search } = url;
      let { pathname } = url;
      if (isSkipped(pathname)) return next();

      if (llms && (pathname === "/llms.txt" || pathname === "/llms-full.txt")) {
        return serveLlms(request, pathname === "/llms-full.txt", llms);
      }

      const canonicalTwin = twinRedirect(pathname);
      if (canonicalTwin !== null) {
        const location = redirectLocation(request, url, `${canonicalTwin.replace(/^\/{2,}/, "/")}${search}`);
        if (location !== null) return new Response(null, { status: 308, headers: { Location: location } });
        pathname = canonicalTwin;
      }

      // Paths without a route (APIs, assets, the app's own .md files) pass through untouched.
      const matched = service.match(toPagePath(pathname));
      if (!matched) return next();
      if (matched.pattern.includes("[") && isReserved(pathname)) return next();

      if (pathname.endsWith(".md")) {
        const agent = detect(request.headers.get("user-agent"));
        const response = await render(request, url, pathname, false, agent);
        return config.browserView && !agent && wantsViewer(request.headers.get("accept"))
          ? viewer(request, url, toPagePath(pathname), response)
          : response;
      }

      const accept = request.headers.get("accept");
      const format = negotiateFormat(accept, config.accept ?? "contains");
      const userAgent = request.headers.get("user-agent");
      const agent = detect(userAgent);
      if (format === "markdown" || (agent && twinAgents?.detect(userAgent))) {
        const response = await render(request, url, pathname, true, agent);
        if (response.ok) return response;
        requestHtml(request);
        return setHeaders(await next(), { Vary: "Accept, User-Agent" });
      }

      if (format === null && !agent) {
        if (CUSTOM_TYPE.test(accept ?? "")) return setHeaders(await next(), { Vary: "Accept, User-Agent" });
        return new Response("Not Acceptable\n\nSupported: text/html, text/markdown\n", {
          status: 406,
          headers: { "Content-Type": "text/plain; charset=utf-8", Vary: "Accept, User-Agent" },
        });
      }

      const response = await next();
      if (config.linkHeader === false) {
        return setHeaders(response, { Vary: "Accept, User-Agent" });
      }
      if (!(response.ok || response.status === 304)) return setHeaders(response, { Vary: "Accept, User-Agent" });
      if (service.isMissing(toPagePath(pathname), search)) {
        return setHeaders(response, { ...(llms ? { Link: LLMS_LINK } : {}), Vary: "Accept, User-Agent" });
      }
      const twin = toMarkdownPath(pathname).replace(/^\/{2,}/, "/");
      const link = `<${twin}${search ? linkSearch(url) : ""}>; rel="alternate"; type="text/markdown"`;
      return setHeaders(response, {
        Link: llms ? `${link}, ${LLMS_LINK}` : link,
        Vary: "Accept, User-Agent",
      });
    },
  };
}

export type Agentside = ReturnType<typeof agentside>;
