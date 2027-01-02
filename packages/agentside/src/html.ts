import { createElement, descendants, type Element, find, findAll, hasClass, isConnected, type Node, parse, remove, textContent } from "./dom.js";
import { markdownTitle } from "./llms.js";
import { resolveStreams, streamedTemplates } from "./streams.js";
import type { ConvertedPage, HtmlConvertOptions, HtmlToMarkdownOptions } from "./types.js";

export type { HtmlToMarkdownOptions } from "./types.js";

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const DROP = new Set(["script", "style", "noscript", "template", "svg", "iframe", "canvas", "nav", "head", "select", "input", "textarea", "object", "embed", "audio", "video", "dialog", "math"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "dd", "details", "dialog", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main",
  "menu", "ol", "p", "pre", "section", "summary", "table", "ul", "tbody", "thead", "tfoot", "tr", "td", "th",
  "caption", "#root",
]);
const CARD_BLOCKS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "ul", "ol", "section", "article", "header", "footer"]);
const CELL_ROLES = new Set(["cell", "gridcell", "rowheader", "columnheader"]);

interface Context {
  readonly origin: string | undefined;
  readonly siteUrl: string | undefined;
  readonly resolveUrl: ((url: string) => string) | undefined;
  readonly dataImages: boolean;
}

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);/i;

function isAriaTable(element: Element) {
  const role = element.attribute("role");
  return role === "table" || role === "grid";
}

function isCard(element: Element): boolean {
  if (element.tag !== "a") return false;
  element.isCard ??= hasCardLayout(element);
  return element.isCard;
}

function hasCardLayout(element: Element) {
  if (!textContent(element).trim()) return false;
  let spans = 0;
  let flowing = false;
  for (const child of descendants(element)) {
    if (CARD_BLOCKS.has(child.tag)) return true;
    if (child.tag !== "span") continue;
    spans++;
    // A span opening or closing on a word gap (`<span> on X</span>`) continues the sentence: inline, not a card part.
    if (/^ \S|\S $/.test(textContent(child))) flowing = true;
  }
  return spans >= 2 && !flowing;
}

function hasBlockContent(element: Element): boolean {
  element.hasBlocks ??= element.children.some(
    (child) => child.type === "element" && (BLOCK.has(child.tag) || (child.tag !== "a" && hasBlockContent(child)))
  );
  return element.hasBlocks;
}

function isBlock(node: Node): node is Element {
  if (node.type !== "element") return false;
  if (BLOCK.has(node.tag) || isAriaTable(node) || isCard(node)) return true;
  return node.tag !== "a" && hasBlockContent(node);
}

const PLAIN_PATH = /^\/[\w\-/.]*$/;
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

function resolve(value: string, context: Context) {
  if (context.resolveUrl) {
    try {
      return context.resolveUrl(value);
    } catch {
      return value;
    }
  }
  if (context.origin !== undefined && PLAIN_PATH.test(value) && !value.includes("//") && !value.includes("/.")) return context.origin + value;
  return context.siteUrl && !value.startsWith("#") && !/^[a-z][a-z0-9+.-]*:/i.test(value) ? new URL(value, context.siteUrl).href : value;
}

function url(value: string | undefined, context: Context, image = false) {
  if (!value) return "";
  const trimmed = value.trim();
  const compact = trimmed.replace(/[\u0000-\u0020]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase();
  if (image && context.dataImages && scheme === "data" && DATA_IMAGE.test(compact)) return compact;
  if (scheme !== undefined && !SAFE_SCHEMES.has(`${scheme}:`)) return "";
  const absolute = resolve(trimmed, context);
  return !/[ ()]/.test(absolute) ? absolute : absolute.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

const COLLAPSIBLE = /[\t\r\n\f\u00a0]| {2}/;

function collapse(value: string) {
  if (!COLLAPSIBLE.test(value)) return value;
  return value.replace(/[ \t\r\n\f\u00a0]+/g, " ");
}

function plain(node: Node): string {
  return collapse(textContent(node)).trim();
}

function spaced(node: Node): string {
  if (node.type !== "element") return node.type === "text" ? node.text : node.markdown;
  return node.children.map(spaced).join(" ").replace(/\s+/g, " ").trim();
}

function blockTexts(element: Element): string[] {
  const out: string[] = [];
  let pending = "";
  for (const child of element.children) {
    if (child.type === "element" && (CARD_BLOCKS.has(child.tag) || BLOCK.has(child.tag))) {
      if (pending.trim()) out.push(pending);
      pending = "";
      out.push(...blockTexts(child));
    } else {
      pending += ` ${child.type === "element" ? plain(child) : textContent(child)}`;
    }
  }
  if (pending.trim()) out.push(pending);
  return out.map((part) => collapse(part).trim()).filter(Boolean);
}

function codeSpan(value: string) {
  const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${pad}${value}${pad}${fence}`;
}

function wrap(marker: string, inner: string) {
  const trimmed = inner.trim();
  if (!trimmed) return inner;
  const leading = /^\s/.test(inner) ? " " : "";
  const trailing = /\s$/.test(inner) ? " " : "";
  return `${leading}${marker}${trimmed}${marker}${trailing}`;
}

function emphasize(marker: "**" | "_", text: string) {
  const wrapped = marker === "**" ? /^\*\*[\s\S]*\*\*$/ : /^(?:_[\s\S]*_|\*[^*][\s\S]*\*)$/;
  if (wrapped.test(text)) return text;
  return wrap(marker === "_" && text.includes("_") ? "*" : marker, text);
}

function inlineAll(element: Element, context: Context) {
  let out = "";
  for (const child of element.children) out += inline(child, context);
  return out;
}

function inline(node: Node, context: Context): string {
  if (node.type === "text") {
    const text = collapse(node.text);
    return text.includes("`") ? text.replace(/`/g, "\\`") : text;
  }
  if (node.type === "raw") return node.markdown;
  const children = () => inlineAll(node, context);
  switch (node.tag) {
    case "br":
      return "\n";
    case "strong":
    case "b":
      return wrap("**", children());
    case "em":
    case "i":
      return wrap("_", children());
    case "del":
    case "s":
    case "strike":
      return wrap("~~", children());
    case "code":
    case "kbd":
    case "samp":
      return codeSpan(collapse(textContent(node)));
    case "img": {
      const alt = collapse(node.attribute("alt") ?? "").trim();
      if (!alt) return "";
      const src = url(node.attribute("src"), context, true);
      const escaped = alt.replace(/[[\]]/g, "\\$&");
      return src ? `![${escaped}](${src})` : escaped;
    }
    case "a": {
      const inner = children();
      const text = (inner.includes("\n") ? inner.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)) : inner).trim();
      const href = url(node.attribute("href"), context);
      if (!href || !text) return inner;
      const leading = /^\s/.test(inner) ? " " : "";
      const trailing = /\s$/.test(inner) ? " " : "";
      return `${leading}[${text}](${href})${trailing}`;
    }
    default:
      return isBlock(node) ? ` ${children()} ` : children();
  }
}

const LINE_MARKER = /^(?:[-+>]|#{1,6})\s/;

function escapeLineStart(line: string) {
  return LINE_MARKER.test(line) ? `\\${line}` : line;
}

function paragraph(value: string) {
  if (!value.includes("\n")) return escapeLineStart(value.replace(/ {2,}/g, " ").trim());
  return value
    .split("\n")
    .map((line) => escapeLineStart(line.replace(/ {2,}/g, " ").trim()))
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join("\n")
    .trim();
}

function inlineText(element: Element, context: Context) {
  return paragraph(inlineAll(element, context)).replace(/\n+/g, " ");
}

interface Row {
  readonly header: boolean;
  readonly cells: readonly string[];
}

function table(rows: readonly Row[]) {
  const width = Math.max(0, ...rows.map((row) => row.cells.length));
  if (width === 0) return [];
  const headerIndex = rows.findIndex((row) => row.header);
  const head = rows[Math.max(0, headerIndex)];
  const body = rows.filter((row) => row !== head);
  const line = (cells: readonly string[]) => {
    let out = "|";
    for (let index = 0; index < width; index++) out += cells[index] ? ` ${cells[index]} |` : " |";
    return out;
  };
  return [[line(head?.cells ?? []), line(Array.from({ length: width }, () => "---")), ...body.map((row) => line(row.cells))].join("\n")];
}

function cell(element: Element, context: Context) {
  return inlineText(element, context).replace(/\|/g, "\\|");
}

function closest(node: Element, tag: string) {
  let current = node.parent;
  while (current && current.tag !== tag) current = current.parent;
  return current;
}

function htmlTable(element: Element, context: Context) {
  const rows = findAll(element, (node) => node.tag === "tr" && closest(node, "table") === element).map((row): Row => {
    const cells = row.children.filter((child): child is Element => child.type === "element" && (child.tag === "td" || child.tag === "th"));
    return {
      header: cells.length > 0 && (row.parent?.tag === "thead" || cells.every((node) => node.tag === "th")),
      cells: cells.map((node) => cell(node, context)),
    };
  });
  return table(rows);
}

function ariaTable(element: Element, context: Context) {
  const rows = findAll(element, (node) => node.attribute("role") === "row").map((row): Row => {
    const cells = findAll(row, (node) => CELL_ROLES.has(node.attribute("role") ?? ""));
    return {
      header: cells.length > 0 && cells.every((node) => node.attribute("role") === "columnheader"),
      cells: cells.map((node) => cell(node, context)),
    };
  });
  return table(rows);
}

// Also matches CSS modules: `x1Y2z_line` and `code-module__x1Y2z__line` (Turbopack, Lightning CSS), `code_line__x1Y2z` (webpack).
const LINE_CLASS = /(?:^|\s)(?:(?:[\w-]*[-_])?line|[\w-]*_line__[\w+-]{5})(?:\s|$)/;
const BLOCK_LINE_CLASS = /(?:^|\s)(?:(?:[\w-]*[-_])?line|[\w-]*_line__[\w+-]{5}|block)(?:\s|$)/;
const EMPTY_LINE = /^[\u200b\u2060\ufeff]+$/gm;

function codeBlock(element: Element) {
  const code = find(element, (node) => node.tag === "code") ?? element;
  const language =
    element.attribute("data-language") ??
    /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(`${code.attribute("class") ?? ""} ${element.attribute("class") ?? ""}`)?.[1] ??
    "";
  const raw = textContent(code);
  const multiline = raw.includes("\n");
  const marked = multiline ? [] : findAll(element, (node) => hasClass(node, LINE_CLASS) || node.hasAttribute("data-line"));
  const children = code.children.filter((child): child is Element => child.type === "element");
  const blockLines =
    !multiline &&
    children.length > 1 &&
    code.children.every((child) => child.type === "element" || !textContent(child).trim()) &&
    children.every((child) => child.tag === "div" || hasClass(child, BLOCK_LINE_CLASS));
  const text = multiline
    ? raw.replace(/^\n/, "").replace(/\n$/, "")
    : marked.length > 1
      ? marked.map(textContent).join("\n")
      : blockLines
        ? children.map(textContent).join("\n")
        : raw;
  const body = text.replace(EMPTY_LINE, "");
  const longest = Math.max(2, ...(body.match(/^`{3,}/gm) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${body}\n${fence}`;
}

function definitionList(element: Element, context: Context) {
  const items: string[] = [];
  for (const node of findAll(element, (child) => child.tag === "dt" || child.tag === "dd")) {
    let owner = node.parent;
    while (owner && owner !== element && owner.tag !== "dl") owner = owner.parent;
    if (owner !== element) continue;
    const value = blocks(node, context).join("\n").replace(/\n/g, "\n  ");
    if (node.tag === "dt") items.push(`- **${value}**`);
    else if (items.length > 0) items[items.length - 1] += `${items[items.length - 1]?.endsWith("**") ? ": " : "; "}${value}`;
  }
  return items.length > 0 ? [items.join("\n")] : [];
}

function cardParts(element: Element) {
  return element.children.map((child) => (child.type === "element" ? spaced(child) : plain(child))).filter(Boolean);
}

function pickTitle(element: Element, parts: readonly string[]) {
  const children = element.children.filter((child) => child.type === "element" || textContent(child).trim());
  if (children.length !== parts.length) return 0;
  const byClass = children.findIndex((child) => child.type === "element" && hasClass(child, /title|heading|name/i));
  if (byClass !== -1) return byClass;
  const time = children.findIndex(
    (child) => child.type === "element" && (child.tag === "time" || Boolean(find(child, (node) => node.tag === "time")))
  );
  return time === 0 && parts.length > 1 ? 1 : 0;
}

function card(element: Element, context: Context) {
  const href = url(element.attribute("href"), context);
  const heading = find(element, (node) => HEADINGS.has(node.tag));
  if (heading) {
    const title = plain(heading);
    remove(heading);
    return [`${"#".repeat(Number(heading.tag[1]))} ${href ? `[${title}](${href})` : title}`, ...blockTexts(element)];
  }
  const sections = blockTexts(element);
  const parts = sections.length > 1 ? sections : cardParts(element);
  const index = pickTitle(element, parts);
  const rest = parts.filter((_, position) => position !== index);
  const title = parts[index] ?? "";
  return [`${href ? `[${title}](${href})` : title}${rest.length > 0 ? `: ${rest.join(" ")}` : ""}`];
}

function list(element: Element, context: Context): string[] {
  const ordered = element.tag === "ol";
  let number = Number.parseInt(element.attribute("start") ?? "1", 10) || 1;
  const items: string[] = [];
  for (const child of element.children) {
    if (child.type !== "element") continue;
    const content = child.tag === "li" ? blocks(child, context) : block(child, context);
    if (content.length === 0) continue;
    const marker = ordered ? `${number++}. ` : "- ";
    if (content.length === 1 && !content[0]?.includes("\n")) {
      items.push(marker + (content[0] ?? ""));
      continue;
    }
    const indent = " ".repeat(marker.length);
    items.push(
      content
        .join("\n")
        .split("\n")
        .map((line, index) => (index === 0 ? marker + line : line ? indent + line : line))
        .join("\n")
    );
  }
  return items.length > 0 ? [items.join("\n")] : [];
}

const PERMALINK_TEXT = /^[\s#\u00b6\u00a7\u{1f517}\u200b\u2060\ufeff\ufe0f]*$/u;

function isPermalink(link: Element, heading: Element) {
  const id = heading.attribute("id") || link.attribute("id");
  const href = link.attribute("href")?.trim();
  if (link.tag !== "a" || !id || !href?.startsWith("#")) return false;
  try {
    return href === `#${id}` || decodeURIComponent(href) === `#${id}`;
  } catch {
    return false;
  }
}

function unwrapPermalinks(heading: Element) {
  for (const link of findAll(heading, (node) => isPermalink(node, heading))) {
    const { parent } = link;
    if (!parent) continue;
    const kept = PERMALINK_TEXT.test(textContent(link)) ? [] : link.children;
    for (const child of kept) child.parent = parent;
    parent.children.splice(parent.children.indexOf(link), 1, ...kept);
  }
}

function block(element: Element, context: Context): string[] {
  const verbatim = element.attribute("data-ai-content");
  if (verbatim !== undefined) return verbatim.trim() ? [verbatim.trim()] : [];
  if (isAriaTable(element)) return ariaTable(element, context);
  if (isCard(element)) return card(element, context);
  if (HEADINGS.has(element.tag)) {
    unwrapPermalinks(element);
    const text = inlineText(element, context).replace(/^\\(?=#)/, "");
    return text ? [`${"#".repeat(Number(element.tag[1]))} ${text}`] : [];
  }
  switch (element.tag) {
    case "ul":
    case "ol":
    case "menu":
      return list(element, context);
    case "pre":
      return [codeBlock(element)];
    case "table":
      return htmlTable(element, context);
    case "dl":
      return definitionList(element, context);
    case "hr":
      return ["---"];
    case "blockquote":
      return quote(blocks(element, context));
    case "aside":
      return label(element) ? callout(element, context) : blocks(element, context);
    case "summary": {
      const text = inlineText(element, context);
      return text ? [emphasize("**", text)] : [];
    }
    case "figcaption": {
      const text = inlineText(element, context);
      return text ? [emphasize("_", text)] : [];
    }
    default:
      return blocks(element, context);
  }
}

function quote(parts: readonly string[]): string[] {
  const inner = parts.join("\n\n");
  return inner ? [inner.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n")] : [];
}

function callout(element: Element, context: Context): string[] {
  const title = label(element);
  const [first, ...rest] = blocks(element, context);
  const heading = `**${title.replace(/[*_\\]/g, "\\$&")}**`;
  if (first === undefined) return quote([heading]);
  return quote(first.replace(/^(\*\*|_)(.*)\1$/, "$2") === title ? [heading, ...rest] : [heading, first, ...rest]);
}

function blocks(element: Element, context: Context): string[] {
  const out: string[] = [];
  let buffer = "";
  const flush = () => {
    const text = paragraph(buffer);
    if (text) out.push(text);
    buffer = "";
  };
  for (const child of element.children) {
    if (isBlock(child)) {
      flush();
      out.push(...block(child, context));
    } else {
      buffer += inline(child, context);
    }
  }
  flush();
  return out;
}

const AGENT_ONLY = "data-ai-only";
const OPAQUE = new Set(["script", "style", "noscript", "template", "svg", "iframe", "math", "textarea", "head"]);

function isHidden(element: Element, excluded: (element: Element) => boolean) {
  if (element.hasAttribute("data-ai-ignore") || excluded(element)) return true;
  return element.hasAttribute("hidden") || element.attribute("aria-hidden") === "true";
}

function shouldDrop(element: Element, excluded: (element: Element) => boolean) {
  if (element.hasAttribute("data-ai-ignore") || excluded(element)) return true;
  if (element.hasAttribute(AGENT_ONLY)) return OPAQUE.has(element.tag);
  if (DROP.has(element.tag)) return true;
  if (element.hasAttribute("hidden") || element.attribute("aria-hidden") === "true") return true;
  return element.tag === "img" && !(element.attribute("alt") ?? "").trim();
}

function label(element: Element) {
  return collapse(element.attribute("aria-label") ?? "").trim();
}

const BUTTON_CONTEXT = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "summary", "dt"]);
const ACTION_WORDS = 3;

function isActionButton(element: Element) {
  if (element.hasAttribute(AGENT_ONLY) || element.attribute("role") === "tab") return false;
  if (element.hasAttribute("aria-expanded") && !element.hasAttribute("aria-haspopup")) return false;
  for (let parent = element.parent; parent; parent = parent.parent) {
    if (BUTTON_CONTEXT.has(parent.tag)) return false;
  }
  return spaced(element).split(" ").length <= ACTION_WORDS;
}

const VERBATIM = new Set(["pre", "code", "kbd", "samp"]);
const SPACED_PARENT = /(?:^|\s)(?:tw-|d-)?(?:inline-)?(?:flex|grid)(?:\s|$)/;
const SPACED_CHILD = /(?:^|\s)(?:(?:tw-|d-)?(?:block|(?:inline-)?(?:flex|grid)|absolute|m[lrxse]-[\w.[\]]+)|sr-only|visually-hidden|screen-reader-text)(?:\s|$)/;
const COMPONENT_PART = /(?:^|[\s_-])(?:name|title|subtitle|description|author|authors|company|location|brand|serving|day|month|date|chip|badge|number|suffix)(?=[\s_-]|$)/i;
const SEPARATOR = /^[\u2022\u00b7|/\u2013\u2014\u2192\u203a>-]$/;
const RESPONSIVE = /(?:^|\s)(?:[\w-]+:)?hidden(?:\s|$)/;
const ITEM_INDEX = /(?:^|;)\s*--[\w-]+:\s*\d+\s*(?:;|$)/;
const SEPARATE_PAIR = new Set(["a", "label"]);
const WORD = /[\p{L}\p{N}]/u;
const CLOSING = /[\s.,;:!?)\]}%'"\u2019\u201d\u2026]/;
const OPENING = /[\s([{'"\u2018\u201c]/;

interface Edges {
  readonly first: string;
  readonly last: string;
  readonly single: boolean;
  readonly gap?: boolean;
}

const NO_EDGES: Edges = { first: "", last: "", single: false };
const IMAGE_EDGES: Edges = { first: "a", last: "a", single: false };

function textEdges(text: string): Edges {
  return text ? { first: text[0] ?? "", last: text[text.length - 1] ?? "", single: text.length === 1 } : NO_EDGES;
}

function needsSpace(parent: Element, left: Node, right: Node, before: Edges, after: Edges, separated: boolean) {
  if (left.type === "text" && right.type === "text" && !separated) return false;
  if (CLOSING.test(after.first) || OPENING.test(before.last) || (before.single && after.single)) return false;
  if (separated) return true;
  const boxed = (node: Node) => node.type === "element" && (node.tag === "button" || hasClass(node, SPACED_CHILD));
  if (hasClass(parent, SPACED_PARENT) || boxed(left) || boxed(right)) return true;
  if (left.type !== "element" || right.type !== "element" || !WORD.test(before.last) || !WORD.test(after.first)) return false;
  if (hasClass(left, RESPONSIVE) && hasClass(right, RESPONSIVE)) return true;
  if (!before.single && !after.single && (ITEM_INDEX.test(left.attribute("style") ?? "") || ITEM_INDEX.test(right.attribute("style") ?? ""))) return true;
  if (left.tag === right.tag && SEPARATE_PAIR.has(left.tag)) return true;
  return hasClass(left, COMPONENT_PART) && hasClass(right, COMPONENT_PART);
}

function isVisibleSeparator(element: Element) {
  if (element.attribute("aria-hidden") !== "true" || element.hasAttribute("hidden") || DROP.has(element.tag)) return false;
  const text = textContent(element).trim();
  return text ? SEPARATOR.test(text) : element.children.some((child) => child.type === "element");
}

function visibleText(node: Node, excluded: (element: Element) => boolean): string {
  if (node.type !== "element") return textContent(node);
  if (shouldDrop(node, excluded)) return "";
  return node.attribute("data-ai-content") ?? node.children.map((child) => visibleText(child, excluded)).join("");
}

function adjacentText(node: Node, step: 1 | -1, excluded: (element: Element) => boolean) {
  const siblings = node.parent?.children ?? [];
  for (let index = siblings.indexOf(node) + step; index >= 0 && index < siblings.length; index += step) {
    const sibling = siblings[index];
    if (!sibling || (sibling.type === "element" && sibling.tag === "svg" && label(sibling))) return "";
    const text = collapse(visibleText(sibling, excluded)).trim();
    if (text) return text.toLowerCase();
  }
  return "";
}

function repeatsAdjacentText(icon: Element, excluded: (element: Element) => boolean) {
  const text = label(icon).toLowerCase();
  for (let node = icon; node.parent; node = node.parent) {
    const before = adjacentText(node, -1, excluded);
    const after = adjacentText(node, 1, excluded);
    if (before || after) return before === text || after === text;
    if (BLOCK.has(node.parent.tag) || node.parent.tag === "a") return false;
  }
  return false;
}

function prepare(element: Element, excluded: (element: Element) => boolean, verbatim = false): Edges {
  const exact = verbatim || VERBATIM.has(element.tag);
  const children: Node[] = [];
  let previous: Node | undefined;
  let before = NO_EDGES;
  let first = "";
  let parts = 0;
  let separated = false;
  let gap = false;
  for (const original of element.children) {
    let child = original;
    let edges: Edges;
    if (child.type === "element") {
      if (child.tag === "svg" && label(child) && !isHidden(child, excluded)) {
        if (repeatsAdjacentText(child, excluded)) {
          separated = true;
          continue;
        }
        child = { type: "text", text: ` ${label(child)} `, parent: element };
        edges = textEdges(child.text);
      } else {
        if (shouldDrop(child, excluded)) {
          if (isVisibleSeparator(child)) separated = true;
          continue;
        }
        const content = child.attribute("data-ai-content");
        if (content !== undefined) {
          child.children = [{ type: "raw", markdown: content, parent: child }];
          edges = textEdges(content);
        } else {
          edges = child.tag === "img" ? IMAGE_EDGES : prepare(child, excluded, exact);
          if (child.tag === "button" && isActionButton(child)) continue;
          if (HEADINGS.has(child.tag) && !textContent(child).trim() && label(child)) {
            child.children = [{ type: "text", text: label(child), parent: child }];
            edges = textEdges(label(child));
          }
        }
      }
    } else {
      edges = textEdges(child.type === "text" ? child.text : child.markdown);
    }
    if (edges.first) {
      if (!exact && previous && before.last !== " " && edges.first !== " " && needsSpace(element, previous, child, before, edges, separated || edges.gap === true)) children.push({ type: "text", text: " ", parent: element });
      if (parts === 0) gap = separated || edges.gap === true;
      previous = child;
      before = edges;
      separated = false;
      first ||= edges.first;
      parts++;
    }
    children.push(child);
  }
  element.children = children;
  return parts === 0 ? NO_EDGES : { first, last: before.last, single: parts === 1 && before.single, gap };
}

const COMPOUND = /^([a-z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:=(?:"[^"]*"|'[^']*'|[^\]]*))?\])*)$/i;
const PART = /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;

function matcher(selector: string): (element: Element) => boolean {
  const compound = COMPOUND.exec(selector.trim());
  if (!compound || !selector.trim()) {
    throw new Error(`agentside: unsupported selector "${selector}". Use a tag, #id, .class or [attribute], optionally combined like main.content, or a comma-separated list of them.`);
  }
  const tag = compound[1]?.toLowerCase();
  const checks = [...(compound[2] ?? "").matchAll(PART)].map((part): ((element: Element) => boolean) => {
    const [, id, className, attribute, double, single, bare] = part;
    if (id) return (element) => element.attribute("id") === id;
    if (className) {
      const pattern = new RegExp(`(?:^|\\s)${className}(?:\\s|$)`);
      return (element) => hasClass(element, pattern);
    }
    const expected = double ?? single ?? bare;
    const name = (attribute ?? "").toLowerCase();
    return (element) => element.hasAttribute(name) && (expected === undefined || element.attribute(name) === expected);
  });
  return (element) => (!tag || element.tag === tag) && checks.every((check) => check(element));
}

function splitSelectorList(selector: string) {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  let depth = 0;
  for (const char of selector) {
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "[") depth++;
    else if (char === "]") depth--;
    else if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  return [...parts, current];
}

function selectorList(selector: string) {
  return splitSelectorList(selector).map(matcher);
}

function select(document: Element, selector: string | undefined) {
  const alternatives = selectorList(selector?.trim() ? selector : "main, article, body");
  for (const matches of alternatives) {
    const found = find(document, matches);
    if (found) return found;
  }
  return undefined;
}

function replaceBeforeLink(markdown: string, pattern: RegExp) {
  let close = -1;
  return markdown.replace(pattern, (match, before: string, offset: number) => {
    const start = offset + match.length;
    if (close < start) {
      const next = markdown.indexOf("]", start);
      close = next === -1 ? markdown.length : next;
    }
    return markdown[close + 1] === "(" ? `${before} [` : match;
  });
}

function isConcealed(element: Element, root: Element) {
  for (let node: Element | null = element; node && node !== root; node = node.parent) {
    if (node.hasAttribute(AGENT_ONLY) && !node.hasAttribute("data-ai-ignore")) continue;
    if (isHidden(node, () => false)) return true;
  }
  return false;
}

function findTitleHeading(root: Element) {
  return find(root, (node) => node.tag === "h1" && !isConcealed(node, root));
}

function headingText(heading: Element) {
  const content = heading.attribute("data-ai-content");
  if (content !== undefined) {
    const [line = ""] = content.trim().split(/\r\n?|\n/);
    return collapse(markdownTitle(content) ?? line.replace(/^#{1,6}[ \t]+/, "")).trim();
  }
  prepare(heading, () => false);
  return plain(heading) || label(heading);
}

function titleText(document: Element, heading: Element | undefined) {
  const text = heading && headingText(heading);
  if (text) return text;
  const title = find(document, (node) => node.tag === "title");
  return title ? plain(title) : "";
}

function parsePage(html: string) {
  const document = parse(html);
  resolveStreams(document);
  return document;
}

export function htmlToMarkdown(html: string, options: HtmlToMarkdownOptions = {}): string {
  return documentToMarkdown(parsePage(html), options);
}

export function documentToMarkdown(document: Element, options: HtmlToMarkdownOptions = {}): string {
  const root = select(document, options.selector) ?? document;
  const excludes = (options.excludeSelectors ?? []).flatMap(selectorList);
  const hasHeading = Boolean(find(root, (node) => node.tag === "h1"));
  prepare(root, (element) => excludes.some((matches) => matches(element)));
  const converted = blocks(root, { origin: options.siteUrl && /^https?:/i.test(options.siteUrl) ? new URL(options.siteUrl).origin : undefined, siteUrl: options.siteUrl, resolveUrl: options.resolveUrl, dataImages: options.dataImages !== false }).join("\n\n");
  const separated = converted.includes(")[") ? replaceBeforeLink(converted, /(\))\[/g) : converted;
  let markdown = separated.includes("[ ") ? replaceBeforeLink(separated, /(\S)\[ +/g) : separated;

  if (!hasHeading && options.title !== false) {
    const text = titleText(document, findTitleHeading(document));
    if (text) markdown = `# ${text}\n\n${markdown}`;
  }
  return `${markdown.trim()}\n`;
}

export function convertPage(html: string, options: HtmlConvertOptions): ConvertedPage | null {
  const document = parsePage(html);
  if (!options.includeNoindex && isNoindex(document)) return null;
  const description = readDescription(document);
  return { markdown: documentToMarkdown(document, options), description };
}

function readDescription(document: Element) {
  const meta = find(document, (node) => node.tag === "meta" && node.attribute("name")?.trim().toLowerCase() === "description");
  return meta?.attribute("content")?.trim() ?? "";
}

export function readMeta(html: string | Element) {
  const document = typeof html === "string" ? parsePage(html) : html;
  const main = find(document, (node) => node.tag === "main") ?? find(document, (node) => node.tag === "article");
  const heading = (main && findTitleHeading(main)) ?? findTitleHeading(document);
  return { title: titleText(document, heading), description: readDescription(document) };
}

export function unresolvedFallbacks(html: string): string[] {
  const document = parse(html);
  const unresolved = resolveStreams(document);
  const root = select(document, undefined) ?? document;
  return unresolved.flatMap((children) => {
    const parent = children[0]?.parent;
    if (!parent || !isConnected(parent, root) || isConcealed(parent, root)) return [];
    const markdown = documentToMarkdown(createElement("#root", children), { title: false }).trim();
    return WORD.test(markdown) ? [markdown] : [];
  });
}

export function isNoindex(html: string | Element) {
  const document = typeof html === "string" ? parsePage(html) : html;
  const robots = findAll(document, (node) => node.tag === "meta" && node.attribute("name")?.trim().toLowerCase() === "robots");
  return robots.some((node) => {
    const directives = (node.attribute("content") ?? "").toLowerCase().split(/[\s,]+/);
    return directives.includes("noindex") || directives.includes("none");
  });
}

function isInert(node: Element, streamed: ReadonlySet<Node>) {
  for (let parent = closest(node, "template"); parent; parent = closest(parent, "template")) if (!streamed.has(parent)) return true;
  return false;
}

export function stripAgentOnly(html: string, document?: Element): string | undefined {
  if (!/data-ai-only/i.test(html)) return undefined;
  const root = document ?? parse(html);
  const streamed = streamedTemplates(root);
  const marked = findAll(root, (node) => node.hasAttribute(AGENT_ONLY) && !isInert(node, streamed));
  if (marked.length === 0) return undefined;
  let out = "";
  let position = 0;
  for (const node of marked) {
    if (node.start < position) continue;
    out += html.slice(position, node.start);
    position = node.end;
  }
  return out + html.slice(position);
}
