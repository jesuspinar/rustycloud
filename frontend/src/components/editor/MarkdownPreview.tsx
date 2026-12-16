import Markdown from "react-markdown";
import { markdownOptions } from "./markdown-safety";

/**
 * Markdown formatted for reading (spec 006 Story 4, FR-021), with the fixed safety
 * configuration of `markdown-safety.ts`. Loaded only when the person first chooses Preview, so
 * the Markdown parser stays out of the main download.
 *
 * Typography is plain Tailwind on the wrapper and follows the light and dark appearance through
 * the theme's colors (FR-030).
 */
export default function MarkdownPreview({ text }: { text: string }) {
  return (
    <div
      className={[
        "max-w-3xl text-sm leading-relaxed text-foreground",
        "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1:first-child]:mt-0",
        "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold",
        "[&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold",
        "[&_h4]:mt-4 [&_h4]:mb-1 [&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold",
        "[&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1",
        "[&_li:has(>input)]:list-none [&_li>input]:mr-2 [&_li>input]:align-middle",
        "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
        "[&_blockquote]:my-3 [&_blockquote]:border-l-4 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground",
        "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em]",
        "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_table]:my-3 [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold",
        "[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1",
        "[&_hr]:my-6 [&_hr]:border-border [&_del]:text-muted-foreground",
      ].join(" ")}
    >
      <Markdown {...markdownOptions}>{text}</Markdown>
    </div>
  );
}
