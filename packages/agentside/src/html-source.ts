import { htmlToMarkdown } from "./html.js";
import type { HtmlSource } from "./types.js";

/** A source that converts a page's HTML to its twin. See `HtmlSource` for the options. */
export function fromHtml(options: Omit<HtmlSource, "_tag" | "convert"> = {}): HtmlSource {
  return { ...options, _tag: "html", convert: htmlToMarkdown };
}
