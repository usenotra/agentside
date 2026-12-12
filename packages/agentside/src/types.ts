export type Format = "html" | "markdown";

export type AgentPurpose = "training" | "search" | "user-action";

export interface Agent {
  readonly name: string;
  readonly vendor: string;
  readonly purpose: AgentPurpose;
}

export interface AgentDefinition {
  /** A literal user agent substring, or a regex (its flags are ignored; matching is case-insensitive). */
  readonly pattern: string | RegExp;
  readonly name: string;
  readonly vendor?: string;
  readonly purpose?: AgentPurpose;
}

export interface AgentsOptions {
  /** Keep the built-in list. Defaults to `true`. */
  readonly defaults?: boolean;
  /** Extra agents, as literal user agent substrings (such as `"curl/"`) or definitions. Checked before the built-in list. */
  readonly include?: readonly (string | AgentDefinition)[];
  /** Agent names to stop detecting, case-insensitive, such as `"GPTBot"`. */
  readonly exclude?: readonly string[];
}

export interface RenderContext {
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly request: Request;
  readonly agent: Agent | null;
}

export type Awaitable<T> = T | Promise<T>;

export type LocalSource = (context: RenderContext) => Awaitable<string | null | undefined>;

export interface RemoteSource {
  readonly _tag: "remote";
  readonly url: string | ((context: RenderContext) => string);
  readonly headers?: Readonly<Record<string, string>>;
}

export interface HtmlSource extends HtmlToMarkdownOptions {
  readonly _tag: "html";
  /** The page to fetch, absolute or relative to `siteUrl`. Defaults to the requested page's path. */
  readonly url?: string | ((context: RenderContext) => string);
  /** Renders the page's HTML in-process instead of fetching it. */
  readonly html?: (context: RenderContext) => Awaitable<string | null | undefined>;
  readonly headers?: Readonly<Record<string, string>>;
  /** Origins besides `siteUrl`'s that pages may be fetched from. */
  readonly origins?: readonly string[];
  /** Set by `fromHtml()` to `htmlToMarkdown`, so apps without HTML sources don't bundle the converter. */
  readonly convert: (html: string, options: HtmlToMarkdownOptions) => string;
}

export type Source = string | LocalSource | RemoteSource | HtmlSource;

export interface AgentMatcher {
  readonly agents?: readonly string[];
  readonly vendors?: readonly string[];
  readonly purposes?: readonly AgentPurpose[];
}

export interface Variant extends AgentMatcher {
  readonly id: string;
  readonly source: Source;
}

export interface ServeEvent {
  readonly path: string;
  readonly variant: string;
  readonly agent: Agent | null;
  readonly status: number;
  readonly cached: boolean;
  readonly durationMs: number;
}

export interface AgentsideConfig {
  readonly routes: Readonly<Record<string, Source>>;
  readonly variants?: Readonly<Record<string, readonly Variant[]>>;
  readonly skip?: readonly string[];
  /** Which user agents get markdown on ordinary URLs. `false` turns user agent detection off. */
  readonly agents?: AgentsOptions | false;
  readonly cache?: { readonly ttlMs?: number; readonly capacity?: number } | false;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly cacheControl?: string;
  /**
   * `X-Robots-Tag: noindex` on markdown responses. Unset: only on `.md` URLs and `twins.serve()`, not on markdown
   * that `handle` negotiates on the page URL. `true`: on every markdown response, for pages whose HTML is noindex
   * too. `false`: never.
   */
  readonly noindex?: boolean;
  readonly linkHeader?: boolean;
  readonly normalize?: boolean;
  readonly accept?: "q-value" | "contains";
  readonly siteUrl?: string;
  readonly llms?: RuntimeLlmsOptions | false;
  readonly onServe?: (event: ServeEvent) => void;
  readonly onError?: (error: unknown, path: string) => void;
}

export interface RuntimeLlmsOptions extends Omit<LlmsOptions, "siteUrl"> {
  readonly paths?: readonly string[] | ((request: Request) => Awaitable<readonly string[]>);
}

export interface HtmlToMarkdownOptions {
  readonly selector?: string;
  readonly siteUrl?: string;
  readonly excludeSelectors?: readonly string[];
}

export interface PrerenderHtmlOptions extends HtmlToMarkdownOptions {
  readonly dir: string;
  readonly outDir?: string;
  readonly exclude?: readonly string[];
  readonly llms?: LlmsOptions | false;
  readonly normalize?: boolean;
  readonly includeNoindex?: boolean;
  readonly frontmatter?: boolean;
}

export interface LlmsLink {
  readonly title: string;
  readonly url: string;
  readonly description?: string;
}

export interface LlmsOptions {
  readonly title: string;
  readonly description?: string | undefined;
  readonly siteUrl?: string | undefined;
  readonly sections?: Readonly<Record<string, string>> | undefined;
  readonly order?: readonly string[] | undefined;
  readonly links?: Readonly<Record<string, readonly LlmsLink[]>> | undefined;
  readonly full?: boolean | undefined;
}

export interface PrerenderedPage {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly markdown: string;
}

export interface PrerenderOptions {
  readonly outDir: string;
  readonly paths?: readonly string[];
  readonly siteUrl?: string;
}

export interface PrerenderResult {
  readonly written: readonly string[];
  readonly skipped: readonly string[];
}
