<p align="center"><img src="https://raw.githubusercontent.com/usenotra/agentside/main/logo-dark.svg" width="72" alt="Notra" /></p>

# Agentside by Notra

Serve markdown versions of your pages to AI agents and A/B test what they read. Built on [Effect](https://effect.website), works with any framework that speaks `Request` and `Response`.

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

Agents get markdown when they ask for `/pricing.md`, send `Accept: text/markdown` or identify as a known AI agent: about 90 patterns covering coding agents (Claude Code, Cursor, GitHub Copilot, OpenCode) and AI search crawlers (OAI-SearchBot, PerplexityBot). `agents: { include: ["curl/"], exclude: ["PerplexityBot"] }` adds or removes agents. Training crawlers (GPTBot, ClaudeBot, CCBot) get your HTML, because [public training pipelines such as FineWeb skip markdown pages](https://useagentside.com/docs/negotiation#training-crawlers). Everyone else gets your HTML with a `Link: </pricing.md>; rel="alternate"` header.

Twins carry a `rel="canonical"` link back to their page. Pass `llms: { title: "Acme" }` and `handle` also serves `/llms.txt` and `/llms-full.txt` built from your routes, linked from every page with `rel="describedby"`.

## Why not Dualmark?

Agentside does what [Dualmark](https://github.com/dodopayments/dualmark) does, with these differences:

- **Faster.** Agent detection is a keyword prefilter that picks the few patterns worth running, routes are a map lookup and rendered markdown is cached with concurrent requests deduped. See the benchmarks below.
- **Failures don't break pages.** A twin that throws, times out or doesn't exist falls back to the HTML page for agents that accept HTML. An explicit `.md` request gets a 404 or a 503 with `Retry-After` rather than an unhandled exception.
- **Remote sources.** `remote()` fetches markdown from a CMS or another deployment, with a timeout and retries on 5xx and network errors.
- **Twins from your HTML.** `fromHtml()` converts a page's own HTML at request time for sites with no markdown, cached and retried like any other source. It fetches pages from the `siteUrl` option.
- **Per-agent variants.** Show ChatGPT one version and Claude another, with automatic fallback to the original if the variant fails. Every response says which variant it served (`X-Agentside-Variant`) and `onServe` reports each exposure.
- **Not tied to Next.js.** One fetch-standard handler for TanStack Start, Astro, Hono, Next.js middleware, Bun and Workers.
- **Typed errors.** `@usenotra/agentside/effect` exposes the Effect program and its `NotFound`, `RenderFailed`, `RemoteFailed` and `SourceTimeout` errors.

Coming from Gauge's agent-readable instead? See [Migrating from agent-readable](https://useagentside.com/docs/migrating-from-agent-readable).

## Benchmarks

`bun run bench` compares the current agentside with [agent-readable](https://github.com/gauge-sh/agent-readable) 0.5.0 (runtime handler, `userAgents: true`) and `@dualmark/core` and `@dualmark/nextjs` 0.11.0 on Bun 1.4.5 (Apple M5). Numbers are medians of three runs, and lower is better.

| Scenario | Dualmark by Dodo Payments | agent-readable by Gauge | Agentside |
| --- | --- | --- | --- |
| Agent detection, browser user agent | 616 ns | 351 ns | 189 ns |
| Agent detection, ChatGPT-User | 113 ns | 152 ns | 167 ns |
| Accept negotiation, browser header | 448 ns | 391 ns | 2.8 ns |
| Unicode normalisation, 5 KB of markdown | 22.7 µs | not supported | 1.27 µs |
| Browser request that gets HTML | 1.92 µs | 2.48 µs | 1.18 µs |
| Agent request, route 200 of 200 | 38.5 µs | 1.97 µs | 2.35 µs (11.0 µs without cache) |
| `.md` request on a parameterised route | 38.4 µs | 2.08 µs | 1.55 µs (10.0 µs without cache) |

The detection rows give every iteration a different user agent, the real one plus a counter suffix that matches no pattern, so no library can reuse a result from a repeated input.

A cache hit skips Effect entirely and answers from a plain map. On the agent request row agent-readable is faster even than a cache hit, and without the cache it is faster on both markdown rows, since it returns the resolver's string as it is, with no Unicode normalisation, token count, variants or fallback to the HTML page when the resolver fails.

Agentside checks about 90 agent patterns to Dualmark's 24. Dualmark and agent-readable are faster at recognising ChatGPT-User, and Agentside is faster at ruling out a browser.

Failure behaviour from the same script:

| Situation | Dualmark by Dodo Payments | agent-readable by Gauge | Agentside |
| --- | --- | --- | --- |
| Agent requests a page whose render throws | throws | throws | HTML page (200) |
| Agent requests a page with no markdown twin | 404 | 404 | HTML page (200) |
| `.md` request whose render throws | throws | throws | 503 markdown with `Retry-After` |
| `.md` request whose remote source hangs | not supported | not supported | 503 after the timeout |

### HTML to markdown

`prerenderHtml` and `htmlToMarkdown` use a built-in HTML parser and markdown writer, so the package depends on nothing but `effect`. `bun run --cwd bench html [dir or site]` compares it with 0.3.5, which used `node-html-parser` and `node-html-markdown`:

| Corpus | 0.3.5 | Built-in | Speedup |
| --- | --- | --- | --- |
| This site, 21 pages (1.3 MB of HTML) | 23.8 ms | 8.1 ms | 2.9x |
| aiinbx.com, 38 pages (4.5 MB of HTML) | 120.9 ms | 28.8 ms | 4.2x |
| Largest aiinbx.com page (339 KB) | 12.8 ms | 2.3 ms | 5.6x |
| usenotra.com, 143 pages (24.6 MB of HTML) | 299.8 ms | 89.1 ms | 3.4x |
| Largest usenotra.com page (1.1 MB) | 11.0 ms | 2.5 ms | 4.4x |

Installing the package also dropped from 12 extra packages and 2.6 MB to none.

## Prerendering

`@usenotra/agentside/build` writes every twin to a static file at build time, so a CDN can serve `/pricing.md` without running any code. A twin that throws fails the build and lists every failing path; a twin that returns `null` is skipped.

```ts
import { prerender } from "@usenotra/agentside/build";

await prerender({ routes }, { outDir: "dist/client", paths: ["/", "/pricing", "/blog/hello"] });
```

`paths` defaults to every route without parameters. Keep `handle` in front for `Accept` and user agent negotiation, or add CDN rewrites that send those requests to the `.md` file.

## Static sites: convert your built HTML

If your pages are static, you don't need to write any markdown. After your build, `prerenderHtml` reads every `.html` file, converts the page's `<main>` (falling back to `<article>` and `<body>`) to markdown and writes it next to the page as `.md`. With the `llms` option, it also writes `llms.txt` and `llms-full.txt`.

```ts
import { prerenderHtml } from "@usenotra/agentside/build";

await prerenderHtml({
  dir: "dist",
  siteUrl: "https://example.com",
  exclude: ["/admin"],
  llms: { title: "Acme", description: "We make anvils." },
});
```

Mark up the HTML to control what agents read:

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
| `<nav>` anywhere, `<footer>` outside `<main>`, decorative images without `alt`, scripts, styles, forms and buttons | Left out |

`excludeSelectors: [".cookie-banner", "a.edit-link"]` leaves site chrome out of the markdown without touching the HTML. Pages whose `<meta name="robots">` says `noindex` or `none` get no `.md` and stay out of `llms.txt`; pass `includeNoindex: true` to convert them anyway. `frontmatter: true` starts each `.md` with the page's `title`, `description` and `url`, so an agent reading the file on its own knows where it came from.

`llms.txt` links to `llms-full.txt` under its description and groups pages into `##` sections by their first path segment, and `llms: { sections: { "/legal": "Legal" } }` overrides a section by path prefix. Pass `normalize: true` to replace typographic Unicode with ASCII. Links and images become absolute when you pass `siteUrl`, and a page that fails to convert fails the build with every failing path listed. `htmlToMarkdown(html, options)` is exported too if you want to convert a single page. When the selected content has no `<h1>`, it starts with the page's `<h1>` or `<title>` as a heading; pass `title: false` when you add your own. Import it from `@usenotra/agentside/html` to convert without loading Effect. `resolveUrl: (url) => string` rewrites every link and image URL instead of resolving it against `siteUrl`, for example to point images at a CDN. Inline `data:image/png`, `jpeg`, `gif`, `webp` and `avif` images are kept; pass `dataImages: false` to replace them with their `alt` text. Other `data:` URLs are always dropped.

### Negotiating at the CDN

Static pages on Vercel never reach a function, so negotiation has to happen in the routing layer. `vercelRoutes()` returns a `routes` array for `vercel.json`. Vercel runs `routes` before the static file lookup, so they send `Accept: text/markdown` and known search and user-action agents to the `.md` file even though the HTML page exists:

```ts
import { vercelRoutes } from "@usenotra/agentside/build";

await Bun.write("vercel.json", JSON.stringify(vercelRoutes(), null, 2));
```

Markdown responses get `Content-Type: text/markdown`, `Vary: Accept, User-Agent` and `X-Agentside-Variant: control`, `.md` URLs also get `X-Robots-Tag: noindex`, and HTML pages get a `Link` header to their twin plus `Vary: Accept, User-Agent`, so the CDN cache never serves cached HTML to an agent. Pass the list of paths (for example `pages.map((page) => page.path)` from `prerenderHtml`) to rewrite only pages that have a twin. `routes` can't be combined with `rewrites`, `redirects`, `headers`, `cleanUrls` or `trailingSlash` in the same `vercel.json`.

Framework adapters that write the Build Output API (`@astrojs/vercel`, SvelteKit's `adapter-vercel`, Nuxt's `vercel` preset) don't use `vercel.json` for this. Run `applyVercelBuildOutput({ paths })` after their build instead; it inserts the same routes into `.vercel/output/config.json` before `{ "handle": "filesystem" }`.

On Netlify, run `writeNetlifyEdgeFunction({ paths })` after the build. It writes a self-contained edge function to `.netlify/v1/edge-functions/agentside.js` that makes the same decisions and sets the same headers as the Vercel routes, except that a page without a `.md` file falls back to HTML and `.md` headers are only set when the file exists. It doesn't touch `netlify.toml` or `_redirects`.

`handle` serves markdown whenever `Accept` mentions `text/markdown` by default, the same rule as the CDN, so static and on-demand pages agree. Set `accept: "q-value"` for strict q-value negotiation when no CDN rules are involved.

### Browsers on .md URLs

A person who clicks a link to `/pricing.md` normally gets a file download or unstyled text. Set `browserView: true` on `agentside()`, or on `prerenderHtml` plus `vercelRoutes`, `applyVercelBuildOutput` or `writeNetlifyEdgeFunction`, and browsers get a readable page instead: the markdown exactly as agents read it, in light or dark mode, with shaded headings and code, clickable links, a link back to the HTML page and a `Content-Security-Policy` that blocks scripts. Agents, `curl` and any request that asks for `text/markdown` keep getting raw markdown from the same URL.

## Verify a deployment

```sh
npx @usenotra/agentside check https://example.com/pricing
```

Requests the live page as a browser, as an agent, with `Accept: text/markdown` and at its `.md` URL, then reports whether browsers get HTML, agents get the twin, caches vary on `Accept`, and the canonical and alternate links and `llms.txt` are in place. It exits with `1` on any failure so it can gate a deploy. `--llms` checks the pages `/llms.txt` lists (the first 20 unless you raise `--limit`), `--header` adds headers such as `x-vercel-protection-bypass`, and `check()` from `@usenotra/agentside/build` returns the same report in code.

## Repository

| Path | What |
| --- | --- |
| `packages/agentside` | The SDK, published to npm as `@usenotra/agentside` |
| `apps/web` | Marketing site (Astro) |
| `apps/docs` | Documentation (Blume) |
| `bench` | Benchmarks against Dualmark |
| `docs/research/ab-testing.md` | Research on A/B testing agent content |

```sh
bun install
bun run build
bun run bench
```

## Releasing

Bump `version` in `packages/agentside/package.json` and merge to `main`. The publish workflow builds the tarball in one job and publishes it from another that only has `id-token: write`, using npm trusted publishing with provenance and `npm stage publish`, so a maintainer approves the staged release on npmjs.com before it goes live. No npm token is stored in the repository.
