import { describe, expect, test } from "bun:test";

import { createAgentDetector, detectAgent, KNOWN_AGENTS } from "../src/index.js";

// Real user agents. Each one must keep resolving to the same agent.
const AGENTS: readonly (readonly [userAgent: string, name: string, purpose: string])[] = [
  ["Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)", "Claude Code", "user-action"],
  ["claude-code/1.0.0", "Claude Code", "user-action"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)", "Claude-User", "user-action"],
  ["Cursor/1.2.3 (darwin arm64)", "Cursor", "user-action"],
  ["Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Cursor/1.4.0 Chrome/132.0.0.0 Electron/34.0.0 Safari/537.36", "Cursor", "user-action"],
  ["GitHubCopilotChat/0.30.0", "GitHub Copilot", "user-action"],
  ["opencode/0.5.1", "OpenCode", "user-action"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot", "ChatGPT-User", "user-action"],
  ["Mozilla/5.0 Perplexity-User/1.0", "Perplexity-User", "user-action"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)", "OAI-SearchBot", "search"],
  ["Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)", "PerplexityBot", "search"],
  ["Cloudflare-AutoRAG", "Cloudflare-AI-Search", "search"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)", "GPTBot", "training"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "ClaudeBot", "training"],
  ["claudebot", "ClaudeBot", "training"],
  ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Meta-ExternalAgent/1.1)", "Meta-ExternalAgent", "training"],
  ["Ai2Bot-Dolma (+https://allenai.org)", "Ai2Bot", "training"],
];

const LEGACY_TOKENS: readonly (readonly [token: string, name: string])[] = [
  ["ChatGPT-User", "ChatGPT-User"],
  ["OAI-SearchBot", "OAI-SearchBot"],
  ["GPTBot", "GPTBot"],
  ["Claude-User", "Claude-User"],
  ["Claude-SearchBot", "Claude-SearchBot"],
  ["ClaudeBot", "ClaudeBot"],
  ["Claude-Web", "Claude-Web"],
  ["anthropic-ai", "Anthropic-ai"],
  ["Perplexity-User", "Perplexity-User"],
  ["PerplexityBot", "PerplexityBot"],
  ["MistralAI-User", "MistralAI-User"],
  ["Google-Extended", "Google-Extended"],
  ["GoogleOther", "GoogleOther"],
  ["Applebot-Extended", "Applebot-Extended"],
  ["meta-externalagent", "Meta-ExternalAgent"],
  ["meta-externalfetcher", "Meta-ExternalFetcher"],
  ["DuckAssistBot", "DuckAssistBot"],
  ["YouBot", "YouBot"],
  ["cohere-ai", "cohere-ai"],
  ["Amazonbot", "Amazonbot"],
  ["Bytespider", "Bytespider"],
  ["CCBot", "CCBot"],
  ["Diffbot", "Diffbot"],
  ["ImagesiftBot", "ImagesiftBot"],
  ["Omgilibot", "Omgilibot"],
];

const LEGACY_CASES = LEGACY_TOKENS.flatMap(([token, name]) => [
  [token, name],
  [`${token}/1.0`, name],
  [`Mozilla/5.0 (compatible; ${token})`, name],
  [`Mozilla/5.0 (compatible; ${token}/1.0)`, name],
  [token.toLowerCase(), name],
]);

const NOT_AGENTS = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  // Electron apps share the Chrome/Electron tail with Cursor.
  "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Slack/4.41.0 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36",
  "curl/8.7.1",
  "Mozilla/5.0 Cursorial",
  "",
];

describe("detectAgent", () => {
  test.each(AGENTS)("%s → %s", (userAgent, name, purpose) => {
    expect(detectAgent(userAgent)).toMatchObject({ name, purpose });
  });

  test.each(NOT_AGENTS)("%s → null", (userAgent) => {
    expect(detectAgent(userAgent)).toBeNull();
  });

  test.each([
    ["Claude-User/1.0", "Claude-User"],
    ["Claude-SearchBot", "Claude-SearchBot"],
    ["Mozilla/5.0 (compatible; anthropic-ai)", "Anthropic-ai"],
    ["GPTBot", "GPTBot"],
    ["PerplexityBot", "PerplexityBot"],
    ["OAI-SearchBot", "OAI-SearchBot"],
    ["ClaudeBot", "ClaudeBot"],
  ])("0.5.0 regression: %s → %s", (userAgent, name) => {
    expect(detectAgent(userAgent)?.name).toBe(name);
  });

  test.each(LEGACY_CASES)("every 0.4.6 token is still detected: %s → %s", (userAgent, name) => {
    expect(detectAgent(userAgent)?.name).toBe(name);
  });

  test("Claude Code still wins over the Claude-User token it contains", () => {
    expect(detectAgent("Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)")?.name).toBe("Claude Code");
  });

  test("null and undefined are not agents", () => {
    expect(detectAgent(null)).toBeNull();
    expect(detectAgent(undefined)).toBeNull();
  });

  test("matching is case-insensitive", () => {
    expect(detectAgent("compatible; gptbot/1.4")?.name).toBe("GPTBot");
  });

  test("a keyword in the wrong place doesn't hide a real agent later in the string", () => {
    expect(detectAgent("Mozilla/5.0 Cursor/x (prose); compatible; GPTBot/1.4")?.name).toBe("GPTBot");
  });

  test("KNOWN_AGENTS lists each agent once", () => {
    const keys = KNOWN_AGENTS.map((agent) => `${agent.name}/${agent.vendor}/${agent.purpose}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(KNOWN_AGENTS.length).toBeGreaterThan(80);
  });
});

describe("createAgentDetector", () => {
  test("include takes literal substrings, checked before the built-in list", () => {
    const { detect } = createAgentDetector({ include: ["curl/", "GPTBot/"] });
    expect(detect("curl/8.7.1")).toEqual({ name: "curl/", vendor: "Custom", purpose: "user-action" });
    expect(detect("compatible; GPTBot/1.4")?.vendor).toBe("Custom");
  });

  test("include takes regex definitions, even ones with their own capture groups", () => {
    const { detect } = createAgentDetector({
      defaults: false,
      include: [{ pattern: /(foo|bar)bot\/(\d)/, name: "FooBar", vendor: "Acme", purpose: "search" }, "Other/"],
    });
    expect(detect("BARBOT/2")).toEqual({ name: "FooBar", vendor: "Acme", purpose: "search" });
    expect(detect("Other/1")?.name).toBe("Other/");
  });

  test("literal substrings are escaped, not treated as regex", () => {
    const { detect } = createAgentDetector({ defaults: false, include: ["a.b"] });
    expect(detect("a.b")).not.toBeNull();
    expect(detect("axb")).toBeNull();
  });

  test("exclude removes agents by name, case-insensitively, and keeps the rest", () => {
    const { detect, agents } = createAgentDetector({ exclude: ["gptbot"] });
    expect(detect("compatible; GPTBot/1.4")).toBeNull();
    expect(detect("claude-code/1.0.0")?.name).toBe("Claude Code");
    expect(agents.some((agent) => agent.name === "GPTBot")).toBe(false);
  });

  test("defaults: false keeps only include", () => {
    const { detect } = createAgentDetector({ defaults: false, include: ["MyAgent/"] });
    expect(detect("compatible; GPTBot/1.4")).toBeNull();
    expect(detect("MyAgent/1")?.name).toBe("MyAgent/");
  });

  test("an empty list detects nothing", () => {
    const detector = createAgentDetector({ defaults: false });
    expect(detector.detect("compatible; GPTBot/1.4")).toBeNull();
    expect(detector.pattern).toBeNull();
  });

  test("an empty include token is rejected", () => {
    expect(() => createAgentDetector({ include: [" "] })).toThrow();
  });
});
