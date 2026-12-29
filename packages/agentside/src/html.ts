import { descendants, type Element, find, findAll, hasClass, type Node, parse, remove, textContent } from "./dom.js";
import { markdownTitle } from "./llms.js";
import type { HtmlToMarkdownOptions } from "./types.js";

export type { HtmlToMarkdownOptions } from "./types.js";

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const DROP = new Set(["script", "style", "noscript", "template", "svg", "iframe", "canvas", "form", "button", "nav", "head", "select", "input", "textarea", "object", "embed", "audio", "video", "dialog", "math"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "dd", "details", "dialog", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main",
  "menu", "ol", "p", "pre", "section", "summary", "table", "ul", "tbody", "thead", "tfoot", "tr", "td", "th",
  "caption", "#root",
]);
const CARD_BLOCKS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "ul", "ol", "section", "article", "header", "footer"]);
const CELL_ROLES = new Set(["cell", "gridcell", "rowheader", "columnheader"]);

interface Context {
  readonly siteUrl: string | undefined;
  readonly resolveUrl: ((url: string) => string) | undefined;
  readonly dataImages: boolean;
}

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);/i;

function isAriaTable(element: Element) {
  const role = element.attrs["role"];
  return role === "table" || role === "grid";
}

const cards = new WeakMap<Element, boolean>();

function isCard(element: Element): boolean {
  if (element.tag !== "a") return false;
  const cached = cards.get(element);
  if (cached !== undefined) return cached;
  const result = hasCardLayout(element);
  cards.set(element, result);
  return result;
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

const containsBlock = new WeakMap<Element, boolean>();

function hasBlockContent(element: Element): boolean {
  const cached = containsBlock.get(element);
  if (cached !== undefined) return cached;
  const result = element.children.some(
    (child) => child.type === "element" && (BLOCK.has(child.tag) || (child.tag !== "a" && hasBlockContent(child)))
  );
  containsBlock.set(element, result);
  return result;
}

function isBlock(node: Node): node is Element {
  if (node.type !== "element") return false;
  if (BLOCK.has(node.tag) || isAriaTable(node) || isCard(node)) return true;
  return node.tag !== "a" && hasBlockContent(node);
}

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

function resolve(value: string, context: Context) {
  if (context.resolveUrl) {
    try {
      return context.resolveUrl(value);
    } catch {
      return value;
    }
  }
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
  return absolute.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function collapse(value: string) {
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

function inline(node: Node, context: Context): string {
  if (node.type === "text") return collapse(node.text).replace(/`/g, "\\`");
  if (node.type === "raw") return node.markdown;
  const children = () => node.children.map((child) => inline(child, context)).join("");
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
      const alt = collapse(node.attrs["alt"] ?? "").trim();
      if (!alt) return "";
      const src = url(node.attrs["src"], context, true);
      const escaped = alt.replace(/[[\]]/g, "\\$&");
      return src ? `![${escaped}](${src})` : escaped;
    }
    case "a": {
      const inner = children();
      const text = inner.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)).trim();
      const href = url(node.attrs["href"], context);
      if (!href || !text) return inner;
      const leading = /^\s/.test(inner) ? " " : "";
      const trailing = /\s$/.test(inner) ? " " : "";
      return `${leading}[${text}](${href})${trailing}`;
    }
    default:
      return isBlock(node) ? ` ${children()} ` : children();
  }
}

function escapeLineStart(line: string) {
  return line.replace(/^(\s*)([-+>]\s|#{1,6}\s)/, "$1\\$2");
}

function paragraph(value: string) {
  return value
    .split("\n")
    .map((line) => escapeLineStart(line.replace(/ {2,}/g, " ").trim()))
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join("\n")
    .trim();
}

function inlineText(element: Element, context: Context) {
  return paragraph(element.children.map((child) => inline(child, context)).join("")).replace(/\n+/g, " ");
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
  const line = (cells: readonly string[]) =>
    `|${Array.from({ length: width }, (_, index) => (cells[index] ? ` ${cells[index]} ` : " ")).join("|")}|`;
  return [[line(head?.cells ?? []), line(Array.from({ length: width }, () => "---")), ...body.map((row) => line(row.cells))].join("\n")];
}

function cell(element: Element, context: Context) {
  return inlineText(element, context).replace(/\|/g, "\\|");
}

function closestTable(node: Element) {
  let current = node.parent;
  while (current && current.tag !== "table") current = current.parent;
  return current;
}

function htmlTable(element: Element, context: Context) {
  const rows = findAll(element, (node) => node.tag === "tr" && closestTable(node) === element).map((row): Row => {
    const cells = row.children.filter((child): child is Element => child.type === "element" && (child.tag === "td" || child.tag === "th"));
    return {
      header: cells.length > 0 && (row.parent?.tag === "thead" || cells.every((node) => node.tag === "th")),
      cells: cells.map((node) => cell(node, context)),
    };
  });
  return table(rows);
}

function ariaTable(element: Element, context: Context) {
  const rows = findAll(element, (node) => node.attrs["role"] === "row").map((row): Row => {
    const cells = findAll(row, (node) => CELL_ROLES.has(node.attrs["role"] ?? ""));
    return {
      header: cells.length > 0 && cells.every((node) => node.attrs["role"] === "columnheader"),
      cells: cells.map((node) => cell(node, context)),
    };
  });
  return table(rows);
}

const LINE_CLASS = /(?:^|\s)line(?:\s|$)/;
const BLOCK_LINE_CLASS = /(?:^|\s)(?:line|block)(?:\s|$)/;

function codeBlock(element: Element) {
  const code = find(element, (node) => node.tag === "code") ?? element;
  const language =
    element.attrs["data-language"] ??
    /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(`${code.attrs["class"] ?? ""} ${element.attrs["class"] ?? ""}`)?.[1] ??
    "";
  const raw = textContent(code);
  const marked = findAll(element, (node) => hasClass(node, LINE_CLASS) || Object.hasOwn(node.attrs, "data-line"));
  const children = code.children.filter((child): child is Element => child.type === "element");
  const blockLines =
    children.length > 1 &&
    code.children.every((child) => child.type === "element" || !textContent(child).trim()) &&
    children.every((child) => child.tag === "div" || hasClass(child, BLOCK_LINE_CLASS));
  const body = raw.includes("\n")
    ? raw.replace(/^\n/, "").replace(/\n$/, "")
    : marked.length > 1
      ? marked.map(textContent).join("\n")
      : blockLines
        ? children.map(textContent).join("\n")
        : raw;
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
  const href = url(element.attrs["href"], context);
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
  let number = Number.parseInt(element.attrs["start"] ?? "1", 10) || 1;
  const items: string[] = [];
  for (const child of element.children) {
    if (child.type !== "element") continue;
    const content = child.tag === "li" ? blocks(child, context) : block(child, context);
    if (content.length === 0) continue;
    const marker = ordered ? `${number++}. ` : "- ";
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

function block(element: Element, context: Context): string[] {
  const verbatim = element.attrs["data-ai-content"];
  if (verbatim !== undefined) return verbatim.trim() ? [verbatim.trim()] : [];
  if (isAriaTable(element)) return ariaTable(element, context);
  if (isCard(element)) return card(element, context);
  if (HEADINGS.has(element.tag)) {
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
  if (Object.hasOwn(element.attrs, "data-ai-ignore") || excluded(element)) return true;
  return Object.hasOwn(element.attrs, "hidden") || element.attrs["aria-hidden"] === "true";
}

function shouldDrop(element: Element, excluded: (element: Element) => boolean) {
  if (Object.hasOwn(element.attrs, "data-ai-ignore") || excluded(element)) return true;
  if (Object.hasOwn(element.attrs, AGENT_ONLY)) return OPAQUE.has(element.tag);
  if (DROP.has(element.tag)) return true;
  if (Object.hasOwn(element.attrs, "hidden") || element.attrs["aria-hidden"] === "true") return true;
  return element.tag === "img" && !(element.attrs["alt"] ?? "").trim();
}

function label(element: Element) {
  return collapse(element.attrs["aria-label"] ?? "").trim();
}

function prepare(element: Element, excluded: (element: Element) => boolean) {
  element.children = element.children
    .map((child): Node =>
      child.type === "element" && child.tag === "svg" && label(child) && !isHidden(child, excluded)
        ? { type: "text", text: ` ${label(child)} `, parent: element }
        : child
    )
    .filter((child) => child.type !== "element" || !shouldDrop(child, excluded));
  for (const child of element.children) {
    if (child.type !== "element") continue;
    const content = child.attrs["data-ai-content"];
    if (content !== undefined) child.children = [{ type: "raw", markdown: content, parent: child }];
    else {
      prepare(child, excluded);
      if (HEADINGS.has(child.tag) && !textContent(child).trim() && label(child)) child.children = [{ type: "text", text: label(child), parent: child }];
    }
  }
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
    if (id) return (element) => element.attrs["id"] === id;
    if (className) {
      const pattern = new RegExp(`(?:^|\\s)${className}(?:\\s|$)`);
      return (element) => hasClass(element, pattern);
    }
    const expected = double ?? single ?? bare;
    const name = (attribute ?? "").toLowerCase();
    return (element) => Object.hasOwn(element.attrs, name) && (expected === undefined || element.attrs[name] === expected);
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
    if (Object.hasOwn(node.attrs, AGENT_ONLY) && !Object.hasOwn(node.attrs, "data-ai-ignore")) continue;
    if (isHidden(node, () => false)) return true;
  }
  return false;
}

function findTitleHeading(root: Element) {
  return find(root, (node) => node.tag === "h1" && !isConcealed(node, root));
}

function headingText(heading: Element) {
  const content = heading.attrs["data-ai-content"];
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

export function htmlToMarkdown(html: string, options: HtmlToMarkdownOptions = {}): string {
  const document = parse(html);
  const root = select(document, options.selector) ?? document;
  const excludes = (options.excludeSelectors ?? []).flatMap(selectorList);
  const hasHeading = Boolean(find(root, (node) => node.tag === "h1"));
  prepare(root, (element) => excludes.some((matches) => matches(element)));
  const converted = blocks(root, { siteUrl: options.siteUrl, resolveUrl: options.resolveUrl, dataImages: options.dataImages !== false }).join("\n\n");
  let markdown = replaceBeforeLink(replaceBeforeLink(converted, /(\))\[/g), /(\S)\[ +/g);

  if (!hasHeading && options.title !== false) {
    const text = titleText(document, findTitleHeading(document));
    if (text) markdown = `# ${text}\n\n${markdown}`;
  }
  return `${markdown.trim()}\n`;
}

export function readMeta(html: string) {
  const document = parse(html);
  const main = find(document, (node) => node.tag === "main") ?? find(document, (node) => node.tag === "article");
  const heading = (main && findTitleHeading(main)) ?? findTitleHeading(document);
  const description = find(document, (node) => node.tag === "meta" && node.attrs["name"]?.trim().toLowerCase() === "description");
  return { title: titleText(document, heading), description: description?.attrs["content"]?.trim() ?? "" };
}

export function isNoindex(html: string) {
  const robots = findAll(parse(html), (node) => node.tag === "meta" && node.attrs["name"]?.trim().toLowerCase() === "robots");
  return robots.some((node) => {
    const directives = (node.attrs["content"] ?? "").toLowerCase().split(/[\s,]+/);
    return directives.includes("noindex") || directives.includes("none");
  });
}

export function stripAgentOnly(html: string): string | undefined {
  const marked = findAll(parse(html), (node) => Object.hasOwn(node.attrs, AGENT_ONLY));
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
