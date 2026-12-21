export interface ViewerPage {
  readonly path: string;
  readonly canonical: string;
}

export const VIEWER_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function wantsViewer(accept: string | null | undefined) {
  return (
    !!accept &&
    /^\s*text\/html\s*(?:[;,]|$)/i.test(accept) &&
    !/^\s*text\/html\s*;[^,]*\bq\s*=\s*0(?:\.0*)?\s*(?:[,;]|$)/i.test(accept) &&
    !/markdown/i.test(accept)
  );
}

export function viewerPage(markdown: string, page: ViewerPage): string {
  const path = page.path.replace(/^\/+/, "/");
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;"));
  const safeHref = (url: string) => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\u0000- ]/g, ""));
    return !scheme || /^(https?|mailto)$/i.test(scheme[1] ?? "");
  };
  const linkPattern = /\]\(([^()\s]+)(\s+"[^"]*")?\)|<(https?:\/\/[^\s<>]+)>|\bhttps?:\/\/[^\s<>()[\]"']+[^\s<>()[\]"'.,;:!?]/g;
  const anchor = (url: string) => (safeHref(url) ? `<a href="${escape(url)}">${escape(url)}</a>` : escape(url));
  const links = (text: string) => {
    let out = "";
    let last = 0;
    for (const match of text.matchAll(linkPattern)) {
      const index = match.index ?? 0;
      out += escape(text.slice(last, index));
      if (match[1] !== undefined) out += `](${anchor(match[1])}${escape(match[2] ?? "")})`;
      else if (match[3] !== undefined) out += `&lt;${anchor(match[3])}&gt;`;
      else out += anchor(match[0]);
      last = index + match[0].length;
    }
    return out + escape(text.slice(last));
  };
  const inline = (text: string) =>
    text
      .split(/(`{1,16}[^`]+`{1,16})/)
      .map((part, index) => (index % 2 === 1 ? `<span class="k">${escape(part)}</span>` : links(part)))
      .join("");

  let fence: string | null = null;
  let frontmatter = markdown.startsWith("---\n") || markdown.startsWith("---\r\n");
  let title = "";
  const lines = markdown.split(/\r?\n/).map((line, index) => {
    if (frontmatter) {
      if (index > 0 && /^---\s*$/.test(line)) frontmatter = false;
      return `<span class="m">${escape(line)}</span>`;
    }
    const fenceMarker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (fenceMarker && fenceMarker[0] === fence[0] && fenceMarker.length >= fence.length && line.trim() === fenceMarker) {
        fence = null;
        return `<span class="c ce">${escape(line)}</span>`;
      }
      return `<span class="c">${escape(line)}</span>`;
    }
    if (fenceMarker) {
      fence = fenceMarker;
      return `<span class="c cs">${escape(line)}</span>`;
    }
    const heading = /^(#{1,6})(\s.*)?$/.exec(line);
    if (heading) {
      if (!title && heading[1] === "#") title = (heading[2] ?? "").trim();
      return `<span class="h h${heading[1]?.length}"><span class="m">${heading[1]}</span>${inline(heading[2] ?? "")}</span>`;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) return inline(line).replace(/(<[^>]*>)|\|/g, (match, tag) => tag ?? '<span class="m">|</span>');
    if (/^\s*>/.test(line)) return `<span class="q">${inline(line)}</span>`;
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) return `<span class="m">${escape(line)}</span>`;
    const list = /^(\s*)([-*+]|\d{1,9}[.)])(\s.*)$/.exec(line);
    if (list) return `${list[1]}<span class="m">${escape(list[2] ?? "")}</span>${inline(list[3] ?? "")}`;
    return inline(line);
  });

  const style = [
    ":root{color-scheme:light dark;--bg:#fbfbfa;--fg:#1f2328;--dim:#6e7781;--accent:#0b62d6;--rule:#e4e4e0;--code:#f1f1ee;--quote:#57606a}",
    "@media (prefers-color-scheme:dark){:root{--bg:#0d1014;--fg:#e6e6e3;--dim:#8b949e;--accent:#6cb6ff;--rule:#262b33;--code:#161b22;--quote:#a0a8b3}}",
    "*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}",
    "body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.7 ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace}",
    "header{position:sticky;top:0;display:flex;gap:16px;align-items:center;justify-content:space-between;padding:10px 16px;border-bottom:1px solid var(--rule);background:var(--bg);font-size:13px;color:var(--dim)}",
    "header span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}header b{color:var(--fg);font-weight:600}",
    "main{max-width:84ch;margin:0 auto;padding:32px 16px 96px}",
    "pre{margin:0;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4}",
    "a{color:var(--accent);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--accent) 40%,transparent);text-underline-offset:3px}a:hover{text-decoration-color:var(--accent)}",
    ".m{color:var(--dim)}.h{font-weight:700}.h1{font-size:1.25em}.h2{font-size:1.1em}",
    ".c{display:inline-block;width:100%;background:var(--code);padding:0 12px}.cs{padding-top:8px;border-radius:6px 6px 0 0}.ce{padding-bottom:8px;border-radius:0 0 6px 6px}.q{color:var(--quote)}.k{background:var(--code);border-radius:4px}",
    "::selection{background:color-mix(in srgb,var(--accent) 25%,transparent)}",
  ].join("");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">`,
    `<title>${escape(title || path)}</title>`,
    `<link rel="canonical" href="${escape(page.canonical)}">`,
    `<style>${style}</style>`,
    "</head>",
    "<body>",
    `<header><span><b>${escape(path === "/" ? "/index.md" : `${path}.md`)}</b></span><a href="${escape(path)}">View page</a></header>`,
    `<main><pre>${lines.join("\n")}</pre></main>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
