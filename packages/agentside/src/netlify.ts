import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

import { Effect } from "effect";

import { FileFailed } from "./errors.js";
import { MARKDOWN_ACCEPTED } from "./negotiate.js";
import { cdnAgentPatterns, type VercelRoutesOptions } from "./vercel.js";
import { VIEWER_CSP, viewerPage, wantsViewer } from "./viewer.js";

export type NetlifyEdgeFunctionOptions = VercelRoutesOptions;

export interface WriteNetlifyEdgeFunctionOptions extends NetlifyEdgeFunctionOptions {
  readonly dir?: string;
  readonly name?: string;
  readonly paths?: readonly string[];
}

interface EdgeSettings {
  readonly accept: string;
  readonly known: string | null;
  readonly twin: string | null;
  readonly pages: readonly string[] | null;
  readonly origin: string;
  readonly llms: boolean;
  readonly viewer: boolean;
  readonly csp: string;
}

interface EdgeContext {
  readonly next: () => Promise<Response>;
}

function createHandler(settings: EdgeSettings, render: typeof viewerPage, browser: typeof wantsViewer) {
  const TWIN_REQUEST = "X-Agentside-Twin";
  const accept = new RegExp(settings.accept, "i");
  const known = settings.known === null ? null : new RegExp(settings.known, "i");
  const twinAgents = settings.twin === null ? null : new RegExp(settings.twin, "i");
  const pages = settings.pages === null ? null : new Set(settings.pages);
  const describedby = settings.llms ? ['</llms.txt>; rel="describedby"; type="text/plain"'] : [];
  const links = (value: string) => [value, ...describedby].join(", ");
  const canonical = (page: string) => links(`<${settings.origin}${page}>; rel="canonical"`);
  const twinOf = (page: string) => (page === "/" ? "/index.md" : `${page}.md`);
  const pageOf = (pathname: string) => {
    if (pathname === "/") return "/";
    const page = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    if (page === "" || page.endsWith("/") || page.startsWith("/", 1)) return null;
    if (pages) return pages.has(page) ? page : null;
    return page.includes(".") ? null : page;
  };
  const withHeaders = (response: Response, set: Record<string, string>) => {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(set)) {
      const existing = headers.get(name);
      if (name === "Vary" && existing) {
        const tokens = existing.toLowerCase().split(",").map((token) => token.trim());
        const missing = value.split(", ").filter((token) => !tokens.includes(token.toLowerCase()));
        if (missing.length > 0) headers.set(name, `${existing}, ${missing.join(", ")}`);
      } else {
        headers.set(name, existing && name === "Link" ? `${existing}, ${value}` : value);
      }
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  const markdownHeaders = (page: string) => ({
    "Content-Type": "text/markdown; charset=utf-8",
    Vary: "Accept, User-Agent",
    "X-Agentside-Variant": "control",
    Link: canonical(page),
  });

  return async function agentside(request: Request, context: EdgeContext) {
    if (request.method !== "GET" && request.method !== "HEAD") return undefined;
    const url = new URL(request.url);
    const { pathname } = url;

    const slash = /^(.*?)\/+\.md$/.exec(pathname);
    const index = slash ? null : /^(.+?)\/+index\.md$/.exec(pathname);
    const indexParent = index?.[1] ?? "";
    const target = slash ? slash[1] || "/" : index && pages && pages.has(indexParent) && !pages.has(`${indexParent}/index`) ? indexParent : null;
    if (target !== null && (!pages || pages.has(target))) {
      return new Response(null, { status: 308, headers: { Location: `${twinOf(target).replace(/^\/{2,}/, "/")}${url.search}` } });
    }

    if (pathname.endsWith(".md") && pathname.length > 4) {
      const page = pathname === "/index.md" ? "/" : pathname.slice(0, -3);
      if (request.headers.has(TWIN_REQUEST) || (pages && !pages.has(page))) return undefined;
      const response = await context.next();
      if (!response.ok) return response;
      const isAgent = known !== null && known.test(request.headers.get("user-agent") ?? "");
      if (settings.viewer && !isAgent && browser(request.headers.get("accept"))) {
        const markdown = request.method === "HEAD" ? "" : await response.text();
        const headers = new Headers(response.headers);
        headers.delete("Content-Length");
        headers.delete("ETag");
        const viewed = new Response(request.method === "HEAD" ? null : render(markdown, { path: page, canonical: `${settings.origin}${page}` }), {
          status: response.status,
          headers,
        });
        return withHeaders(viewed, {
          ...markdownHeaders(page),
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": settings.csp,
          "X-Robots-Tag": "noindex",
        });
      }
      return withHeaders(response, { ...markdownHeaders(page), "X-Robots-Tag": "noindex" });
    }

    const page = pageOf(pathname);
    if (page === null) return undefined;

    const wantsMarkdown =
      accept.test(request.headers.get("accept") ?? "") || (twinAgents !== null && twinAgents.test(request.headers.get("user-agent") ?? ""));

    if (wantsMarkdown) {
      const twin = new URL(twinOf(page), url);
      const response = await fetch(twin, { method: request.method, headers: { Accept: "text/markdown", [TWIN_REQUEST]: "1" }, redirect: "manual" });
      if (response.ok) {
        return withHeaders(response, markdownHeaders(page));
      }
      await response.body?.cancel();
      return withHeaders(await context.next(), { Vary: "Accept, User-Agent" });
    }

    return withHeaders(await context.next(), {
      Link: links(`<${twinOf(page)}>; rel="alternate"; type="text/markdown"`),
      Vary: "Accept, User-Agent",
    });
  };
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export function netlifyEdgeFunction(paths?: readonly string[], options: NetlifyEdgeFunctionOptions = {}) {
  const pages = paths ? [...new Set(paths.map((path) => (path === "/" ? "/" : path.replace(/\/+$/, ""))))] : null;
  const settings: EdgeSettings = {
    accept: MARKDOWN_ACCEPTED.source,
    ...cdnAgentPatterns(options.agents),
    pages,
    origin: (options.siteUrl ?? "").replace(/\/+$/, ""),
    llms: options.llms ?? false,
    viewer: options.browserView ?? false,
    csp: VIEWER_CSP,
  };
  const nested = pages?.filter((page) => page !== "/").map((page) => escapeRegex(page.slice(1)));
  const root = !pages || pages.includes("/");
  const pattern = [
    ...(root ? ["^/$", "^/+\\.md$"] : []),
    ...(pages && root ? ["^/index\\.md$"] : []),
    ...(!nested ? ["^/[^.]+$", "^/.+\\.md$"] : nested.length > 0 ? [`^/(${nested.join("|")})/?$`, `^/(${nested.join("|")})(/+(index)?)?\\.md$`] : []),
  ];
  const config = { pattern, method: ["GET", "HEAD"], onError: "bypass" };
  return [
    `const createHandler = ${createHandler.toString()};`,
    `export default createHandler(${JSON.stringify(settings)}, ${viewerPage.toString()}, ${wantsViewer.toString()});`,
    `export const config = ${JSON.stringify(config)};`,
    "",
  ].join("\n");
}

export const writeNetlifyEdgeFunction = Effect.fn("Agentside.writeNetlifyEdgeFunction")(function* (
  options: WriteNetlifyEdgeFunctionOptions = {}
) {
  const dir = options.dir ?? ".netlify/v1/edge-functions";
  const file = join(dir, `${options.name ?? "agentside"}.js`);
  const source = netlifyEdgeFunction(options.paths, options);
  yield* Effect.tryPromise({
    try: async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(file, source);
    },
    catch: (cause) => new FileFailed({ path: file, operation: "write", cause }),
  });
  return file;
});
