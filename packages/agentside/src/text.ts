const REPLACEMENTS: Record<string, string> = {
  "​": "", "‌": "", "‍": "", "﻿": "", "️": "", "⃣": "", "­": "",
  " ": " ", " ": " ", " ": " ",
  "‐": "-", "‑": "-", "–": "-", "—": "--",
  "‘": "'", "’": "'", "‚": "'", "ʼ": "'", "ʻ": "'",
  "“": '"', "”": '"', "„": '"', "«": '"', "»": '"',
  "…": "...", "•": "-", "·": "-", "→": "->", "←": "<-",
  "×": "x", "÷": "/", "≈": "~=", "≥": ">=",
  "¢": "c", "₹": "INR ", "€": "EUR ", "£": "GBP ", "¥": "JPY ",
  "₩": "KRW ", "₽": "RUB ", "₺": "TRY ", "₨": "Rs.", "֏": "AMD ",
  "₼": "AZN ", "৳": "BDT ", "₡": "CRC ", "₾": "GEL ", "₪": "ILS ",
  "₸": "KZT ", "₦": "NGN ", "₱": "PHP ", "฿": "THB ",
};

const BY_CODE = new Map(Object.entries(REPLACEMENTS).map(([char, mapped]) => [char.charCodeAt(0), mapped]));
const CANDIDATE = /[^\x00-\x9f]/g;

function mathLetter(low: number): string | undefined {
  if (low >= 0xdfec && low <= 0xdff5) return String.fromCharCode(low - 0xdfec + 48);
  if (low >= 0xddee && low <= 0xde07) return String.fromCharCode(low - 0xddee + 97);
  if (low >= 0xddd4 && low <= 0xdded) return String.fromCharCode(low - 0xddd4 + 65);
  return undefined;
}

export function normalizeUnicode(text: string): string {
  let out = "";
  let last = 0;
  CANDIDATE.lastIndex = 0;
  while (CANDIDATE.test(text)) {
    const i = CANDIDATE.lastIndex - 1;
    const c = text.charCodeAt(i);
    const mapped = c === 0xd835 ? mathLetter(text.charCodeAt(i + 1)) : BY_CODE.get(c);
    if (mapped === undefined) continue;
    out += text.slice(last, i) + mapped;
    last = c === 0xd835 ? i + 2 : i + 1;
    CANDIDATE.lastIndex = last;
  }
  return last === 0 ? text : out + text.slice(last);
}

export function estimateTokens(text: string): number {
  let count = 0;
  let afterSpace = true;
  for (let i = 0, length = text.length; i < length; i++) {
    const c = text.charCodeAt(i);
    const space = c === 32 || (c <= 13 && c >= 9);
    if (afterSpace && !space) count++;
    afterSpace = space;
  }
  return count;
}

export function toMarkdownPath(pathname: string): string {
  if (pathname.endsWith(".md")) return pathname;
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/index.md" : `${trimmed}.md`;
}

export function toPagePath(pathname: string): string {
  const page = pathname.endsWith(".md") ? pathname.slice(0, -3) : pathname;
  const stripped = page.endsWith("/") ? page.replace(/\/+$/, "") : page;
  return stripped === "" || stripped === "/index" ? "/" : stripped;
}

export function plainPath(pathname: string): string {
  let path = pathname;
  if (path.includes("%")) {
    try {
      path = decodeURIComponent(path);
    } catch {}
  }
  if (!/\\|\/\/|\/\.{1,2}(?:\/|$)/.test(path)) return path;
  const segments: string[] = [];
  for (const segment of path.split(/[\\/]+/)) {
    if (segment === "..") segments.pop();
    else if (segment !== "" && segment !== ".") segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

export function staticRoutePaths(routes: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(routes)
    .filter((pattern) => !pattern.includes("["))
    .map((pattern) => (pattern.length > 1 ? pattern.replace(/\/+$/, "") : pattern));
}
