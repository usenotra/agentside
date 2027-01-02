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

test("attributes match in any case, and the first of a repeated attribute wins", () => {
  const html = '<main><p HIDDEN>no</p><p Aria-Hidden=TRUE ARIA-HIDDEN="false">yes</p><a HREF="/a" href="/b" target=_blank>link</a><img SRC="/x.png" ALT="A &amp; B" height=1></main>';
  expect(htmlToMarkdown(html, { title: false })).toBe("yes\n\n[link](/a)![A & B](/x.png)\n");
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

test("scripts, form controls, action buttons and decorative images are left out", () => {
  const html = `<main><p>kept</p><script>track()</script><style>p{}</style><form><label>Email</label><p>Sign up</p><input value="x"><select><option>One</option></select><button>Send now</button></form><button>Go</button><img src="/d.png" alt=""></main>`;
  expect(htmlToMarkdown(html)).toBe("kept\n\nEmail\n\nSign up\n");
});

test("buttons that carry content are kept", () => {
  expect(htmlToMarkdown(`<h3><button>Why?</button></h3><p>Because.</p>`)).toBe("### Why?\n\nBecause.\n");
  expect(htmlToMarkdown(`<h3><span><button>Why?</button></span></h3><p>Because.</p>`)).toBe("### Why?\n\nBecause.\n");
  expect(htmlToMarkdown(`<button aria-expanded="false">Refunds</button><p>30 days.</p>`)).toBe("Refunds\n\n30 days.\n");
  expect(htmlToMarkdown(`<button><span>npx skills add notra/seo</span></button>`)).toBe("npx skills add notra/seo\n");
  expect(htmlToMarkdown(`<p>x</p><button aria-expanded="false" aria-haspopup="menu">More</button>`)).toBe("x\n");
});

test("words that only CSS keeps apart do not run together", () => {
  expect(htmlToMarkdown(`<p><span class="block">Silvia Valencia</span><span>VP Marketing</span></p>`)).toBe("Silvia Valencia VP Marketing\n");
  expect(htmlToMarkdown(`<h3 class="flex"><span>1</span><span>Check your profile</span></h3>`)).toBe("### 1 Check your profile\n");
  expect(htmlToMarkdown(`<p class="flex gap-2">Growth<span>$100</span></p>`)).toBe("Growth $100\n");
  expect(htmlToMarkdown(`<table><tr><th>Plan</th></tr><tr><td><span class="mr-2">Pro</span><span>Custom</span></td></tr></table>`)).toBe("| Plan |\n| --- |\n| Pro Custom |\n");
  expect(htmlToMarkdown(`<p><a href="/a">Docs</a><a href="/b">Blog</a></p>`)).toBe("[Docs](/a) [Blog](/b)\n");
  expect(htmlToMarkdown(`<main>Account<form><label>Email</label><input type="email"></form>Required</main>`)).toBe("Account\n\nEmail\n\nRequired\n");
  expect(htmlToMarkdown(`<p><span>Zero</span><span aria-hidden="true">•</span><span>Berlin</span></p>`)).toBe("Zero Berlin\n");
  expect(htmlToMarkdown(`<div><span>bun test</span><span aria-hidden="true"><i style="width:8%"></i></span><span>0.08s</span></div>`)).toBe("bun test 0.08s\n");
  expect(htmlToMarkdown(`<div><span>905 files</span><span><span aria-hidden="true"><i></i></span><span>0.86s</span></span></div>`)).toBe("905 files 0.86s\n");
  expect(htmlToMarkdown(`<p><span class="max-md:hidden">Warm cache</span><span class="md:hidden">Warm</span></p>`)).toBe("Warm cache Warm\n");
  expect(htmlToMarkdown(`<p><span>Replaces</span><span style="--n:0">node</span><span style="--n:1">tsx</span></p>`)).toBe("Replaces node tsx\n");
  expect(htmlToMarkdown(`<div><span class="card__name">Ada Gold</span><span class="card__title">Director</span></div>`)).toBe("Ada Gold Director\n");
  expect(htmlToMarkdown(`<p>Pricing<span class="sr-only">opens in a new tab</span></p>`)).toBe("Pricing opens in a new tab\n");
});

test("one word split across elements stays one word", () => {
  expect(htmlToMarkdown(`<p>un<b>believ</b>able H<sub>2</sub>O <i>foo</i><b>bar</b></p>`)).toBe("un**believ**able H2O _foo_**bar**\n");
  expect(htmlToMarkdown(`<p><span>N</span><span>o</span><span>t</span><span>r</span><span>a</span></p>`)).toBe("Notra\n");
  expect(htmlToMarkdown(`<p>Use <span>Java</span><span>Script</span>.</p>`)).toBe("Use JavaScript.\n");
  expect(htmlToMarkdown(`<p><span style="--i:0">N</span><span style="--i:1">o</span><span>tra</span></p>`)).toBe("Notra\n");
  expect(htmlToMarkdown(`<p class="flex"><a href="/a">Docs</a><span>, then</span></p>`)).toBe("[Docs](/a), then\n");
  expect(htmlToMarkdown(`<pre><code><span>const</span><span>x</span></code></pre>`)).toBe("```\nconstx\n```\n");
});

test("CSS module line classes split code into lines", () => {
  for (const name of ["vln0wW_line", "code-block-module__vln0wW__line", "code-block_line__x1Y2z"]) {
    const html = `<pre class="vln0wW_code"><code><span class="${name}"><span>const</span><span> </span><span>a = 1;</span></span><span class="${name}">\u200b</span><span class="${name}">run(a);</span></code></pre>`;
    expect(htmlToMarkdown(html)).toBe("```\nconst a = 1;\n\nrun(a);\n```\n");
  }
});

test("line classes in one row of code don't match parts of a line", () => {
  expect(htmlToMarkdown(`<pre><code><span class="line__number">1</span><span class="line__text">run()</span></code></pre>`)).toBe("```\n1run()\n```\n");
});

test("headings don't link to themselves", () => {
  expect(htmlToMarkdown(`<h2 id="setup"><a href="#setup">Set <code>up</code></a></h2>`)).toBe("## Set `up`\n");
  expect(htmlToMarkdown(`<h2 id="setup">Setup<a href="#setup">#</a></h2>`)).toBe("## Setup\n");
  expect(htmlToMarkdown(`<h2 id="setup">Setup<a href="#setup" aria-label="Direct link to Setup">\u200b</a></h2>`)).toBe("## Setup\n");
  expect(htmlToMarkdown(`<h2 id="größe"><a href="#gr%C3%B6%C3%9Fe">Größe</a></h2>`)).toBe("## Größe\n");
  expect(htmlToMarkdown(`<h2><a id="setup" href="#setup">Setup</a></h2>`)).toBe("## Setup\n");
});

test("headings keep links to other places", () => {
  expect(htmlToMarkdown(`<h2 id="setup"><a href="#other">Setup</a></h2>`)).toBe("## [Setup](#other)\n");
  expect(htmlToMarkdown(`<h2 id="setup"><a href="/setup#setup">Setup</a></h2>`)).toBe("## [Setup](/setup#setup)\n");
  expect(htmlToMarkdown(`<h2><a href="#setup">Setup</a></h2>`)).toBe("## [Setup](#setup)\n");
});

test("prefixed line classes split code into lines", () => {
  expect(htmlToMarkdown(`<pre><span class="tl-line">bun a</span><span class="tl-line">bun b</span></pre>`)).toBe("```\nbun a\nbun b\n```\n");
});

test("attributes follow the HTML spec for quotes and slashes", () => {
  expect(htmlToMarkdown(`<p title=it's>one <a href=/x/>two</a></p><SCRIPT>no</Script ><p>three</p>`)).toBe("one [two](/x/)\n\nthree\n");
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

test("an icon's label is dropped when it repeats the text next to it, and kept when it is the only label", () => {
  const icon = `<svg role="img" aria-label="Live Demo"></svg>`;
  for (const link of [`${icon}Live Demo`, `<span>${icon}</span><span>Live demo</span>`, `Live Demo ${icon}`]) {
    expect(htmlToMarkdown(`<main><p><a href="/d">${link}</a></p></main>`)).toMatch(/^\[Live [Dd]emo\]\(\/d\)\n$/);
  }
  for (const link of [icon, `${icon}<span hidden>Live Demo</span>`]) {
    expect(htmlToMarkdown(`<main><p><a href="/d">${link}</a> Live Demo</p></main>`)).toBe("[Live Demo](/d) Live Demo\n");
  }
  expect(htmlToMarkdown(`<main><p>${icon} of the editor, Foo<svg aria-label="Foo"></svg>Bar</p></main>`)).toBe("Live Demo of the editor, Foo Foo Bar\n");
  expect(htmlToMarkdown(`<main><p><b>Foo</b><svg aria-label="Foo"></svg>Bar</p></main>`)).toBe("**Foo** Bar\n");
});
