import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";

import { Effect, Schema } from "effect";

import { createAgentDetector, createTwinDetector } from "./agents.js";
import { FileFailed, InvalidConfig } from "./errors.js";
import type { AgentsOptions } from "./types.js";
import { VIEWER_CSP } from "./viewer.js";

export interface VercelRoutesOptions {
  /** The same agent options as `agentside({ agents })`, so static and on-demand pages detect the same user agents. */
  readonly agents?: AgentsOptions | false;
  readonly siteUrl?: string;
  readonly llms?: boolean;
  readonly browserView?: boolean;
}

// Vercel header conditions take a regex without flags, so letters are matched in both cases by hand, the way
// `handle` matches Accept case-insensitively.
function caseless(value: string) {
  return value.replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);
}

const MARKDOWN_TYPE = `${caseless("text/")}(${caseless("x-")})?${caseless("markdown")}`;

// Like `caseless`, for a regex source: escapes, character classes and group modifiers stay as they are.
function caseInsensitive(source: string) {
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i] ?? "";
    if (char === "\\") {
      out += char + (source[i + 1] ?? "");
      i++;
    } else if (inClass) {
      if (char === "]") inClass = false;
      out += char;
    } else if (char === "[") {
      inClass = true;
      out += char;
    } else if (char === "(" && source[i + 1] === "?") {
      // Group modifiers such as (?: or (?<name> pass through untouched.
      const end = source[i + 2] === "<" ? source.indexOf(">", i) + 1 : i + 3;
      out += source.slice(i, end);
      i = end - 1;
    } else {
      const lower = char.toLowerCase();
      const upper = char.toUpperCase();
      out += lower === upper ? char : `[${lower}${upper}]`;
    }
  }
  return out;
}

export function cdnAgentPatterns(agents: AgentsOptions | false | undefined) {
  if (agents === false) return { known: null, twin: null };
  // Google-Extended and Applebot-Extended are robots.txt tokens, never sent as user agents.
  const options = { ...agents, exclude: [...(agents?.exclude ?? []), "Google-Extended", "Applebot-Extended"] };
  return { known: createAgentDetector(options).pattern, twin: createTwinDetector(options).pattern };
}

export function vercelRoutes(paths?: readonly string[], options: VercelRoutesOptions = {}) {
  const { known, twin } = cdnAgentPatterns(options.agents);
  const conditions = [
    {
      has: [{ type: "header", key: "accept", value: `.*${MARKDOWN_TYPE}.*` }],
      missing: [
        { type: "header", key: "accept", value: `^.*${MARKDOWN_TYPE}\\s*;[^,]*[qQ]\\s*=\\s*0(\\.0*)?\\s*([,;].*)?$` },
      ],
    },
    ...(twin ? [{ has: [{ type: "header", key: "user-agent", value: `.*(?:${caseInsensitive(twin)}).*` }] }] : []),
  ];
  // noindex only on .md URLs: on the page URL the twin is the page itself for AI search crawlers, and a crawler
  // that honors the header could drop the page from its index.
  // Static twins have no variants, so they always serve control, matching what `handle` sends.
  const markdownHeaders = {
    "Content-Type": "text/markdown; charset=utf-8",
    Vary: "Accept, User-Agent",
    "X-Agentside-Variant": "control",
  };
  const origin = (options.siteUrl ?? "").replace(/\/+$/, "");
  const links = (...values: string[]) => [...values, ...(options.llms ? ['</llms.txt>; rel="describedby"; type="text/plain"'] : [])].join(", ");
  const markdownAt = (page: string) => ({ ...markdownHeaders, Link: links(`<${origin}${page}>; rel="canonical"`) });
  const markdownUrlAt = (page: string) => ({ ...markdownAt(page), "X-Robots-Tag": "noindex" });
  const nested = paths?.filter((path) => path !== "/").map((path) => path.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const indexParents = paths
    ?.filter((path) => path !== "/" && !paths.includes(`${path}/index`))
    .map((path) => path.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pagePattern = nested ? `(${nested.join("|")})` : "((?!.*\\.).*[^/])";
  const viewerCondition = {
    has: [{ type: "header", key: "accept", value: `^\\s*${caseless("text/html")}\\s*([;,].*)?$` }],
    missing: [
      { type: "header", key: "accept", value: `.*${caseless("markdown")}.*` },
      { type: "header", key: "accept", value: `^\\s*${caseless("text/html")}\\s*;[^,]*[qQ]\\s*=\\s*0(\\.0*)?\\s*([,;].*)?$` },
      ...(known ? [{ type: "header", key: "user-agent", value: `.*(?:${caseInsensitive(known)}).*` }] : []),
    ],
  };
  const viewerAt = (src: string, page: string, dest: string) => ({
    src,
    ...viewerCondition,
    dest,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      Vary: "Accept, User-Agent",
      "X-Agentside-Variant": "control",
      "X-Robots-Tag": "noindex",
      "Content-Security-Policy": VIEWER_CSP,
      Link: links(`<${origin}${page}>; rel="canonical"`),
    },
  });
  const viewers = options.browserView
    ? [
        ...(paths?.includes("/") ? [viewerAt("^/index\\.md$", "/", "/index.md.html")] : []),
        ...(nested && nested.length > 0 ? [viewerAt(`^/(${nested.join("|")})\\.md$`, "/$1", "/$1.md.html")] : []),
      ]
    : [];
  const redirect = (src: string, location: string) => ({ src, status: 308, headers: { Location: location } });
  const routes = [
    ...(!paths || paths.includes("/") ? [redirect("^/+\\.md$", "/index.md")] : []),
    ...(!nested
      ? [redirect("^/+([^/\\\\].*?)/+\\.md$", "/$1.md")]
      : nested.length > 0
        ? [redirect(`^/(${nested.join("|")})/+\\.md$`, "/$1.md")]
        : []),
    ...(indexParents && indexParents.length > 0 ? [redirect(`^/(${indexParents.join("|")})/+index\\.md$`, "/$1.md")] : []),
    ...viewers,
    ...(!paths || paths.includes("/") ? [{ src: "^/index\\.md$", headers: markdownUrlAt("/"), continue: true }] : []),
    ...(!nested
      ? [{ src: "^/(?!index\\.md$)(.+)\\.md$", headers: markdownUrlAt("/$1"), continue: true }]
      : nested.length > 0
        ? [{ src: `^/(${nested.join("|")})\\.md$`, headers: markdownUrlAt("/$1"), continue: true }]
        : []),
    ...(!paths || paths.includes("/")
      ? [
          {
            src: "^/$",
            headers: { Vary: "Accept, User-Agent", Link: links('</index.md>; rel="alternate"; type="text/markdown"') },
            continue: true,
          },
        ]
      : []),
    ...(!nested || nested.length > 0
      ? [
          {
            src: `^/${pagePattern}/?$`,
            headers: { Vary: "Accept, User-Agent", Link: links('</$1.md>; rel="alternate"; type="text/markdown"') },
            continue: true,
          },
        ]
      : []),
    ...conditions.flatMap((condition) => [
      ...(!paths || paths.includes("/")
        ? [{ src: "^/$", ...condition, dest: "/index.md", headers: markdownAt("/") }]
        : []),
      ...(!nested || nested.length > 0
        ? [{ src: `^/${pagePattern}/?$`, ...condition, dest: "/$1.md", headers: markdownAt("/$1") }]
        : []),
    ]),
  ];
  return { routes };
}

const Route = Schema.Record(Schema.String, Schema.Unknown);
const BuildOutputConfig = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ routes: Schema.optional(Schema.Array(Route)) }), [Route])
);

export const applyVercelBuildOutput = Effect.fn("Agentside.applyVercelBuildOutput")(function* (
  options: { readonly outputDir?: string; readonly paths?: readonly string[] } & VercelRoutesOptions = {}
) {
  const file = join(options.outputDir ?? ".vercel/output", "config.json");
  const text = yield* Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: (cause) => new FileFailed({ path: file, operation: "read", cause }),
  });
  const config = yield* Schema.decodeUnknownEffect(BuildOutputConfig)(text).pipe(
    Effect.mapError((issue) => new InvalidConfig({ message: `${file} is not a valid Build Output config: ${issue.message}` }))
  );
  const existing = config.routes ?? [];
  const filesystem = existing.findIndex((route) => route["handle"] === "filesystem");
  const insertAt = filesystem === -1 ? 0 : filesystem;
  const routes = [...existing.slice(0, insertAt), ...vercelRoutes(options.paths, options).routes, ...existing.slice(insertAt)];
  yield* Effect.tryPromise({
    try: () => writeFile(file, `${JSON.stringify({ ...config, routes }, null, 2)}\n`),
    catch: (cause) => new FileFailed({ path: file, operation: "write", cause }),
  });
});
