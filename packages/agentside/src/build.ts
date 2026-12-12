import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

import * as Checks from "./check.js";
import * as Programs from "./prerender.js";
import { describeError } from "./prerender.js";
import { PrerenderFailed } from "./errors.js";
import type { AgentsideConfig, CheckOptions, CheckReport, PrerenderedPage, PrerenderHtmlOptions, PrerenderOptions, PrerenderResult } from "./types.js";
import * as Netlify from "./netlify.js";
import * as Vercel from "./vercel.js";

export { formatReport } from "./check.js";
export { htmlToMarkdown } from "./html.js";
export { llmsFullTxt, llmsTxt } from "./llms.js";
export { vercelRoutes, type VercelRoutesOptions } from "./vercel.js";
export { netlifyEdgeFunction, type NetlifyEdgeFunctionOptions, type WriteNetlifyEdgeFunctionOptions } from "./netlify.js";
export type { CheckOptions, CheckReport, CheckResult, CheckStatus, PageCheck, PrerenderOptions, PrerenderResult } from "./types.js";

function toError(error: { readonly _tag: string; readonly message?: string; readonly path?: string; readonly cause?: unknown }) {
  if (error instanceof PrerenderFailed) {
    const lines = error.failures.map((failure) => `${failure.path}: ${failure.reason}`);
    return new Error(`agentside: ${error.failures.length} page(s) failed\n${lines.join("\n")}`);
  }
  return new Error(`agentside: ${describeError(error)}`);
}

function run<A, E extends { readonly _tag: string; readonly message?: string; readonly path?: string; readonly cause?: unknown }>(effect: Effect.Effect<A, E>): Promise<A> {
  return Effect.runPromise(effect.pipe(Effect.catch((error) => Effect.die(toError(error)))));
}

export function prerender(config: AgentsideConfig, options: PrerenderOptions): Promise<PrerenderResult> {
  return run(Programs.prerender(config, options).pipe(Effect.provide(FetchHttpClient.layer)));
}

export function prerenderHtml(options: PrerenderHtmlOptions): Promise<PrerenderedPage[]> {
  return run(Programs.prerenderHtml(options));
}

export function applyVercelBuildOutput(
  options?: { readonly outputDir?: string; readonly paths?: readonly string[] } & Vercel.VercelRoutesOptions
): Promise<void> {
  return run(Vercel.applyVercelBuildOutput(options));
}

export function writeNetlifyEdgeFunction(options?: Netlify.WriteNetlifyEdgeFunctionOptions): Promise<string> {
  return run(Netlify.writeNetlifyEdgeFunction(options));
}

export function check(url: string, options?: CheckOptions): Promise<CheckReport> {
  return run(Checks.check(url, options));
}
