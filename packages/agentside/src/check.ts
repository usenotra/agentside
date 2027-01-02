import { Effect } from "effect";

import { InvalidConfig } from "./errors.js";
import { readMeta, unresolvedFallbacks } from "./html.js";
import { markdownTitle } from "./llms.js";
import { normalizeUnicode, toMarkdownPath, toPagePath } from "./text.js";
import type { CheckOptions, CheckReport, CheckResult, PageCheck } from "./types.js";

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const DEFAULT_AGENT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)";
const PAGE_CONCURRENCY = 4;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_LIMIT = 20;
const DEFAULT_TIMEOUT_MS = 10_000;

interface Fetched {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

type Outcome = { readonly ok: true; readonly value: Fetched } | { readonly ok: false; readonly error: string };

const pass = (name: string, message: string): CheckResult => ({ name, status: "pass", message });
const warn = (name: string, message: string): CheckResult => ({ name, status: "warn", message });
const fail = (name: string, message: string): CheckResult => ({ name, status: "fail", message });

function mediaType(response: Fetched) {
  return (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

function isHtmlDocument(body: string) {
  const start = body.replace(/^\uFEFF/, "").replace(/^(\s|<!--[\s\S]*?-->)*/, "");
  return /^<(!doctype html|html|head|body)[\s>]/i.test(start);
}

function looksLikeHtml(body: string) {
  return isHtmlDocument(body) || /<(title|meta|main|article|div|h1|p|a|section|header|nav)[\s>]/i.test(body);
}

function linkTargets(header: string | null, rel: string) {
  if (!header) return [];
  return header
    .split(/,(?=\s*<)/)
    .filter((part) => new RegExp(`;\\s*rel="?[^";]*\\b${rel}\\b`, "i").test(part))
    .map((part) => /<([^>]*)>/.exec(part)?.[1] ?? "");
}

function sameTarget(target: string, expected: string, origin: string) {
  try {
    const url = new URL(target, origin);
    return url.origin === origin && url.pathname === expected;
  } catch {
    return false;
  }
}

function varies(response: Fetched, name: string) {
  return (response.headers.get("vary") ?? "")
    .split(",")
    .some((value) => {
      const field = value.trim().toLowerCase();
      return field === "*" || field === name.toLowerCase();
    });
}

const NEXT_APP_ROUTER_VARY =
  ". The Next.js App Router replaces any Vary set by proxy.ts, middleware.ts or next.config headers(). If a shared cache sits in front of Next.js, add Accept and User-Agent to its cache key or keep it from storing these pages: https://useagentside.com/docs/frameworks/nextjs#vary-on-the-app-router";

function describe(response: Fetched) {
  return `${response.status} ${mediaType(response) || "no content-type"}`;
}

function isMarkdown(response: Fetched) {
  return response.status === 200 && ["text/markdown", "text/x-markdown"].includes(mediaType(response)) && !isHtmlDocument(response.body);
}

function comparable(markdown: string) {
  return markdown.replace(/\r\n?/g, "\n").trim();
}

function frontmatterTitle(markdown: string) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1];
  const title = block && /^title:[ \t]*(.+?)[ \t]*$/m.exec(block)?.[1];
  return title ? title.replace(/^(["'])(.*)\1$/, "$2") : undefined;
}

function shownFallbacks(html: string, markdown: string) {
  const twin = normalizeUnicode(markdown);
  return unresolvedFallbacks(html).filter((fallback) =>
    normalizeUnicode(fallback)
      .split("\n")
      .every((line) => twin.includes(line.trim()))
  );
}

function markdownUrlsFromLlms(llms: string, origin: string) {
  const paths: string[] = [];
  for (const match of llms.matchAll(/\]\(([^)\s]+)\)/g)) {
    try {
      const url = new URL(match[1] ?? "", origin);
      if (url.origin !== origin || !url.pathname.endsWith(".md")) continue;
      const path = toPagePath(url.pathname);
      if (!paths.includes(path)) paths.push(path);
    } catch {
      continue;
    }
  }
  return paths;
}

function checkPage(
  path: string,
  origin: string,
  html: Outcome,
  markdown: Outcome,
  accept: Outcome,
  agent: Outcome | null,
  headings: boolean
): PageCheck {
  const markdownPath = toMarkdownPath(path);
  const checks: CheckResult[] = [];

  if (!html.ok) checks.push(fail("html", `GET ${path} failed: ${html.error}`));
  else if (html.value.status !== 200 || mediaType(html.value) !== "text/html")
    checks.push(fail("html", `browsers should get HTML at ${path}, got ${describe(html.value)}`));
  else if (!looksLikeHtml(html.value.body))
    checks.push(fail("html", `browsers get a text/html response at ${path} whose body isn't HTML`));
  else {
    checks.push(pass("html", `browsers get HTML at ${path}`));
    const header = linkTargets(html.value.headers.get("link"), "alternate").some((target) => sameTarget(target, markdownPath, origin));
    const tag = [...html.value.body.matchAll(/<link\b[^>]*>/gi)].some(
      ([tag]) =>
        /\brel=["']?alternate\b/i.test(tag) &&
        /\btype=["']?text\/markdown\b/i.test(tag) &&
        sameTarget(/\bhref=["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? "", markdownPath, origin)
    );
    checks.push(
      header || tag
        ? pass("alternate", `HTML links to ${markdownPath}`)
        : warn("alternate", `HTML at ${path} has no Link rel="alternate" header or <link> tag pointing to ${markdownPath}`)
    );
    const next = varies(html.value, "Next-Router-State-Tree") ? NEXT_APP_ROUTER_VARY : "";
    if (!varies(html.value, "Accept")) checks.push(fail("vary", `HTML at ${path} is missing Vary: Accept, so caches can serve markdown to browsers${next}`));
    else if (!varies(html.value, "User-Agent")) checks.push(warn("vary", `HTML at ${path} is missing Vary: User-Agent, so caches can mix up agents and browsers`));
    else checks.push(pass("vary", "HTML varies on Accept and User-Agent"));
  }

  if (!markdown.ok) checks.push(fail("markdown", `GET ${markdownPath} failed: ${markdown.error}`));
  else if (!isMarkdown(markdown.value))
    checks.push(fail("markdown", `${markdownPath} should return text/markdown, got ${describe(markdown.value)}${isHtmlDocument(markdown.value.body) ? " with an HTML document" : ""}`));
  else if (comparable(markdown.value.body) === "") checks.push(fail("markdown", `${markdownPath} is empty`));
  else {
    checks.push(pass("markdown", `${markdownPath} returns markdown`));
    checks.push(
      linkTargets(markdown.value.headers.get("link"), "canonical").some((target) => sameTarget(target, path, origin))
        ? pass("canonical", `${markdownPath} points search engines at ${path}`)
        : warn("canonical", `${markdownPath} has no Link rel="canonical" pointing to ${path}`)
    );
  }

  if (!accept.ok) checks.push(fail("accept", `GET ${path} with Accept: text/markdown failed: ${accept.error}`));
  else if (!isMarkdown(accept.value))
    checks.push(fail("accept", `Accept: text/markdown on ${path} should return markdown, got ${describe(accept.value)}`));
  else if (markdown.ok && isMarkdown(markdown.value) && comparable(accept.value.body) !== comparable(markdown.value.body))
    checks.push(warn("accept", `Accept: text/markdown on ${path} returns different markdown than ${markdownPath}`));
  else checks.push(pass("accept", `Accept: text/markdown on ${path} returns markdown`));

  if (agent) {
    if (!agent.ok) checks.push(fail("agent", `GET ${path} as an agent failed: ${agent.error}`));
    else if (!isMarkdown(agent.value))
      checks.push(warn("agent", `known agents get ${describe(agent.value)} at ${path}, not markdown`));
    else checks.push(pass("agent", `known agents get markdown at ${path}`));
  }

  if (headings && html.ok && markdown.ok && html.value.status === 200 && isMarkdown(markdown.value)) {
    const page = readMeta(html.value.body).title;
    const twin = markdownTitle(markdown.value.body) ?? frontmatterTitle(markdown.value.body);
    if (!page) checks.push(warn("heading", `HTML at ${path} has no <h1> or <title>`));
    else if (!twin) checks.push(warn("heading", `${markdownPath} has no # heading or frontmatter title`));
    else if (page !== twin) checks.push(warn("heading", `HTML heading "${page}" differs from markdown heading "${twin}"`));
    else checks.push(pass("heading", `headings match: "${twin}"`));
  }

  if (html.ok && markdown.ok && html.value.status === 200 && isMarkdown(markdown.value)) {
    const [fallback] = shownFallbacks(html.value.body, markdown.value.body);
    if (fallback !== undefined)
      checks.push(
        warn("suspense", `${markdownPath} shows the Suspense fallback "${fallback.split("\n")[0]}", because the HTML at ${path} never includes the content that replaces it`)
      );
  }

  return { path, checks };
}

export const check = Effect.fn("Agentside.check")(function* (url: string, options: CheckOptions = {}) {
  const parsed = yield* Effect.try({
    try: () => new URL(url),
    catch: () => new InvalidConfig({ message: `check: invalid URL ${url}` }),
  });
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return yield* new InvalidConfig({ message: `check: URL must be http or https, got ${url}` });
  const origin = parsed.origin;
  const fetcher = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const get = (path: string, headers: Record<string, string>): Effect.Effect<Outcome> =>
    Effect.tryPromise({
      try: async () => {
        const signal = AbortSignal.timeout(timeoutMs);
        let target = `${origin}${path}`;
        for (let hop = 0; ; hop++) {
          const response = await fetcher(target, { headers: { ...options.headers, ...headers }, redirect: "manual", signal });
          const location = response.headers.get("location");
          if (!REDIRECTS.has(response.status) || !location) {
            return { status: response.status, headers: response.headers, body: await response.text() };
          }
          await response.body?.cancel();
          const next = new URL(location, target);
          if (next.origin !== origin) throw new Error(`redirected to another origin (${next.href}), not followed so headers stay on ${origin}`);
          if (hop >= MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`);
          target = next.href;
        }
      },
      catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
    }).pipe(
      Effect.map((value): Outcome => ({ ok: true, value })),
      Effect.catch((error) => Effect.succeed<Outcome>({ ok: false, error }))
    );

  const browser = { Accept: BROWSER_ACCEPT, "User-Agent": BROWSER_UA };
  const llms = yield* get("/llms.txt", { Accept: "text/plain, text/markdown;q=0.9, */*;q=0.1", "User-Agent": BROWSER_UA });
  const site: CheckResult[] = [];
  const llmsBody = llms.ok && llms.value.status === 200 && !isHtmlDocument(llms.value.body) ? llms.value.body : null;
  site.push(
    llmsBody && /^\s*# /.test(llmsBody)
      ? pass("llms.txt", "/llms.txt lists the site for agents")
      : warn("llms.txt", llms.ok ? `/llms.txt returned ${describe(llms.value)}, not an llms.txt index` : `/llms.txt failed: ${llms.error}`)
  );

  let paths: readonly string[];
  if (options.paths === "llms") {
    if (!llmsBody) return { ok: false, origin, site: [...site, fail("paths", "paths: \"llms\" needs a working /llms.txt")], pages: [] } satisfies CheckReport;
    paths = markdownUrlsFromLlms(llmsBody, origin).slice(0, options.limit ?? DEFAULT_LIMIT);
    if (paths.length === 0) site.push(fail("paths", "/llms.txt links to no pages on this origin"));
  } else {
    paths = (options.paths ?? [parsed.pathname]).map(toPagePath);
  }

  const agentUa = options.agent === false ? null : (options.agent ?? DEFAULT_AGENT);
  const pages = yield* Effect.forEach(
    paths,
    (path) =>
      Effect.all(
        [
          get(path, browser),
          get(toMarkdownPath(path), { Accept: "text/markdown, text/plain;q=0.9, */*;q=0.1", "User-Agent": BROWSER_UA }),
          get(path, { Accept: "text/markdown", "User-Agent": BROWSER_UA }),
          agentUa ? get(path, { Accept: "*/*", "User-Agent": agentUa }) : Effect.succeed(null),
        ],
        { concurrency: "unbounded" }
      ).pipe(Effect.map(([html, markdown, accept, agent]) => checkPage(path, origin, html, markdown, accept, agent, options.headings !== false))),
    { concurrency: PAGE_CONCURRENCY }
  );

  const ok = [...site, ...pages.flatMap((page) => page.checks)].every((result) => result.status !== "fail");
  return { ok, origin, site, pages } satisfies CheckReport;
});

export function formatReport(report: CheckReport): string {
  const symbol = { pass: "✓", warn: "!", fail: "✗" } as const;
  const line = (result: CheckResult) => `  ${symbol[result.status]} ${result.name}: ${result.message}`;
  const counts = [...report.site, ...report.pages.flatMap((page) => page.checks)].reduce(
    (total, result) => ({ ...total, [result.status]: total[result.status] + 1 }),
    { pass: 0, warn: 0, fail: 0 }
  );
  return [
    report.origin,
    ...report.site.map(line),
    ...report.pages.flatMap((page) => ["", page.path, ...page.checks.map(line)]),
    "",
    `${counts.pass} passed, ${counts.warn} warnings, ${counts.fail} failed`,
    "",
  ].join("\n");
}
