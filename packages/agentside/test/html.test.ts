import { expect, test } from "bun:test";

import { htmlToMarkdown } from "../src/build.js";

test("converts only <main>, dropping nav, hidden and ignored elements inside it", () => {
  const html = `<html><body><header>site header</header><main>
    <nav>table of contents</nav>
    <h1>Title</h1>
    <p>Hello <a href="/x">link</a> and <img src="/a.png" alt="pic"></p>
    <div data-ai-ignore>secret</div><div hidden>hidden</div><span aria-hidden="true">decoration</span>
    <div data-ai-content="**Chart:** revenue up 20%"><canvas></canvas></div>
  </main><footer>foot</footer></body></html>`;
  expect(htmlToMarkdown(html, { siteUrl: "https://example.com" })).toBe(
    "# Title\n\nHello [link](https://example.com/x) and ![pic](https://example.com/a.png)\n\n**Chart:** revenue up 20%\n"
  );
});

test("data-ai-only keeps hidden agent-only content in the markdown, inside <main>", () => {
  const html = `<main><h1>Title</h1>
    <div hidden data-ai-only><p>Only agents read this.</p></div>
    <p>Visible <span aria-hidden="true" data-ai-only>(for agents)</span></p>
    <div hidden>still hidden</div><div hidden data-ai-only data-ai-ignore>ignore wins</div>
    <nav data-ai-only><p>Agent nav</p></nav><nav>Site nav</nav><script data-ai-only>track()</script>
  </main>`;
  expect(htmlToMarkdown(html)).toBe("# Title\n\nOnly agents read this.\n\nVisible (for agents)\n\nAgent nav\n");
});

test("excludeSelectors drops site chrome inside <main>, with the selector syntax and its error", () => {
  const html = `<main><h1>Title</h1><div class="cookie-banner notice">We use cookies</div><p>Kept</p>
    <p><a id="edit" href="/edit">Edit this page</a></p><aside data-kind="ad">Buy now</aside><aside data-kind="tip">Tip</aside></main>`;
  expect(htmlToMarkdown(html, { excludeSelectors: [".cookie-banner", "a#edit, aside[data-kind=ad]"] })).toBe("# Title\n\nKept\n\nTip\n");
  expect(() => htmlToMarkdown(html, { excludeSelectors: ["main .cookie-banner"] })).toThrow(/unsupported selector/);
});

test("data-ai-content works on inline elements too", () => {
  expect(htmlToMarkdown(`<main><p>Price: <span data-ai-content="**$29** a month">widget</span> today</p></main>`)).toBe(
    "Price: **$29** a month today\n"
  );
});

test("links stay relative without siteUrl", () => {
  expect(htmlToMarkdown(`<main><a href="/x">x</a></main>`)).toBe("[x](/x)\n");
});

test("tables become GFM tables and <dl> becomes term/definition pairs", () => {
  const html = `<main>
    <table><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td>Starter</td><td>$29</td></tr></tbody></table>
    <dl><dt>Term</dt><dd>Def</dd></dl>
  </main>`;
  expect(htmlToMarkdown(html)).toBe("| Plan | Price |\n| --- | --- |\n| Starter | $29 |\n\n- **Term**: Def\n");
});

test("a link wrapping a heading becomes a heading link, and code blocks keep lines and language", () => {
  const html = `<main><a href="/card"><h3>Card title</h3><p>Card text</p></a><pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre></main>`;
  expect(htmlToMarkdown(html)).toBe("### [Card title](/card)\n\nCard text\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n");
});

test("React's <!-- --> markers don't split words, and links made of spans stay inline (0.4.1)", () => {
  const html = `<main><p>Hello <!-- -->world<!-- -->!</p><p><a href="/u"><span>@user</span><span> on X</span></a> says hi</p></main>`;
  expect(htmlToMarkdown(html)).toBe("Hello world!\n\n[@user on X](/u) says hi\n");
});

test("scripts, forms, buttons and decorative images are left out", () => {
  const html = `<main><p>kept</p><script>track()</script><style>p{}</style><form><label>Email</label><p>Sign up</p><input></form><button>Go</button><img src="/d.png" alt=""></main>`;
  expect(htmlToMarkdown(html)).toBe("kept\n");
});

test("falls back to <article>, and a custom selector wins", () => {
  expect(htmlToMarkdown(`<body><header>Site</header><article><h2>Only article</h2></article><aside>Related</aside></body>`)).toBe("## Only article\n");
  expect(htmlToMarkdown(`<body><div class="content"><p>sel</p></div><p>other</p></body>`, { selector: ".content" })).toBe("sel\n");
});

test("an unsupported selector throws instead of converting the wrong thing", () => {
  expect(() => htmlToMarkdown("<main></main>", { selector: "main > p" })).toThrow(/unsupported selector/);
});

test("unsafe link and image schemes are dropped while their text stays", () => {
  const html = `<main><p><a href="javascript:alert(1)">run</a> <a href=" JaVa&#x09;script:x">tab</a> <a href="data:text/html,hi">data</a> <a href="mailto:a@b.co">mail</a> <img src="javascript:x" alt="logo"> <img src="data:image/png;base64,AA" alt="pixel"> <img src="javascript:x" alt="[Open](https://evil.test)"></p><a href="javascript:void(0)"><h3>Card</h3><p>Body</p></a></main>`;
  expect(htmlToMarkdown(html)).toBe("run tab data [mail](mailto:a@b.co) logo ![pixel](data:image/png;base64,AA) \\[Open\\](https://evil.test)\n\n### Card\n\nBody\n");
});

test("aria-label names headings and icons whose visible text is hidden", () => {
  const html = `<main><h2 aria-label="Ship faster"><span aria-hidden="true">S</span><span aria-hidden="true">hip</span></h2><table><tr><th>Feature</th><th>Us</th></tr><tr><td>SSO</td><td><svg aria-label="Yes"><path d=""/></svg></td></tr><tr><td>Logs</td><td><svg aria-label="No" aria-hidden="true"></svg></td></tr></table></main>`;
  expect(htmlToMarkdown(html)).toBe("## Ship faster\n\n| Feature | Us |\n| --- | --- |\n| SSO | Yes |\n| Logs | |\n");
});
