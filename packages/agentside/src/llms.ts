import { toMarkdownPath } from "./text.js";
import type { LlmsOptions, PrerenderedPage } from "./types.js";

export function base(siteUrl: string | undefined) {
  return (siteUrl ?? "").replace(/\/+$/, "");
}

function label(value: string) {
  return value.replace(/[[\]\\]/g, "\\$&");
}

function underPrefix(path: string, prefix: string) {
  const normalized = prefix.replace(/\/+$/, "");
  return normalized === "" || path === normalized || path.startsWith(`${normalized}/`);
}

function sectionTitle(segment: string) {
  return segment.replace(/[-_]+/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

export function llmsTxt(pages: readonly PrerenderedPage[], options: LlmsOptions) {
  const siteUrl = base(options.siteUrl);
  const url = (path: string) => `${siteUrl}${toMarkdownPath(path)}`;
  const sections = options.sections ?? {};
  const prefixes = Object.keys(sections).sort((left, right) => right.length - left.length);
  const rank = new Map((options.order ?? []).map((path, index) => [path, index]));
  const sorted = [...pages].sort(
    (left, right) => (rank.get(left.path) ?? Infinity) - (rank.get(right.path) ?? Infinity)
  );
  const groups = new Map<string, string[]>([["Pages", []], ...Object.values(sections).map((title): [string, string[]] => [title, []])]);
  for (const page of sorted) {
    const prefix = prefixes.find((candidate) => underPrefix(page.path, candidate));
    const segment = page.path.split("/")[1] ?? "";
    const isLeaf = page.path.split("/").length <= 2 && !pages.some((other) => other.path.startsWith(`${page.path}/`));
    const title = prefix ? (sections[prefix] ?? "Pages") : isLeaf || !segment ? "Pages" : sectionTitle(segment);
    const line = `- [${label(page.title || page.path)}](${url(page.path)})${page.description ? `: ${page.description}` : ""}`;
    groups.set(title, [...(groups.get(title) ?? []), line]);
  }
  for (const [title, links] of Object.entries(options.links ?? {})) {
    const lines = links.map((link) => `- [${label(link.title)}](${link.url})${link.description ? `: ${link.description}` : ""}`);
    groups.set(title, [...(groups.get(title) ?? []), ...lines]);
  }
  const ordered = [...groups.entries()]
    .filter(([, lines]) => lines.length > 0)
    .sort(([left], [right]) => Number(left === "Optional") - Number(right === "Optional"));
  return [
    `# ${options.title}`,
    ...(options.description ? ["", `> ${options.description}`] : []),
    ...(options.full ? ["", `Every page in one file: [llms-full.txt](${siteUrl}/llms-full.txt)`] : []),
    ...ordered.flatMap(([title, lines]) => ["", `## ${title}`, "", ...lines]),
    "",
  ].join("\n");
}

export function llmsFullTxt(pages: readonly PrerenderedPage[], options: { readonly siteUrl?: string | undefined } = {}) {
  return `${pages
    .map((page) => `Source: ${base(options.siteUrl)}${page.path}\n\n${page.markdown.trim()}`)
    .join("\n\n---\n\n")}\n`;
}

/**
 * The text of the first `# ` heading outside fenced code blocks, which llms.txt uses as the page's link title.
 * A closing `#` sequence is dropped only after whitespace, so `# C#` stays `C#`.
 */
export function markdownTitle(markdown: string): string | undefined {
  let fence: string | null = null;
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (fence !== null) {
      // A closing fence uses the same character, is at least as long and has no info string.
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = null;
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (opening) {
      fence = opening;
      continue;
    }
    const title = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1]?.trim();
    if (title) return title;
  }
  return undefined;
}
