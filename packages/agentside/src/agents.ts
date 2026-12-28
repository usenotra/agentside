/*!
 * Most user agent patterns below come from @mintlify/agent-traffic 0.1.0
 * (https://github.com/mintlify/agent-traffic), used under the MIT License:
 *
 * Copyright (c) 2026 Mintlify, Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { Agent, AgentDefinition, AgentPurpose, AgentsOptions } from "./types.js";

type Entry = readonly [pattern: string, name: string, vendor: string, purpose: AgentPurpose];

// Patterns are case-insensitive regex sources. Order matters only where two
// patterns can match at the same position: the more specific one comes first.
const AGENTS: readonly Entry[] = [
  // Coding agents and assistants fetching a page for a user.
  ["^Claude-User \\(claude-code\\/[\\d.]+", "Claude Code", "Anthropic", "user-action"],
  ["^claude-code\\/[\\d.]+", "Claude Code", "Anthropic", "user-action"],
  ["^Cursor\\/[\\d.]+ \\(", "Cursor", "Cursor", "user-action"],
  ["\\bCursor\\/[\\d.]+ Chrome\\/[\\d.]+ Electron\\/", "Cursor", "Cursor", "user-action"],
  ["\\bGitHubCopilot[\\w-]*", "GitHub Copilot", "GitHub", "user-action"],
  ["\\bOpenCode-User\\/", "OpenCode", "OpenCode", "user-action"],
  ["^opencode[/-]", "OpenCode", "OpenCode", "user-action"],
  ["^KiroServer\\/", "Kiro", "Amazon", "user-action"],
  ["^Augment-WebFetch\\/", "Augment", "Augment Code", "user-action"],
  ["^QwenCode\\/[\\d.]+", "Qwen Code", "Alibaba", "user-action"],
  ["^qodercli(?:cn)?\\/[\\d.]+", "Qoder", "Alibaba", "user-action"],
  ["\\bZCode-WebFetch\\/", "ZCode", "Z.ai", "user-action"],
  ["^deepseek-harness\\/", "DeepSeek", "DeepSeek", "user-action"],
  ["^MiniMaxAgent\\b", "MiniMax Agent", "MiniMax", "user-action"],
  ["\\bGoogle-Jetski-Antigravity\\b", "Antigravity", "Google", "user-action"],
  ["\\bGoogleAgent-URLContext\\b", "GoogleAgent-URLContext", "Google", "user-action"],
  ["\\bGoogle-Agent\\b", "Google-Agent", "Google", "user-action"],
  ["\\bGoogle-NotebookLM\\b", "Google-NotebookLM", "Google", "user-action"],
  ["\\bGemini-Deep-Research\\b", "Gemini-Deep-Research", "Google", "user-action"],
  ["ChatGPT-User", "ChatGPT-User", "OpenAI", "user-action"],
  ["Claude-User", "Claude-User", "Anthropic", "user-action"],
  ["Claude-Web", "Claude-Web", "Anthropic", "user-action"],
  ["Perplexity-?User", "Perplexity-User", "Perplexity", "user-action"],
  ["MistralAI-User", "MistralAI-User", "Mistral", "user-action"],
  ["meta-externalfetcher", "Meta-ExternalFetcher", "Meta", "user-action"],
  ["\\bgrok-agent\\/", "grok-agent", "xAI", "user-action"],
  ["\\bExaUser\\/", "ExaUser", "Exa", "user-action"],
  ["\\bKimi-User\\/", "Kimi-User", "Moonshot AI", "user-action"],
  ["\\bShap-User\\/", "Shap-User", "Shap", "user-action"],
  ["\\bLiner-User\\/", "Liner-User", "Liner", "user-action"],
  ["\\bAmzn-User\\/", "Amzn-User", "Amazon", "user-action"],
  ["^amazon-Quick-on-behalf-of-[\\w-]+", "Amazon Quick", "Amazon", "user-action"],
  ["\\bAmazon-Bedrock-AgentCore-Browser\\b", "Amazon-Bedrock-AgentCore-Browser", "Amazon", "user-action"],
  ["^kagi-fetcher\\b", "kagi-fetcher", "Kagi", "user-action"],
  ["^Mozilla-Tabstack\\/", "Tabstack", "Mozilla", "user-action"],

  // Search and retrieval indexers.
  ["OAI-SearchBot", "OAI-SearchBot", "OpenAI", "search"],
  ["Claude-SearchBot", "Claude-SearchBot", "Anthropic", "search"],
  ["PerplexityBot", "PerplexityBot", "Perplexity", "search"],
  ["DuckAssistBot", "DuckAssistBot", "DuckDuckGo", "search"],
  ["YouBot", "YouBot", "You.com", "search"],
  ["\\bExaSearchBot\\/", "ExaSearchBot", "Exa", "search"],
  ["\\bShapBot\\/", "ShapBot", "Shap", "search"],
  ["\\bKimi-SearchBot\\/", "Kimi-SearchBot", "Moonshot AI", "search"],
  ["\\bMistralAI-Index\\/", "MistralAI-Index", "Mistral", "search"],
  ["\\bLinerBot\\/", "LinerBot", "Liner", "search"],
  ["\\bAmzn-SearchBot\\/", "Amzn-SearchBot", "Amazon", "search"],
  ["\\bPhindBot\\b", "PhindBot", "Phind", "search"],
  ["\\bLinkupBot\\/", "LinkupBot", "Linkup", "search"],
  ["\\bTavilyBot\\b", "TavilyBot", "Tavily", "search"],
  ["\\bFirecrawlAgent\\b", "FirecrawlAgent", "Firecrawl", "search"],
  ["^Context7-Crawler\\/", "Context7-Crawler", "Upstash", "search"],
  ["^Cloudflare-(?:AutoRAG|AI-Search)\\b", "Cloudflare-AI-Search", "Cloudflare", "search"],
  ["\\bAzureAI-SearchBot\\/", "AzureAI-SearchBot", "Microsoft", "search"],
  ["\\bGoogle-CloudVertexBot\\b", "Google-CloudVertexBot", "Google", "search"],
  ["^amazon-bedrock-knowledgebase-on-behalf-of-[\\w-]+", "Amazon Bedrock Knowledge Bases", "Amazon", "search"],
  ["^amazon-kendra\\b", "amazon-kendra", "Amazon", "search"],
  ["^amazon-QBusiness\\b", "amazon-QBusiness", "Amazon", "search"],
  ["\\batlassian-bot\\b", "atlassian-bot", "Atlassian", "search"],

  // Training crawlers.
  ["GPTBot", "GPTBot", "OpenAI", "training"],
  ["ClaudeBot", "ClaudeBot", "Anthropic", "training"],
  ["anthropic-ai", "Anthropic-ai", "Anthropic", "training"],
  ["Google-Extended", "Google-Extended", "Google", "training"],
  ["GoogleOther", "GoogleOther", "Google", "training"],
  ["Applebot-Extended", "Applebot-Extended", "Apple", "training"],
  ["meta-externalagent", "Meta-ExternalAgent", "Meta", "training"],
  ["\\bFacebookBot\\/", "FacebookBot", "Meta", "training"],
  ["\\bMistralAI-Training\\/", "MistralAI-Training", "Mistral", "training"],
  ["\\bKimiBot\\/", "KimiBot", "Moonshot AI", "training"],
  ["\\bcohere-training-data-crawler\\b", "cohere-training-data-crawler", "Cohere", "training"],
  ["cohere-ai", "cohere-ai", "Cohere", "training"],
  ["Amazonbot", "Amazonbot", "Amazon", "training"],
  ["Bytespider", "Bytespider", "ByteDance", "training"],
  ["CCBot", "CCBot", "Common Crawl", "training"],
  ["\\bElevenlabsCrawler\\/", "ElevenlabsCrawler", "ElevenLabs", "training"],
  ["\\bAi2Bot(?:-Dolma)?\\b", "Ai2Bot", "Ai2", "training"],
  ["Diffbot", "Diffbot", "Diffbot", "training"],
  ["ImagesiftBot", "ImagesiftBot", "ImageSift", "training"],
  ["Omgilibot", "Omgilibot", "Webz.io", "training"],
  ["^webzio-extended\\b", "webzio-extended", "Webz.io", "training"],
  ["\\bimg2(?:dataset|downloader)\\b", "img2dataset", "img2dataset", "training"],
  ["\\blaion-huggingface-processor\\b", "laion-huggingface-processor", "LAION", "training"],
  ["^ClueWeb-Crawler\\/", "ClueWeb-Crawler", "Carnegie Mellon University", "training"],
  ["\\bTimpibot\\/", "Timpibot", "Timpi", "training"],
  ["^ICC-Crawler\\/", "ICC-Crawler", "NICT", "training"],
  ["\\bVelenPublicWebCrawler\\b", "VelenPublicWebCrawler", "Velen", "training"],
  ["\\bSBIntuitionsBot\\/", "SBIntuitionsBot", "SB Intuitions", "training"],
];

const MAX_REMEMBERED = 1000;
const MAX_REMEMBERED_LENGTH = 512;

interface Compiled {
  readonly source: string;
  readonly agent: Agent;
}

export interface AgentDetector {
  readonly detect: (userAgent: string | null | undefined) => Agent | null;
  readonly agents: readonly Agent[];
  /** One case-insensitive regex source matching every detected user agent, or null when nothing is detected. */
  readonly pattern: string | null;
}

const escapeLiteral = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function compileDefinition(definition: string | AgentDefinition): Compiled {
  if (typeof definition === "string") {
    if (!definition.trim()) throw new Error("agentside: agents.include tokens must not be empty");
    return { source: escapeLiteral(definition), agent: { name: definition, vendor: "Custom", purpose: "user-action" } };
  }
  const { pattern, name, vendor = "Custom", purpose = "user-action" } = definition;
  return {
    source: typeof pattern === "string" ? escapeLiteral(pattern) : pattern.source,
    agent: { name, vendor, purpose },
  };
}

// A literal run a pattern needs at its top level, such as "GPTBot/" for "\bGPTBot\/",
// or null when the pattern has no required literal (a top-level "|" or nothing to anchor on).
function requiredLiteral(source: string): string | null {
  let best = "";
  let run = "";
  let depth = 0;
  const end = () => {
    // The first run of 4+ characters is usually the product name, the most selective part:
    // Cursor's " Chrome/" or " Electron/" would let ordinary browsers through.
    if (best.length < 4 && run.length > best.length) best = run;
    run = "";
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i] ?? "";
    if (char === "\\") {
      const next = source[++i] ?? "";
      if (depth === 0 && /[^\w\s]/.test(next)) run += next;
      else end();
    } else if (char === "[") {
      end();
      while (i < source.length && source[i] !== "]") i += source[i] === "\\" ? 2 : 1;
    } else if (char === "(") {
      end();
      depth++;
    } else if (char === ")") {
      depth--;
    } else if (char === "|") {
      if (depth === 0) return null;
    } else if (char === "?" || char === "*" || char === "{") {
      run = run.slice(0, -1);
      end();
    } else if (/[\w\- /;:,=@#%&'"!<>~`]/.test(char)) {
      if (depth === 0) run += char;
      else end();
    } else {
      end();
    }
  }
  end();
  return best.length >= 3 ? best : null;
}

// Counts the capture groups in a regex source by matching an always-empty alternative.
const groupCount = (source: string) => (new RegExp(`${source}|`).exec("")?.length ?? 1) - 1;

/**
 * Builds a detector from the built-in list, extra agents and exclusions. All entries share one
 * precompiled regex, so a browser user agent costs a single failed match.
 */
export function createAgentDetector(options: AgentsOptions = {}): AgentDetector {
  return buildDetector(options, AGENTS);
}

export function createTwinDetector(options: AgentsOptions = {}): AgentDetector {
  return buildDetector(options, options.training ? AGENTS : AGENTS.filter(([, , , purpose]) => purpose !== "training"));
}

function buildDetector(options: AgentsOptions, builtIn: readonly Entry[]): AgentDetector {
  const excluded = new Set((options.exclude ?? []).map((name) => name.toLowerCase()));
  const entries: Compiled[] = [
    ...(options.include ?? []).map(compileDefinition),
    ...(options.defaults === false
      ? []
      : builtIn.map(([source, name, vendor, purpose]): Compiled => ({ source, agent: { name, vendor, purpose } }))),
  ].filter(({ agent }) => !excluded.has(agent.name.toLowerCase()));

  const agents = dedupe(entries.map(({ agent }) => agent));
  if (entries.length === 0) return { detect: () => null, agents, pattern: null };

  // Each entry is wrapped in one capture group; byGroup maps that group's index back to its agent.
  const byGroup: (Agent | undefined)[] = [];
  let index = 1;
  for (const { source, agent } of entries) {
    byGroup[index] = agent;
    index += 1 + groupCount(source);
  }
  const pattern = entries.map(({ source }) => `(${source})`).join("|");
  const regex = new RegExp(pattern, "i");
  // A browser user agent almost never contains any agent's literal keyword, so one plain
  // alternation of keywords rejects it before the full pattern list runs.
  const literals = entries.map(({ source }) => requiredLiteral(source));
  const keywords = [...new Set(literals.map((literal) => literal?.toLowerCase() ?? ""))];
  // A keyword containing a shorter one adds nothing ("claude-user (claude-code/" and "claude-user").
  const minimal = keywords.filter((keyword) => !keywords.some((other) => other !== keyword && keyword.includes(other)));
  const prefilter = literals.every((literal) => literal !== null) ? new RegExp(minimal.map(escapeLiteral).join("|"), "i") : null;
  // The keyword that matched narrows the list to the few patterns containing it, tried in priority order.
  const candidates = new Map(
    minimal.map((keyword) => [
      keyword,
      entries
        .filter((_, i) => literals[i]?.toLowerCase().includes(keyword))
        .map(({ source, agent }) => ({ regex: new RegExp(source, "i"), agent })),
    ])
  );

  const detectFull = (userAgent: string) => {
    const match = regex.exec(userAgent);
    if (!match) return null;
    for (let group = 1; group < match.length; group++) {
      if (match[group] !== undefined) return byGroup[group] ?? null;
    }
    return null;
  };

  const seen = new Map<string, Agent | null>();

  const detectUncached = (userAgent: string) => {
    if (!prefilter) return detectFull(userAgent);
    const keyword = prefilter.exec(userAgent)?.[0];
    if (keyword === undefined) return null;
    for (const candidate of candidates.get(keyword.toLowerCase()) ?? []) {
      if (candidate.regex.test(userAgent)) return candidate.agent;
    }
    // The first keyword belonged to no matching pattern, such as "Cursor/" in prose; another may still match.
    return detectFull(userAgent);
  };

  return {
    agents,
    pattern,
    detect(userAgent) {
      if (!userAgent) return null;
      const known = seen.get(userAgent);
      if (known !== undefined) return known;
      const agent = detectUncached(userAgent);
      if (userAgent.length <= MAX_REMEMBERED_LENGTH) {
        if (seen.size >= MAX_REMEMBERED) seen.clear();
        seen.set(userAgent, agent);
      }
      return agent;
    },
  };
}

function dedupe(agents: readonly Agent[]): Agent[] {
  const seen = new Map<string, Agent>();
  for (const agent of agents) {
    const key = `${agent.name}\0${agent.vendor}\0${agent.purpose}`;
    if (!seen.has(key)) seen.set(key, agent);
  }
  return [...seen.values()];
}

const DEFAULT_DETECTOR = createAgentDetector();

export function detectAgent(userAgent: string | null | undefined): Agent | null {
  return DEFAULT_DETECTOR.detect(userAgent);
}

export const KNOWN_AGENTS: readonly Agent[] = DEFAULT_DETECTOR.agents;
