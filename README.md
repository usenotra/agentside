<p align="center"><img src="https://raw.githubusercontent.com/usenotra/agentside/main/logo-dark.svg" width="72" alt="Notra" /></p>

# Agentside by Notra

Agentside serves markdown versions of your pages to AI agents and lets you A/B test what they read. It is built on [Effect](https://effect.website) and works with any framework that uses the standard `Request` and `Response`.

[useagentside.com](https://useagentside.com) · [Docs](https://useagentside.com/docs)

```sh
bun add @usenotra/agentside
```

```ts
import { agentside, remote } from "@usenotra/agentside";

const md = agentside({
  routes: {
    "/": "# Acme\n\nWe make anvils.",
    "/pricing": () => buildPricingMarkdown(),
    "/blog/[slug]": ({ params }) => getPost(params.slug)?.markdown ?? null,
    "/docs/[...path]": remote(({ params }) => `https://cms.example.com/docs/${params.path}.md`),
  },
  variants: {
    "/pricing": [{ id: "pricing-b", vendors: ["OpenAI"], source: remote("https://cms.example.com/pricing-b.md") }],
  },
});

export default {
  fetch: (request: Request) => md.handle(request, () => renderHtml(request)),
};
```

An agent gets markdown when it asks for `/pricing.md`, sends `Accept: text/markdown` or has the user agent of a known AI agent. Agentside recognises about 90 of them, including coding agents such as Claude Code, Cursor, GitHub Copilot and OpenCode, and AI search crawlers such as OAI-SearchBot and PerplexityBot. You can change that list with `agents: { include: ["curl/"], exclude: ["PerplexityBot"] }`.

Training crawlers such as GPTBot, ClaudeBot and CCBot get your HTML, because [public training pipelines such as FineWeb skip markdown pages](https://useagentside.com/docs/negotiation#training-crawlers). Browsers get your HTML too, with a `Link: </pricing.md>; rel="alternate"` header that points to the markdown.

The markdown version of a page is called its twin, and every twin has a `rel="canonical"` link back to the page. If you pass `llms: { title: "Acme" }`, `handle` also builds `/llms.txt` and `/llms-full.txt` from your routes and links to `/llms.txt` from every page with `rel="describedby"`.

## Why not Dualmark?

Agentside covers what [Dualmark](https://github.com/dodopayments/dualmark) does and differs in the ways below. The [benchmarks](#benchmarks) compare the speed of both, along with agent-readable.

- **It does less work per request.** A keyword check picks the few agent patterns worth running, and routes without parameters are looked up in a map. Rendered markdown is cached, and concurrent requests for the same twin share one render.
- **A broken twin doesn't break the page.** When a twin throws, times out or doesn't exist, an agent that asked for the page gets the HTML instead. A request for the `.md` URL itself gets a 404, or a 503 with `Retry-After` if the twin failed.
- **Markdown can come from another server.** `remote()` fetches it from a CMS or another deployment, with a timeout and with retries on network errors and 5xx responses.
- **Markdown can come from your HTML.** If you have no markdown, `fromHtml()` fetches the page from your `siteUrl` and converts it at request time. The result is cached like any other twin, and failed fetches are retried. Pages marked `noindex` get no twin unless you pass `includeNoindex: true`.
- **Each agent can get its own variant.** You can show ChatGPT one version and Claude another, and an agent gets the original if its variant fails. The `X-Agentside-Variant` header names the variant in every response, and `onServe` runs each time one is served.
- **It runs outside Next.js.** The same handler works in TanStack Start, Astro, Hono, [Farm.js](https://useagentside.com/docs/frameworks/farmjs), Next.js middleware, Bun and Workers. If your framework has no middleware, as with [Vessel](https://useagentside.com/docs/frameworks/vessel), `proxy()` from `@usenotra/agentside/node` runs Agentside in front of your server.
- **Errors are typed.** `@usenotra/agentside/effect` exports the Effect program with its `NotFound`, `RenderFailed`, `RemoteFailed` and `SourceTimeout` errors.

If you use Gauge's agent-readable today, follow [Migrating from agent-readable](https://useagentside.com/docs/migrating-from-agent-readable).

## Benchmarks

`bun run bench` compares the current version of Agentside with [agent-readable](https://github.com/gauge-sh/agent-readable) 0.5.0, using its runtime handler with `userAgents: true`, and with `@dualmark/core` and `@dualmark/nextjs` 0.11.0. The numbers below are medians of three runs on Bun 1.4.5 and an Apple M5, and lower is better.

| Scenario | Dualmark by Dodo Payments | agent-readable by Gauge | Agentside |
| --- | --- | --- | --- |
| Agent detection, browser user agent | 616 ns | 351 ns | 189 ns |
| Agent detection, ChatGPT-User | 113 ns | 152 ns | 167 ns |
| Accept negotiation, browser header | 448 ns | 391 ns | 2.8 ns |
| Unicode normalisation, 5 KB of markdown | 22.7 µs | not supported | 1.27 µs |
| Browser request that gets HTML | 1.92 µs | 2.48 µs | 1.18 µs |
| Agent request, route 200 of 200 | 38.5 µs | 1.97 µs | 2.35 µs (11.0 µs without cache) |
| `.md` request on a parameterised route | 38.4 µs | 2.08 µs | 1.55 µs (10.0 µs without cache) |

In the detection rows, every iteration uses a different user agent, so no library can reuse an earlier result. Each one is the real user agent plus a counter that matches no pattern.

When a twin is cached, Agentside answers from a map without running Effect. agent-readable is still faster on the agent request row, and it is faster on both markdown rows when Agentside's cache is off. It returns the resolver's string unchanged, while Agentside also normalises Unicode, counts tokens, picks a variant and falls back to the HTML page when the resolver fails.

Agentside checks about 90 agent patterns and Dualmark checks 24. Dualmark and agent-readable recognise ChatGPT-User faster, and Agentside is faster at ruling out a browser.

The same script also compares what happens when something fails:

| Situation | Dualmark by Dodo Payments | agent-readable by Gauge | Agentside |
| --- | --- | --- | --- |
| Agent requests a page whose render throws | throws | throws | HTML page (200) |
| Agent requests a page with no markdown twin | 404 | 404 | HTML page (200) |
| `.md` request whose render throws | throws | throws | 503 markdown with `Retry-After` |
| `.md` request whose remote source hangs | not supported | not supported | 503 after the timeout |

### HTML to markdown

`prerenderHtml` and `htmlToMarkdown` use a built-in HTML parser and markdown writer, so `effect` is the only package Agentside depends on. `bun run --cwd bench html [dir or site]` compares them with version 0.3.5, which used `node-html-parser` and `node-html-markdown`:

| Corpus | 0.3.5 | Built-in | Speedup |
| --- | --- | --- | --- |
| This site, 21 pages (1.3 MB of HTML) | 23.8 ms | 8.1 ms | 2.9x |
| aiinbx.com, 38 pages (4.5 MB of HTML) | 120.9 ms | 28.8 ms | 4.2x |
| Largest aiinbx.com page (339 KB) | 12.8 ms | 2.3 ms | 5.6x |
| usenotra.com, 143 pages (24.6 MB of HTML) | 299.8 ms | 89.1 ms | 3.4x |
| Largest usenotra.com page (1.1 MB) | 11.0 ms | 2.5 ms | 4.4x |

The change also removed 12 extra packages, which took up 2.6 MB when installed.

## Prerendering

`prerender` from `@usenotra/agentside/build` writes every twin to a file at build time, so a CDN can serve `/pricing.md` without running any code. A twin that returns `null` is skipped, but if any twin throws, the build fails and lists every path that failed.

```ts
import { prerender } from "@usenotra/agentside/build";

await prerender({ routes }, { outDir: "dist/client", paths: ["/", "/pricing", "/blog/hello"] });
```

`paths` defaults to every route without parameters, so list the pages of parameterised routes yourself. The files only answer requests for `.md` URLs, which means you should keep `handle` in front of your app to answer agents on the page URL, or add CDN rewrites that send those requests to the `.md` file.

## Converting a static site

If your pages are static, you don't need to write any markdown. Run `prerenderHtml` after your build, and it converts the `<main>` of every `.html` file to markdown and writes the result next to the page as `.md`. Pages without a `<main>` use their `<article>`, or else their `<body>`. With the `llms` option it also writes `llms.txt` and `llms-full.txt`.

```ts
import { prerenderHtml } from "@usenotra/agentside/build";

await prerenderHtml({
  dir: "dist",
  siteUrl: "https://example.com",
  exclude: ["/admin"],
  llms: { title: "Acme", description: "We make anvils." },
});
```

You can mark up the HTML to control what agents read:

| Markup | Result |
| --- | --- |
| `data-ai-ignore` | The element and everything in it is left out |
| `data-ai-content="..."` | The element is replaced by the markdown in the attribute, useful for charts, widgets and images |
| `data-ai-only`, usually with `hidden` | The element is kept in the markdown and removed from the `.html` file, so only agents read it |
| `<table>` | A GFM table |
| `<dl>` | A list of `**term**: definition` pairs |
| `<aside aria-label="Tip">` (a callout) | A blockquote that starts with `**Tip**` |
| `<summary>` and `<figcaption>` | `**Summary**` and `_Caption_` paragraphs |
| A link wrapping a heading and text (a card) | `### [Heading](url)` at the heading's own level, then the text |
| `<pre>` code blocks, including Shiki output | A fenced block with its line breaks and language |
| A heading that links to itself | The heading without the link |
| A Suspense boundary streamed later in the page | The real content, where the fallback was |
| `<nav>` anywhere, `<footer>` outside `<main>`, decorative images without `alt`, scripts, styles, form fields and short action buttons such as Copy | Left out |

These options control which content is converted:

- `excludeSelectors: [".cookie-banner", "a.edit-link"]` leaves those elements out of the markdown and doesn't change the HTML.
- `includeNoindex: true` converts pages whose `<meta name="robots">` says `noindex` or `none`. By default they get no `.md` file and stay out of `llms.txt`.
- `title: false` stops Agentside from adding a heading when the converted content has no `<h1>`. By default it adds the page's `<h1>` or `<title>`.
- `frontmatter: true` starts each file with the page's `title`, `description` and `url`, which tells an agent where the file came from.
- `normalize: true` replaces typographic Unicode with ASCII.

These options control links and images:

- `siteUrl` makes every link and image URL absolute.
- `resolveUrl: (url) => string` rewrites each URL itself instead of using `siteUrl`, for example to load images from a CDN.
- `dataImages: false` replaces inline PNG, JPEG, GIF, WebP and AVIF images with their `alt` text. By default they are kept, and all other `data:` URLs are removed.

`llms.txt` links to `llms-full.txt` under its description and groups pages into `##` sections by the first segment of their path. You can name a section yourself with `llms: { sections: { "/legal": "Legal" } }`. If any page can't be converted, the build fails and lists every path that failed.

To convert a single page, call `htmlToMarkdown(html, options)`. Import it from `@usenotra/agentside/html` if you don't want to load Effect.

### Serving agents from the CDN

Requests for static pages on Vercel never reach a function, so the routing layer has to decide who gets markdown. `vercelRoutes()` returns a `routes` array for `vercel.json`, which Vercel applies before it looks for a static file. Requests with `Accept: text/markdown` and requests from known search and user-action agents then get the `.md` file, even though the HTML page exists:

```ts
import { vercelRoutes } from "@usenotra/agentside/build";

await Bun.write("vercel.json", JSON.stringify(vercelRoutes(), null, 2));
```

The routes set these headers, so the CDN never sends cached HTML to an agent:

- Markdown responses get `Content-Type: text/markdown`, `Vary: Accept, User-Agent` and `X-Agentside-Variant: control`.
- Responses on `.md` URLs also get `X-Robots-Tag: noindex`.
- HTML pages get `Vary: Accept, User-Agent` and a `Link` header that points to their twin.

If only some pages have a twin, pass their paths to `vercelRoutes()`, for example `pages.map((page) => page.path)` with the pages that `prerenderHtml` returns. Vercel doesn't allow `routes` in the same `vercel.json` as `rewrites`, `redirects`, `headers`, `cleanUrls` or `trailingSlash`.

Some framework adapters write Vercel's Build Output API and don't use `vercel.json` for routing, including `@astrojs/vercel`, SvelteKit's `adapter-vercel` and Nuxt's `vercel` preset. With those, run `applyVercelBuildOutput({ paths })` after the build, and it adds the same routes to `.vercel/output/config.json` before `{ "handle": "filesystem" }`.

On Netlify, run `writeNetlifyEdgeFunction({ paths })` after the build. It writes an edge function to `.netlify/v1/edge-functions/agentside.js` that follows the same rules and sets the same headers as the Vercel routes, and it doesn't change `netlify.toml` or `_redirects`. Unlike on Vercel, a page without a `.md` file falls back to HTML, and the `.md` headers are only set when the file exists.

By default, `handle` follows the same rule as the CDN and serves markdown whenever `Accept` mentions `text/markdown`, so static pages and pages rendered on demand behave the same way. If you don't use CDN rules, `accept: "q-value"` makes `handle` compare q-values instead.

### Browsers on .md URLs

When a person opens a link to `/pricing.md`, the browser normally downloads the file or shows it as plain text. With `browserView: true`, browsers get a readable HTML page that shows the same markdown agents read. The page supports light and dark mode, has clickable links and a link back to the original page, and blocks scripts with a `Content-Security-Policy`. Agents, `curl` and any request that asks for `text/markdown` still get the raw markdown from the same URL.

Set the option on `agentside()` for pages rendered on demand. For static pages, set it on `prerenderHtml` and on whichever of `vercelRoutes`, `applyVercelBuildOutput` or `writeNetlifyEdgeFunction` you use.

## Checking a deployment

```sh
npx @usenotra/agentside check https://example.com/pricing
```

This requests the live page as a browser, as an agent, with `Accept: text/markdown` and at its `.md` URL. It then reports whether browsers get HTML and agents get the twin, whether caches vary on `Accept`, and whether the canonical link, the alternate link and `llms.txt` are in place. The command exits with `1` if any check fails, so you can use it to block a deploy.

`--llms` checks the first 20 pages that `/llms.txt` lists, and `--limit` changes that number. `--header` adds a request header such as `x-vercel-protection-bypass`. To get the same report in code, call `check()` from `@usenotra/agentside/build`.

## Repository

| Path | What |
| --- | --- |
| `packages/agentside` | The SDK, published to npm as `@usenotra/agentside` |
| `apps/web` | Marketing site (Astro) |
| `apps/docs` | Documentation (Blume) |
| `bench` | Benchmarks against Dualmark and agent-readable |
| `docs/research/ab-testing.md` | Research on A/B testing agent content |

```sh
bun install
bun run build
bun run bench
```

## Releasing

To release a version, bump `version` in `packages/agentside/package.json` and merge to `main`. The publish workflow builds the tarball in one job and stages it on npm from a second job that only has the `id-token: write` permission it needs for trusted publishing with provenance, so the repository stores no npm token. A maintainer then approves the staged release on npmjs.com before it goes live.
