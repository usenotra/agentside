import { Cache, Context, Effect, Equal, Exit, Hash, Layer, Option, Schedule } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { InvalidConfig, NotFound, RemoteFailed, RenderFailed, SourceTimeout, type ServeError } from "./errors.js";
import { estimateTokens, normalizeUnicode } from "./text.js";
import type { Agent, AgentsideConfig, CacheControlContext, ConvertedPage, HtmlSource, LocalSource, RemoteSource, RenderContext, Source, Variant } from "./types.js";

export const CONTROL = "control";

export const TRACKING_PARAMS: readonly string[] = [
  "utm_*",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "fbclid",
  "msclkid",
  "yclid",
  "twclid",
  "ttclid",
  "li_fat_id",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
];

export const HTML_FETCH_HEADER = "x-agentside-fetch";

const MAX_REDIRECTS = 5;
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

interface ParamKey {
  readonly name: string;
  readonly rest: boolean;
}

interface ParamRoute {
  readonly pattern: string;
  readonly regex: RegExp;
  readonly keys: readonly ParamKey[];
  readonly source: Source;
  readonly prefix: string | null;
}

const NO_PARAMS: Record<string, string> = Object.freeze({});

export interface Match {
  readonly pattern: string;
  readonly params: Record<string, string>;
  readonly source: Source;
}

export interface Served {
  readonly body: string;
  readonly tokens: number;
  readonly variant: string;
  readonly cached: boolean;
  readonly description?: string;
}

class Key implements Equal.Equal {
  constructor(
    readonly path: string,
    readonly variant: string,
    readonly query: string,
    readonly source: Source,
    readonly context: RenderContext
  ) {}
  [Equal.symbol](that: unknown) {
    return that instanceof Key && that.path === this.path && that.variant === this.variant && that.query === this.query;
  }
  [Hash.symbol]() {
    return Hash.string(keyId(this.variant, this.path, this.query));
  }
}

function keyId(variant: string, path: string, query: string) {
  return `${variant}\0${path}\0${query}`;
}

export function queryFilter(config: AgentsideConfig) {
  const cacheConfig = config.cache || undefined;
  const isIgnored = compileParamNames(cacheConfig?.ignoreParams ?? TRACKING_PARAMS);
  const isAllowed = cacheConfig?.queryParams ? compileParamNames(cacheConfig.queryParams) : () => true;
  return (searchParams: URLSearchParams) =>
    new URLSearchParams([...searchParams].filter(([name]) => isAllowed(name) && !isIgnored(name)));
}

function compileParamNames(names: readonly string[]) {
  const exact = new Set(names.filter((name) => !name.endsWith("*")));
  const prefixes = names.filter((name) => name.endsWith("*")).map((name) => name.slice(0, -1));
  return (name: string) => exact.has(name) || prefixes.some((prefix) => name.startsWith(prefix));
}

function usesQuery(source: Source) {
  if (typeof source === "string") return false;
  if (typeof source === "function") return true;
  if (source._tag === "html" && source.html) return true;
  return typeof source.url === "function";
}

function compileParamRoute(pattern: string, source: Source): ParamRoute {
  const keys: ParamKey[] = [];
  const segments = pattern.split("/");
  const last = segments.at(-1) ?? "";
  const prefix = /^\[[^.\]][^\]]*\]$/.test(last) && !segments.slice(0, -1).join("/").includes("[")
    ? pattern.slice(0, pattern.length - last.length)
    : null;
  const body = segments
    .map((segment) => {
      const param = /^\[(\.\.\.)?([^\]]+)\]$/.exec(segment);
      if (!param) return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      keys.push({ name: param[2] ?? "", rest: param[1] !== undefined });
      return param[1] ? "(.+)" : "([^/]+)";
    })
    .join("/");
  return { pattern, regex: new RegExp(`^${body}$`), keys, source, prefix };
}

const SEPARATOR = /[\\/]/;
const DOT_SEGMENT = /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/;

function decodeParam(raw: string, rest: boolean) {
  if (!raw.includes("%")) return raw;
  try {
    const value = decodeURIComponent(raw);
    return (rest ? DOT_SEGMENT : SEPARATOR).test(value) ? null : value;
  } catch {
    return null;
  }
}

function matchParamRoute(route: ParamRoute, path: string): Record<string, string> | null | undefined {
  const { prefix } = route;
  if (prefix !== null) {
    if (path.length <= prefix.length || !path.startsWith(prefix) || path.includes("/", prefix.length)) return undefined;
    const value = decodeParam(path.slice(prefix.length), false);
    return value === null ? null : { [route.keys[0]?.name ?? ""]: value };
  }
  const result = route.regex.exec(path);
  if (!result) return undefined;
  const values: Record<string, string> = {};
  for (const [index, { name, rest }] of route.keys.entries()) {
    const value = decodeParam(result[index + 1] ?? "", rest);
    if (value === null) return null;
    values[name] = value;
  }
  return values;
}

function matchesAgent(variant: Variant, agent: Agent | null) {
  if (!agent) return false;
  return (
    (variant.agents?.some((name) => name.toLowerCase() === agent.name.toLowerCase()) ?? false) ||
    (variant.vendors?.some((vendor) => vendor.toLowerCase() === agent.vendor.toLowerCase()) ?? false) ||
    (variant.purposes?.includes(agent.purpose) ?? false)
  );
}

interface Rendered {
  readonly body: string;
  readonly description: string;
  readonly tokens: number;
  readonly renderedAt: number;
}

interface Fresh {
  readonly body: string;
  readonly tokens: number;
  readonly expiresAt: number;
}

export interface Interface {
  readonly match: (path: string) => Match | null;
  readonly serve: (path: string, request: Request, agent: Agent | null) => Effect.Effect<Served, ServeError>;
  readonly peek: (path: string, search: string, agent: Agent | null) => Served | null;
  readonly isMissing: (path: string, search: string) => boolean;
}

export class Agentside extends Context.Service<Agentside, Interface>()("@usenotra/agentside/Agentside") {}

const compileRoutes = Effect.fn("Agentside.compileRoutes")(function* (routes: AgentsideConfig["routes"]) {
  const exact = new Map<string, Source>();
  const params: ParamRoute[] = [];
  for (const [pattern, source] of Object.entries(routes)) {
    if (!pattern.startsWith("/")) return yield* new InvalidConfig({ message: `route "${pattern}" must start with "/"` });
    if (pattern.includes("[")) params.push(compileParamRoute(pattern, source));
    else exact.set(pattern.length > 1 ? pattern.replace(/\/+$/, "") : pattern, source);
  }
  return { exact, params };
});

function originOf(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const checkHtmlSources = Effect.fn("Agentside.checkHtmlSources")(function* (config: AgentsideConfig) {
  const sources = [
    ...Object.entries(config.routes),
    ...Object.entries(config.variants ?? {}).flatMap(([pattern, list]) => list.map((variant) => [pattern, variant.source] as const)),
  ];
  for (const [pattern, source] of sources) {
    if (typeof source !== "object" || source._tag !== "html") continue;
    const siteUrl = source.siteUrl ?? config.siteUrl;
    const origins = [...(siteUrl === undefined ? [] : [siteUrl]), ...(source.origins ?? [])];
    if (origins.length === 0 && !source.html) {
      return yield* new InvalidConfig({
        message: `route "${pattern}": fromHtml() needs a siteUrl (or origins) to fetch pages from, or an html function`,
      });
    }
    const invalid = origins.find((origin) => originOf(origin) === null);
    if (invalid !== undefined) return yield* new InvalidConfig({ message: `route "${pattern}": "${invalid}" is not a URL` });
  }
});

const checkVariantIds = Effect.fn("Agentside.checkVariantIds")(function* (config: AgentsideConfig) {
  for (const [pattern, list] of Object.entries(config.variants ?? {})) {
    if (list.some((variant) => variant.id === CONTROL)) {
      return yield* new InvalidConfig({ message: `route "${pattern}": "${CONTROL}" is reserved for the route's own source` });
    }
  }
});

export const make = Effect.fn("Agentside.make")(function* (config: AgentsideConfig) {
  const { exact, params } = yield* compileRoutes(config.routes);
  yield* checkHtmlSources(config);
  yield* checkVariantIds(config);
  const timeoutMs = config.timeoutMs ?? 5000;
  const variants = config.variants ?? {};
  const http = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      times: config.retries ?? 2,
      schedule: Schedule.exponential("100 millis").pipe(Schedule.jittered),
    })
  );

  const renderLocal = Effect.fnUntraced(function* (source: LocalSource, context: RenderContext) {
    return yield* Effect.tryPromise({
      try: async () => source(context),
      catch: (cause) => new RenderFailed({ path: context.path, cause }),
    });
  });

  const fetchRemote = Effect.fn("Agentside.fetchRemote")(function* (source: RemoteSource, context: RenderContext) {
    const resolve = source.url;
    let url =
      typeof resolve === "string"
        ? resolve
        : yield* Effect.try({
            try: () => resolve(context),
            catch: (cause) => new RenderFailed({ path: context.path, cause }),
          });
    const trusted = new Set([url, ...(source.origins ?? [])].map(originOf));
    const init = Option.getOrUndefined(yield* Effect.serviceOption(FetchHttpClient.RequestInit));
    for (let hops = 0; ; hops++) {
      const from = url;
      const remoteFailed = (cause: unknown) => new RemoteFailed({ path: context.path, url: from, cause });
      const response = yield* http
        .get(from, { headers: { accept: "text/markdown, text/plain;q=0.9", ...source.headers } })
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { ...init, redirect: "manual" }), Effect.mapError(remoteFailed));
      const location = response.headers["location"];
      if (response.status >= 300 && response.status < 400 && location && hops < MAX_REDIRECTS) {
        const target = yield* Effect.try({ try: () => new URL(location, from), catch: remoteFailed });
        const upgraded = new URL(from).protocol === "http:" && target.protocol === "https:" && target.hostname === new URL(from).hostname;
        if (!trusted.has(target.origin) && !upgraded) {
          return yield* remoteFailed(new Error(`remote: redirect to ${target.origin} was not followed, add it to origins to allow it`));
        }
        trusted.add(target.origin);
        url = target.href;
        continue;
      }
      if (response.status === 404) return null;
      if (response.status < 200 || response.status >= 300) {
        return yield* new RemoteFailed({ path: context.path, url: from, status: response.status });
      }
      return yield* response.text.pipe(Effect.mapError(remoteFailed));
    }
  });

  const fetchPage = Effect.fn("Agentside.fetchPage")(function* (source: HtmlSource, context: RenderContext) {
    const siteUrl = source.siteUrl ?? config.siteUrl;
    const trusted = new Set(
      [siteUrl, ...(source.origins ?? [])].flatMap((origin) => (origin === undefined ? [] : [originOf(origin)]))
    );
    const target = source.url ?? context.path;
    let url = yield* Effect.try({
      try: () =>
        new URL(typeof target === "string" ? target : target(context), siteUrl ?? new URL(context.request.url).origin).href,
      catch: (cause) => new RenderFailed({ path: context.path, cause }),
    });
    const init = Option.getOrUndefined(yield* Effect.serviceOption(FetchHttpClient.RequestInit));
    for (let hops = 0; ; hops++) {
      if (!trusted.has(originOf(url))) {
        return yield* new RenderFailed({ path: context.path, cause: new Error(`fromHtml: ${url} is not on a trusted origin`) });
      }
      const remoteFailed = (cause: unknown) => new RemoteFailed({ path: context.path, url, cause });
      const response = yield* http
        .get(url, {
          headers: { "user-agent": "agentside", ...source.headers, accept: "text/html", [HTML_FETCH_HEADER]: "html" },
        })
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { ...init, redirect: "manual" }), Effect.mapError(remoteFailed));
      const location = response.headers["location"];
      if (response.status >= 300 && response.status < 400 && location && hops < MAX_REDIRECTS) {
        const from = url;
        url = yield* Effect.try({ try: () => new URL(location, from).href, catch: remoteFailed });
        continue;
      }
      if (response.status === 404 || response.status === 410) return null;
      if (response.status < 200 || response.status >= 300) {
        return yield* new RemoteFailed({ path: context.path, url, status: response.status });
      }
      const type = response.headers["content-type"] ?? "text/html";
      if (!HTML_TYPES.has(type.split(";")[0]?.trim().toLowerCase() ?? "")) {
        return yield* new RemoteFailed({ path: context.path, url, cause: new Error(`fromHtml: expected HTML, got ${type}`) });
      }
      return { html: yield* response.text.pipe(Effect.mapError(remoteFailed)), url };
    }
  });

  const renderHtml = Effect.fn("Agentside.renderHtml")(function* (source: HtmlSource, context: RenderContext) {
    const page = source.html ? { html: yield* renderLocal(source.html, context), url: undefined } : yield* fetchPage(source, context);
    if (page === null || page.html === null || page.html === undefined) return null;
    const path = page.url === undefined ? context.path : new URL(page.url).pathname;
    const base = source.siteUrl ?? config.siteUrl;
    const siteUrl = base === undefined ? page.url : new URL(path, base).href;
    const options = {
      ...(source.selector === undefined ? {} : { selector: source.selector }),
      ...(source.excludeSelectors === undefined ? {} : { excludeSelectors: source.excludeSelectors }),
      ...(source.title === undefined ? {} : { title: source.title }),
      ...(source.resolveUrl === undefined ? {} : { resolveUrl: source.resolveUrl }),
      ...(source.dataImages === undefined ? {} : { dataImages: source.dataImages }),
      ...(source.includeNoindex === undefined ? {} : { includeNoindex: source.includeNoindex }),
      ...(siteUrl === undefined ? {} : { siteUrl }),
    };
    const { html } = page;
    return yield* Effect.try({
      try: () => source.convert(html, options),
      catch: (cause) => new RenderFailed({ path: context.path, cause }),
    });
  });

  const loadSource = Effect.fnUntraced(
    function* (source: Source, context: RenderContext): Effect.fn.Return<ConvertedPage | null, ServeError> {
      if (typeof source === "string") return { markdown: source, description: "" };
      const body =
        typeof source === "function"
          ? yield* renderLocal(source, context)
          : source._tag === "html"
            ? yield* renderHtml(source, context)
            : yield* fetchRemote(source, context);
      return typeof body === "string" ? { markdown: body, description: "" } : (body ?? null);
    },
    (effect, _source, context) =>
      Effect.timeoutOrElse(effect, {
        duration: timeoutMs,
        orElse: () => Effect.fail(new SourceTimeout({ path: context.path, timeoutMs })),
      })
  );

  const render = Effect.fnUntraced(function* (key: Key) {
    const raw = yield* loadSource(key.source, key.context);
    if (raw === null) return yield* new NotFound({ path: key.path });
    const text = (value: string) => (config.normalize === false ? value : normalizeUnicode(value));
    const body = text(raw.markdown);
    return { body, description: text(raw.description), tokens: estimateTokens(body), renderedAt: performance.now() } satisfies Rendered;
  });

  const keptParams = queryFilter(config);
  const cacheParams = (searchParams: URLSearchParams) => {
    if (searchParams.size === 0) return searchParams;
    const kept = keptParams(searchParams);
    kept.sort();
    return kept;
  };

  const ttl = config.cache === false ? 0 : (config.cache?.ttlMs ?? 300_000);
  const cache =
    config.cache === false
      ? null
      : yield* Cache.makeWith(render, {
          capacity: config.cache?.capacity ?? 1000,
          timeToLive: (exit) => (Exit.isSuccess(exit) ? ttl : 0),
        });

  const capacity = config.cache === false ? 0 : (config.cache?.capacity ?? 1000);
  const fresh = new Map<string, Fresh>();
  const missing = new Map<string, number>();
  const store = <Value>(entries: Map<string, Value>, id: string, value: Value) => {
    if (ttl <= 0 || capacity <= 0) return;
    entries.delete(id);
    entries.set(id, value);
    if (entries.size > capacity) {
      const oldest = entries.keys().next();
      if (!oldest.done) entries.delete(oldest.value);
    }
  };
  const remember = (key: Key, { body, tokens, renderedAt }: Rendered) => {
    const id = keyId(key.variant, key.path, key.query);
    missing.delete(id);
    store(fresh, id, { body, tokens, expiresAt: renderedAt + ttl });
  };

  const load = (key: Key) => {
    const started = performance.now();
    return Effect.map(cache ? Cache.get(cache, key) : render(key), (rendered) => {
      const cached = rendered.renderedAt < started;
      if (!cached) remember(key, rendered);
      return { body: rendered.body, tokens: rendered.tokens, cached, description: rendered.description };
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error._tag === "NotFound") store(missing, keyId(key.variant, key.path, key.query), performance.now() + ttl);
        })
      )
    );
  };

  const match = (path: string): Match | null => {
    const source = exact.get(path);
    if (source !== undefined) return { pattern: path, params: NO_PARAMS, source };
    for (const route of params) {
      const values = matchParamRoute(route, path);
      if (values === undefined) continue;
      if (values === null) return null;
      return { pattern: route.pattern, params: values, source: route.source };
    }
    return null;
  };

  const serve = Effect.fnUntraced(function* (path: string, request: Request, agent: Agent | null) {
    const found = match(path);
    if (!found) return yield* new NotFound({ path });
    const searchParams = cacheParams(new URL(request.url).searchParams);
    const context: RenderContext = { path, params: found.params, searchParams, request, agent };
    const query = searchParams.toString();
    const key = (id: string, source: Source) => new Key(path, id, usesQuery(source) ? query : "", source, context);
    const variant = variants[found.pattern]?.find((candidate) => matchesAgent(candidate, agent));
    const control = load(key(CONTROL, found.source)).pipe(
      Effect.map((result): Served => ({ ...result, variant: CONTROL }))
    );
    if (!variant) return yield* control;

    return yield* load(key(variant.id, variant.source)).pipe(
      Effect.map((result): Served => ({ ...result, variant: variant.id })),
      Effect.catch((error) => Effect.andThen(Effect.sync(() => config.onError?.(error, path)), control))
    );
  });

  const queryFor = (source: Source, search: string) =>
    search.length > 1 && usesQuery(source) ? cacheParams(new URLSearchParams(search)).toString() : "";

  const peek = (path: string, search: string, agent: Agent | null): Served | null => {
    if (fresh.size === 0) return null;
    const found = match(path);
    if (!found) return null;
    const variant = variants[found.pattern]?.find((candidate) => matchesAgent(candidate, agent));
    const id = variant ? variant.id : CONTROL;
    const key = keyId(id, path, queryFor(variant ? variant.source : found.source, search));
    const entry = fresh.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= performance.now()) {
      fresh.delete(key);
      return null;
    }
    return { body: entry.body, tokens: entry.tokens, variant: id, cached: true };
  };

  const isMissing = (path: string, search: string) => {
    if (missing.size === 0) return false;
    const found = match(path);
    if (!found) return false;
    const key = keyId(CONTROL, path, queryFor(found.source, search));
    const expiresAt = missing.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt > performance.now()) return true;
    missing.delete(key);
    return false;
  };

  return Agentside.of({ match, serve, peek, isMissing });
});

export const layer = (config: AgentsideConfig) => Layer.effect(Agentside, make(config));

export const layerFetch = (config: AgentsideConfig) => layer(config).pipe(Layer.provide(FetchHttpClient.layer));

export const DEFAULT_CACHE_CONTROL = "public, max-age=3600";

export function cacheControlFor(config: Pick<AgentsideConfig, "cacheControl">, context: CacheControlContext) {
  const value = typeof config.cacheControl === "function" ? config.cacheControl(context) : config.cacheControl;
  return value ?? DEFAULT_CACHE_CONTROL;
}

export function markdownResponse(
  body: string,
  config: AgentsideConfig,
  status = 200,
  extra?: Record<string, string>,
  tokens = estimateTokens(body),
  context: { readonly path?: string; readonly variant?: string | null; readonly onPageUrl?: boolean } = {}
) {
  const headers: Record<string, string> = {
    "Content-Type": "text/markdown; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Markdown-Tokens": String(tokens),
    Vary: "Accept, User-Agent",
    "Cache-Control": cacheControlFor(config, { path: context.path ?? "", status, variant: context.variant ?? null }),
    ...extra,
  };
  const { noindex } = config;
  if (context.onPageUrl ? noindex === true : noindex !== false) headers["X-Robots-Tag"] = "noindex";
  return new Response(body, { status, headers });
}
