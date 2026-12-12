import { htmlToMarkdown } from "./html.js";
import type { HtmlSource } from "./types.js";

export function fromHtml(options: Omit<HtmlSource, "_tag" | "convert"> = {}): HtmlSource {
  return { ...options, _tag: "html", convert: htmlToMarkdown };
}
