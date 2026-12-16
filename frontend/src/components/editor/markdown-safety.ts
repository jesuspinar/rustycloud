import { createElement } from "react";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * The Markdown preview's safety configuration (spec 006 FR-023, FR-025, research R9,
 * contract §5). `markdown-safety.test.ts` pins every value here: loosening any of them is a
 * security change.
 *
 * - Output is React elements only; nothing is parsed as HTML or inserted as markup.
 * - Raw HTML in the Markdown is shown as the text it is (`htmlAsText`); there is no
 *   rehype-raw, so no element the file names ever exists in the page.
 * - Only absolute http, https and mailto links are kept; they open in a new tab with no opener
 *   and no referrer. Anything else is shown as plain text.
 * - Images are never loaded: the preview shows their description instead, so viewing a preview
 *   never contacts another site.
 */

/** A Markdown syntax tree node, as much of it as this file needs. */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** A remark plugin: every raw HTML node becomes a text node with the same source. */
export function htmlAsText() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      for (const child of node.children ?? []) {
        if (child.type === "html") child.type = "text";
        else walk(child);
      }
    };
    walk(tree);
  };
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Keeps a URL only if it is absolute with an allowed protocol, judged the way the browser will
 * read it (`URL` trims spaces and drops tabs and newlines). Returns `""` otherwise.
 */
export function safeUrlTransform(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  return SAFE_PROTOCOLS.has(parsed.protocol) ? url : "";
}

const components: Components = {
  a: ({ href, title, children }) =>
    href
      ? createElement("a", { href, title, target: "_blank", rel: "noopener noreferrer" }, children)
      : createElement("span", null, children),
  img: ({ alt }) => createElement("span", { className: "text-muted-foreground" }, `[image: ${alt ? alt : "no description"}]`),
  input: ({ type, checked }) =>
    type === "checkbox" ? createElement("input", { type: "checkbox", checked: Boolean(checked), disabled: true, readOnly: true }) : null,
};

/** Everything passed to `react-markdown`. */
export const markdownOptions = {
  remarkPlugins: [remarkGfm, htmlAsText],
  rehypePlugins: [],
  urlTransform: safeUrlTransform,
  components,
  skipHtml: false,
} satisfies Options;
