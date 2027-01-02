import { descendants, type Element, findAll, isConnected, type Node, streamMarkers } from "./dom.js";

type Markers = ReadonlyMap<Node, string>;

interface Delivery {
  readonly content: string | Element;
  readonly target: string;
  readonly end?: string;
  readonly keepTarget?: boolean;
  readonly release?: string;
}

const REACT_INSTRUCTION = /\$R([CRS])\("([^"]*)","([^"]*)"/g;
const SOLID_RELEASE = /\$df(?:\("([^"]*)"|s\("([^"]*)",\d+,0\)|j\(\[([^\]]*)\]\))/g;
const REACT_END = "/$";
const OPENS = new Set(["$", "$?", "$!", "$~", "&"]);
const CLOSES = new Set([REACT_END, "/&"]);

function executedCode(script: Element) {
  const code = script.children[0];
  return script.unclosed || code?.type !== "text" ? "" : code.text;
}

function reactDeliveries(code: string): Delivery[] {
  if (!code.includes("$R")) return [];
  return [...code.matchAll(REACT_INSTRUCTION)].map(([, kind, first = "", second = ""]) =>
    kind === "S" ? { content: first, target: second } : { content: second, target: first, end: REACT_END }
  );
}

function solidReleases(code: string): string[] {
  if (!code.includes("$df")) return [];
  return [...code.matchAll(SOLID_RELEASE)].flatMap(([, single, styled, group]) => group?.match(/[^",\s]+/g) ?? single ?? styled ?? []);
}

function isFollowedByScript(template: Element) {
  const siblings = template.parent?.children ?? [];
  const next = siblings[siblings.indexOf(template) + 1];
  return next?.type === "element" && next.tag === "script" && !next.unclosed;
}

function templateTarget(template: Element) {
  const id = template.attribute("id");
  return template.attribute("data-hono-target") ?? (id && `pl-${id}`);
}

export function streamedTemplates(document: Element): ReadonlySet<Node> {
  const templates = findAll(document, (node) => node.tag === "template");
  const ids = new Set(templates.map((template) => template.attribute("id")));
  return new Set(
    templates.filter((template) => {
      const target = templateTarget(template);
      return target !== undefined && ids.has(target);
    })
  );
}

function templateDeliveries(content: Element): Delivery[] {
  const id = content.attribute("id");
  const segment = content.attribute("data-sid");
  const boundary = content.attribute("data-bid");
  const placeholder = content.attribute("data-pid");
  const hono = content.attribute("data-hono-target");
  if (segment && boundary) return [{ content: segment, target: boundary, end: REACT_END }];
  if (segment && placeholder) return [{ content: segment, target: placeholder }];
  if (hono && !isFollowedByScript(content)) return [];
  if (hono?.startsWith("H:")) return [{ content, target: hono, end: REACT_END }];
  if (hono) return [{ content, target: hono, end: hono, keepTarget: true }];
  return id ? [{ content, target: `pl-${id}`, end: `pl-${id}`, release: id }] : [];
}

function markoDeliveries(content: Element, targets: ReadonlyMap<string, Node[]>): Delivery[] {
  const id = content.attribute("m_");
  if (!id) return [];
  const target = `M_!^${id}`;
  return [targets.has(target) ? { content, target, end: `M_!${id}`, keepTarget: true } : { content, target: `M_#${id}` }];
}

function preactDeliveries(content: Element): Delivery[] {
  const id = content.attribute("data-target");
  return id ? [{ content, target: `$s:${id}`, end: `/$s:${id}`, keepTarget: true }] : [];
}

function deliveriesIn(node: Element, targets: ReadonlyMap<string, Node[]>): Delivery[] {
  switch (node.tag) {
    case "script":
      return reactDeliveries(executedCode(node));
    case "template":
      return templateDeliveries(node);
    case "preact-island":
      return preactDeliveries(node);
    case "t":
      return markoDeliveries(node, targets);
    default:
      return [];
  }
}

function fallbackEnd(key: string): string | undefined {
  if (key === "$?" || key === "$!" || /^H:\d+$/.test(key)) return REACT_END;
  if (key.startsWith("pl-")) return key;
  const preact = /^\$s!?:(.+)$/.exec(key);
  if (preact) return `/$s:${preact[1]}`;
  return key.startsWith("M_!^") ? `M_!${key.slice(4)}` : undefined;
}

function findEnd(siblings: readonly Node[], from: number, end: string, markers: Markers) {
  let depth = 0;
  for (let index = from; index < siblings.length; index++) {
    const sibling = siblings[index];
    const marker = sibling && markers.get(sibling);
    if (marker === undefined) continue;
    if (end !== REACT_END) {
      if (marker === end) return index;
    } else if (OPENS.has(marker)) depth++;
    else if (CLOSES.has(marker) && depth-- === 0) return index;
  }
  return -1;
}

function replaceChildren(parent: Element, start: number, end: number, content: readonly Node[]) {
  const { children } = parent;
  for (const child of children.slice(start, end)) child.parent = null;
  for (const child of content) child.parent = parent;
  parent.children = [...children.slice(0, start), ...content, ...children.slice(end)];
}

function removeMarkers(parent: Element, markers: Markers) {
  const children: Node[] = [];
  for (const child of parent.children) {
    if (markers.has(child)) continue;
    const last = children.at(-1);
    if (child.type === "text" && last?.type === "text") last.text += child.text;
    else children.push(child);
  }
  parent.children = children;
}

export function resolveStreams(document: Element): Node[][] {
  const markers = streamMarkers.get(document);
  if (!markers) return [];
  streamMarkers.delete(document);

  const targets = new Map<string, Node[]>();
  const register = (key: string, node: Node) => {
    if (!targets.get(key)?.push(node)) targets.set(key, [node]);
  };
  for (const [marker, data] of markers) if (/^[$M]/.test(data)) register(data, marker);
  const deliveries: Delivery[] = [];
  const templates: Element[] = [];
  const released = new Set<string>();
  for (const node of descendants(document)) {
    const id = node.attribute("id");
    if (id) register(id, node);
    if (node.tag === "template") templates.push(node);
    if (node.tag === "script") for (const key of solidReleases(executedCode(node))) released.add(key);
    deliveries.push(...deliveriesIn(node, targets));
  }
  const lookup = (key: string) => targets.get(key)?.find((node) => isConnected(node, document));

  const awaitsChunk = (content: Element) =>
    content.tag === "t" && [...markers].some(([marker, data]) => data.startsWith("M_#") && isConnected(marker, content));

  const parents = new Set<Element>();
  const ordered = [...deliveries.filter(({ end }) => end === undefined), ...deliveries.filter(({ end }) => end !== undefined)];
  for (const { content, target: key, end, keepTarget, release } of ordered) {
    if (!targets.has(key) || (release !== undefined && !released.has(release))) continue;
    if (typeof content !== "string" && (content.unclosed || awaitsChunk(content))) continue;
    const segment = typeof content === "string" ? lookup(content) : content;
    if (segment?.type !== "element") continue;
    segment.parent = null;
    const target = lookup(key);
    const parent = target?.parent;
    if (!target || !parent) continue;
    const index = parent.children.indexOf(target);
    const start = keepTarget ? index + 1 : index;
    const stop = end === undefined ? index + 1 : findEnd(parent.children, index + 1, end, markers);
    if (stop === -1) continue;
    const before = parent.children[index - 1];
    if (before && markers.get(before) === "$?") markers.set(before, "$");
    if (markers.has(target)) markers.set(target, "");
    replaceChildren(parent, start, stop, segment.children);
    segment.children = [];
    parents.add(parent);
  }
  for (const template of templates) template.children = [];

  const unresolved: Node[][] = [];
  for (const [key, nodes] of targets) {
    const end = fallbackEnd(key);
    if (end === undefined) continue;
    for (const node of nodes) {
      const { parent } = node;
      if (!parent || (markers.has(node) && markers.get(node) !== key) || !isConnected(node, document)) continue;
      const start = parent.children.indexOf(node) + 1;
      const stop = findEnd(parent.children, start, end, markers);
      if (stop !== -1) unresolved.push(parent.children.slice(start, stop).map((child) => (child.type === "text" ? { ...child } : child)));
    }
  }

  for (const marker of markers.keys()) if (marker.parent) parents.add(marker.parent);
  for (const parent of parents) removeMarkers(parent, markers);
  return unresolved;
}
