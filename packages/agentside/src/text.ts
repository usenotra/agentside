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

const escapeChar = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
const PATTERN = new RegExp(
  `[${Object.keys(REPLACEMENTS).map(escapeChar).join("")}]|\\uD835[\\uDDD4-\\uDE07\\uDFEC-\\uDFF5]`,
  "g"
);
const FAST_CHECK = /[^\x00-\x7F]/;

function replace(char: string) {
  const mapped = REPLACEMENTS[char];
  if (mapped !== undefined) return mapped;
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x1d7ec) return String.fromCharCode(code - 0x1d7ec + 48);
  if (code >= 0x1d5ee) return String.fromCharCode(code - 0x1d5ee + 97);
  return String.fromCharCode(code - 0x1d5d4 + 65);
}

export function normalizeUnicode(text: string): string {
  return FAST_CHECK.test(text) ? text.replace(PATTERN, replace) : text;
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
  const stripped = pathname.replace(/\.md$/, "").replace(/\/+$/, "");
  return stripped === "" || stripped === "/index" ? "/" : stripped;
}

export function staticRoutePaths(routes: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(routes)
    .filter((pattern) => !pattern.includes("["))
    .map((pattern) => (pattern.length > 1 ? pattern.replace(/\/+$/, "") : pattern));
}
