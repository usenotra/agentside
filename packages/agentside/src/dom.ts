export interface Element {
  readonly type: "element";
  readonly tag: string;
  isCard: boolean | undefined;
  hasBlocks: boolean | undefined;
  children: Node[];
  parent: Element | null;
  readonly start: number;
  end: number;
  unclosed: boolean;
  attribute(name: string): string | undefined;
  hasAttribute(name: string): boolean;
}

export interface Text {
  readonly type: "text";
  text: string;
  parent: Element | null;
}

export interface Raw {
  readonly type: "raw";
  readonly markdown: string;
  parent: Element | null;
}

export type Node = Element | Text | Raw;

export const streamMarkers = new WeakMap<Element, Map<Node, string>>();

const STREAM_START = /^(?:\$[?!]$|\$s!?:|M_!\^)/;
const STREAM_MARKER = /^(?:\/?[$&]|\$[?!~]|\/?\$s!?:.+|pl-.+|E:\d+|M_[#!].+)$/;
const STREAM_TEMPLATE = /^(?:pl-|[HE]:\d)/;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const MAX_DEPTH = 512;
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "noscript", "template", "xmp", "iframe", "svg", "math"]);
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer",
  "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre",
  "section", "table", "ul",
]);
interface ImpliedEnd {
  readonly closes: readonly string[];
  readonly scope: readonly string[];
}

const IMPLIED_END = new Map<string, ImpliedEnd>(Object.entries({
  li: { closes: ["li"], scope: ["ul", "ol", "menu"] },
  dt: { closes: ["dt", "dd"], scope: ["dl"] },
  dd: { closes: ["dt", "dd"], scope: ["dl"] },
  tr: { closes: ["tr", "td", "th"], scope: ["table", "thead", "tbody", "tfoot"] },
  td: { closes: ["td", "th"], scope: ["tr", "table"] },
  th: { closes: ["td", "th"], scope: ["tr", "table"] },
  thead: { closes: ["thead", "tbody", "tfoot", "tr", "td", "th"], scope: ["table"] },
  tbody: { closes: ["thead", "tbody", "tfoot", "tr", "td", "th"], scope: ["table"] },
  tfoot: { closes: ["thead", "tbody", "tfoot", "tr", "td", "th"], scope: ["table"] },
  option: { closes: ["option"], scope: ["select", "datalist"] },
}));

const NAMED = new Map(
  "AElig:198,Aacute:193,Acirc:194,Agrave:192,Alpha:913,Aring:197,Atilde:195,Auml:196,Beta:914,Ccedil:199,Chi:935,Dagger:8225,Delta:916,ETH:208,Eacute:201,Ecirc:202,Egrave:200,Epsilon:917,Eta:919,Euml:203,Gamma:915,Iacute:205,Icirc:206,Igrave:204,Iota:921,Iuml:207,Kappa:922,Lambda:923,Mu:924,Ntilde:209,Nu:925,OElig:338,Oacute:211,Ocirc:212,Ograve:210,Omega:937,Omicron:927,Oslash:216,Otilde:213,Ouml:214,Phi:934,Pi:928,Prime:8243,Psi:936,Rho:929,Scaron:352,Sigma:931,THORN:222,Tau:932,Theta:920,Uacute:218,Ucirc:219,Ugrave:217,Upsilon:933,Uuml:220,Xi:926,Yacute:221,Yuml:376,Zeta:918,aacute:225,acirc:226,acute:180,aelig:230,agrave:224,alefsym:8501,alpha:945,amp:38,and:8743,ang:8736,aring:229,asymp:8776,atilde:227,auml:228,bdquo:8222,beta:946,brvbar:166,bull:8226,cap:8745,ccedil:231,cedil:184,cent:162,chi:967,circ:710,clubs:9827,cong:8773,copy:169,crarr:8629,cup:8746,curren:164,dArr:8659,dagger:8224,darr:8595,deg:176,delta:948,diams:9830,divide:247,eacute:233,ecirc:234,egrave:232,empty:8709,emsp:8195,ensp:8194,epsilon:949,equiv:8801,eta:951,eth:240,euml:235,euro:8364,exist:8707,fnof:402,forall:8704,frac12:189,frac14:188,frac34:190,frasl:8260,gamma:947,ge:8805,gt:62,hArr:8660,harr:8596,hearts:9829,hellip:8230,iacute:237,icirc:238,iexcl:161,igrave:236,image:8465,infin:8734,int:8747,iota:953,iquest:191,isin:8712,iuml:239,kappa:954,lArr:8656,lambda:955,lang:9001,laquo:171,larr:8592,lceil:8968,ldquo:8220,le:8804,lfloor:8970,lowast:8727,loz:9674,lrm:8206,lsaquo:8249,lsquo:8216,lt:60,macr:175,mdash:8212,micro:181,middot:183,minus:8722,mu:956,nabla:8711,nbsp:160,ndash:8211,ne:8800,ni:8715,not:172,notin:8713,nsub:8836,ntilde:241,nu:957,oacute:243,ocirc:244,oelig:339,ograve:242,oline:8254,omega:969,omicron:959,oplus:8853,or:8744,ordf:170,ordm:186,oslash:248,otilde:245,otimes:8855,ouml:246,para:182,part:8706,permil:8240,perp:8869,phi:966,pi:960,piv:982,plusmn:177,pound:163,prime:8242,prod:8719,prop:8733,psi:968,quot:34,rArr:8658,radic:8730,rang:9002,raquo:187,rarr:8594,rceil:8969,rdquo:8221,real:8476,reg:174,rfloor:8971,rho:961,rlm:8207,rsaquo:8250,rsquo:8217,sbquo:8218,scaron:353,sdot:8901,sect:167,shy:173,sigma:963,sigmaf:962,sim:8764,spades:9824,sub:8834,sube:8838,sum:8721,sup:8835,sup1:185,sup2:178,sup3:179,supe:8839,szlig:223,tau:964,there4:8756,theta:952,thetasym:977,thinsp:8201,thorn:254,tilde:732,times:215,trade:8482,uArr:8657,uacute:250,uarr:8593,ucirc:251,ugrave:249,uml:168,upsih:978,upsilon:965,uuml:252,weierp:8472,xi:958,yacute:253,yen:165,yuml:255,zeta:950,zwj:8205,zwnj:8204,apos:39,AMP:38,LT:60,GT:62,QUOT:34,COPY:169,REG:174"
    .split(",")
    .map((entry): [string, string] => {
      const [name = "", code = "0"] = entry.split(":");
      return [name, String.fromCodePoint(Number(code))];
    })
);

const LEGACY = new Set(["amp", "lt", "gt", "quot", "nbsp", "copy", "reg", "AMP", "LT", "GT", "QUOT"]);

export function decodeEntities(value: string, attribute = false): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*)(;?)/gi, (match, entity: string, semicolon: string, offset: number) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const decoded = NAMED.get(entity);
    if (decoded === undefined) return match;
    if (semicolon) return decoded;
    const next = value[offset + match.length] ?? "";
    if (!LEGACY.has(entity) || (attribute && /[=a-z0-9]/i.test(next))) return match;
    return decoded;
  });
}

interface Tag {
  readonly name: string;
  readonly isVoid: boolean;
  readonly closesParagraph: boolean;
  readonly implied: ImpliedEnd | undefined;
  readonly rawEnd: RegExp | undefined;
}

function describeTag(name: string): Tag {
  return {
    name,
    isVoid: VOID.has(name),
    closesParagraph: CLOSES_P.has(name),
    implied: IMPLIED_END.get(name),
    rawEnd: RAW_TEXT.has(name) ? new RegExp(`${name}(?=[\\s/>]|$)`, "iy") : undefined,
  };
}

const TAGS = new Map(
  ["a", "b", "body", "button", "code", "em", "i", "label", "span", "strong", ...VOID, ...CLOSES_P, ...IMPLIED_END.keys(), ...RAW_TEXT].map((name) => [name, describeTag(name)])
);

function tagNamed(name: string) {
  const known = TAGS.get(name);
  if (known) return known;
  const lower = name.toLowerCase();
  return TAGS.get(lower) ?? describeTag(lower);
}

const TAB = 9;
const SPACE = 32;
const BANG = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const SLASH = 47;
const EQUALS = 61;
const GREATER = 62;
const QUESTION = 63;

function isSpace(code: number) {
  return code === SPACE || (code >= TAB && code <= 13);
}

function isLetter(code: number) {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function skipSpaces(html: string, from: number) {
  let position = from;
  while (isSpace(html.charCodeAt(position))) position++;
  return position;
}

function rawTextEnd(html: string, closing: RegExp, from: number) {
  for (let start = html.indexOf("</", from); start !== -1; start = html.indexOf("</", start + 2)) {
    closing.lastIndex = start + 2;
    if (closing.test(html)) return start;
  }
  return -1;
}

function nameBit(first: number, length: number) {
  return 1 << (((first | 32) + length * 4) & 31);
}

class ParsedElement implements Element {
  readonly type = "element";
  children: Node[] = [];
  parent: Element | null = null;
  end: number;
  unclosed = false;
  isCard: boolean | undefined = undefined;
  hasBlocks: boolean | undefined = undefined;
  private names = 0;
  private asked = "";
  private answer: string | undefined = undefined;

  constructor(
    readonly tag: string,
    readonly start: number,
    private readonly html: string,
    private readonly nameEnd: number
  ) {
    this.end = start;
  }

  attribute(name: string) {
    if ((this.names & nameBit(name.charCodeAt(0), name.length)) === 0) return undefined;
    if (this.asked !== name) {
      this.asked = name;
      this.answer = undefined;
      this.scan(name);
    }
    return this.answer;
  }

  hasAttribute(name: string) {
    return this.attribute(name) !== undefined;
  }

  scan(wanted?: string) {
    const { html } = this;
    let cursor = this.nameEnd;
    let names = 0;
    let selfClosing = false;
    while (cursor < html.length) {
      const code = html.charCodeAt(cursor);
      if (code === GREATER) break;
      if (code === SLASH || isSpace(code)) {
        selfClosing = code === SLASH;
        cursor++;
        continue;
      }
      selfClosing = false;
      const nameStart = cursor++;
      let char = html.charCodeAt(cursor);
      while (cursor < html.length && char !== EQUALS && char !== GREATER && char !== SLASH && !isSpace(char)) char = html.charCodeAt(++cursor);
      const nameEnd = cursor;
      names |= nameBit(code, nameEnd - nameStart);
      let valueStart = cursor;
      let valueEnd = cursor;
      const equals = char === EQUALS ? cursor : skipSpaces(html, cursor);
      if (html.charCodeAt(equals) === EQUALS) {
        cursor = skipSpaces(html, equals + 1);
        const quote = html.charCodeAt(cursor);
        if (quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE) {
          const close = html.indexOf(quote === DOUBLE_QUOTE ? '"' : "'", cursor + 1);
          valueStart = cursor + 1;
          valueEnd = close === -1 ? html.length : close;
          cursor = valueEnd + 1;
        } else {
          valueStart = cursor;
          while (cursor < html.length && html.charCodeAt(cursor) !== GREATER && !isSpace(html.charCodeAt(cursor))) cursor++;
          valueEnd = cursor;
        }
      }
      if (wanted?.length === nameEnd - nameStart && html.slice(nameStart, nameEnd).toLowerCase() === wanted) {
        this.answer = decodeEntities(html.slice(valueStart, valueEnd), true);
        return cursor;
      }
    }
    this.names = names;
    return selfClosing ? -cursor : cursor;
  }
}

export function createElement(tag: string, children: Node[] = []): Element {
  const node = new ParsedElement(tag, 0, "", 0);
  node.children = children;
  return node;
}

export function parse(html: string): Element {
  const root = createElement("#root");
  const stack: Element[] = [root];
  const flattened = new Map<string, number>();
  let current = root;
  let paragraphs = 0;
  const append = (node: Node) => {
    node.parent = current;
    current.children.push(node);
  };
  const text = (value: string) => {
    const decoded = decodeEntities(value);
    // Comments (e.g. React's `<!-- -->` between interpolations) split one run of text into several nodes.
    const last = current.children[current.children.length - 1];
    if (last?.type === "text") last.text += decoded;
    else append({ type: "text", text: decoded, parent: null });
  };
  const lastIndex = (tag: string) => {
    for (let index = stack.length - 1; index > 0; index--) if (stack[index]?.tag === tag) return index;
    return -1;
  };
  const closeTo = (index: number, at: number) => {
    if (stack.length <= index) return;
    while (stack.length > index) {
      const node = stack.pop();
      if (!node) break;
      node.end = at;
      if (node.tag === "p") paragraphs--;
    }
    current = stack[index - 1] ?? root;
    if (flattened.size > 0) flattened.clear();
  };
  const open = (tag: Tag, at: number) => {
    if (paragraphs > 0 && tag.closesParagraph) {
      const index = lastIndex("p");
      if (index > 0 && !stack.slice(index).some((node) => node.tag === "button" || node.tag === "table" || node.tag === "template")) closeTo(index, at);
    }
    const { implied } = tag;
    if (!implied) return;
    for (let index = stack.length - 1; index > 0; index--) {
      const node = stack[index];
      if (!node || node.tag === "template" || implied.scope.includes(node.tag)) return;
      if (implied.closes.includes(node.tag)) {
        closeTo(index, at);
        return;
      }
    }
  };

  let markers: Map<Node, string> | undefined;
  let position = 0;
  while (position < html.length) {
    const start = html.indexOf("<", position);
    if (start === -1) {
      text(html.slice(position));
      break;
    }
    if (start > position) text(html.slice(position, start));
    const next = html.charCodeAt(start + 1);

    if (next === SLASH) {
      const nameEnd = start + 2 + current.tag.length;
      if (flattened.size === 0 && current !== root && html.charCodeAt(nameEnd) === GREATER && html.startsWith(current.tag, start + 2)) {
        closeTo(stack.length - 1, nameEnd + 1);
        position = nameEnd + 1;
        continue;
      }
      const end = html.indexOf(">", start);
      if (end === -1) {
        text(html.slice(start));
        break;
      }
      position = end + 1;
      const tag = html.slice(start + 2, end).trim().toLowerCase();
      const pending = flattened.get(tag) ?? 0;
      if (pending > 0) {
        flattened.set(tag, pending - 1);
        continue;
      }
      const index = lastIndex(tag);
      if (index > 0) {
        closeTo(index + 1, start);
        closeTo(index, end + 1);
      }
      continue;
    }
    if (next === BANG && html.startsWith("--", start + 2)) {
      const end = html.indexOf("-->", start + 4);
      position = end === -1 ? html.length : end + 3;
      const first = html[start + 4];
      if (!markers && first !== "$" && first !== "M") continue;
      const data = html.slice(start + 4, position - 3);
      if (!markers && STREAM_START.test(data)) markers = new Map();
      if (markers && STREAM_MARKER.test(data)) {
        const marker: Raw = { type: "raw", markdown: "", parent: null };
        append(marker);
        markers.set(marker, data);
      }
      continue;
    }
    if (next === BANG || next === QUESTION) {
      const end = html.indexOf(">", start);
      position = end === -1 ? html.length : end + 1;
      continue;
    }
    if (!isLetter(next)) {
      text("<");
      position = start + 1;
      continue;
    }

    let cursor = start + 1;
    for (let code = next; cursor < html.length && code !== GREATER && code !== SLASH && !isSpace(code); ) code = html.charCodeAt(++cursor);
    const tag = tagNamed(html.slice(start + 1, cursor));
    const node = new ParsedElement(tag.name, start, html, cursor);
    const scanned = node.scan();
    position = Math.min(Math.abs(scanned) + 1, html.length);
    node.end = position;

    if (paragraphs > 0 || tag.implied) open(tag, start);
    append(node);
    if (tag.isVoid || scanned < 0) continue;
    if (tag.name === "template" && STREAM_TEMPLATE.test(node.attribute("id") ?? "")) markers ??= new Map();
    if (tag.rawEnd && !(markers && tag.name === "template")) {
      const close = rawTextEnd(html, tag.rawEnd, position);
      const content = html.slice(position, close === -1 ? html.length : close);
      if (content) node.children.push({ type: "text", text: tag.name === "title" || tag.name === "textarea" ? decodeEntities(content) : content, parent: node });
      const after = close === -1 ? -1 : html.indexOf(">", close);
      position = after === -1 ? html.length : after + 1;
      node.end = position;
      node.unclosed = after === -1;
      continue;
    }
    if (stack.length < MAX_DEPTH) {
      stack.push(node);
      current = node;
      if (tag.name === "p") paragraphs++;
    } else flattened.set(tag.name, (flattened.get(tag.name) ?? 0) + 1);
  }
  for (const node of stack) node.unclosed = true;
  closeTo(1, html.length);
  root.end = html.length;
  if (markers) streamMarkers.set(root, markers);
  return root;
}

export function textContent(node: Node): string {
  if (node.type === "text") return node.text;
  if (node.type === "raw") return node.markdown;
  let out = "";
  for (const child of node.children) out += textContent(child);
  return out;
}

export function* descendants(node: Element): Generator<Element> {
  const pending = [node.children.values()];
  while (pending.length > 0) {
    const next = pending[pending.length - 1]?.next();
    if (!next || next.done) {
      pending.pop();
      continue;
    }
    if (next.value.type !== "element") continue;
    yield next.value;
    pending.push(next.value.children.values());
  }
}

export function find(node: Element, predicate: (element: Element) => boolean): Element | undefined {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (predicate(child)) return child;
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
}

export function findAll(node: Element, predicate: (element: Element) => boolean, out: Element[] = []): Element[] {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (predicate(child)) out.push(child);
    findAll(child, predicate, out);
  }
  return out;
}

export function remove(node: Node) {
  const parent = node.parent;
  if (!parent) return;
  parent.children = parent.children.filter((child) => child !== node);
  node.parent = null;
}

export function isConnected(node: Node, root: Element) {
  let current: Node | null = node;
  while (current && current !== root) current = current.parent;
  return current === root;
}

export function hasClass(element: Element, pattern: RegExp) {
  return pattern.test(element.attribute("class") ?? "");
}
