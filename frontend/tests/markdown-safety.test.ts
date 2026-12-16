import { createElement } from "react";
import { render } from "@testing-library/react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { htmlAsText, markdownOptions, safeUrlTransform } from "@/components/editor/markdown-safety";

// Spec 006 FR-023, FR-025; research R9; contract §5. This pins the exact configuration, so a
// later change cannot loosen the preview's safety unnoticed.

const md = (source: string) => render(createElement(Markdown, markdownOptions, source)).container;

describe("the Markdown preview configuration (contract §5)", () => {
  it("uses GFM and turns raw HTML into text; no rehype plugins (so no rehype-raw)", () => {
    expect(markdownOptions.remarkPlugins).toEqual([remarkGfm, htmlAsText]);
    expect(markdownOptions.rehypePlugins).toEqual([]);
    expect(markdownOptions.skipHtml).toBe(false);
    expect(markdownOptions.urlTransform).toBe(safeUrlTransform);
  });

  it.each(["https://example.org/a?b=c#d", "http://example.org", "mailto:a@example.org"])("keeps %s", (url) => {
    expect(safeUrlTransform(url)).toBe(url);
  });

  it.each([
    "javascript:alert(1)",
    " JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "/files/x",
    "other.md",
    "#heading",
    "//evil.example/x",
    "",
  ])("drops %j", (url) => {
    expect(safeUrlTransform(url)).toBe("");
  });

  it("renders allowed links to open in a new tab with no opener or referrer", () => {
    const a = md("[site](https://example.org)").querySelector("a")!;
    expect(a).toHaveAttribute("href", "https://example.org");
    expect(a).toHaveAttribute("target", "_blank");
    expect(a).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders a dropped link as its plain text", () => {
    const c = md("[click](javascript:alert(1)) and [rel](other.md)");
    expect(c.querySelector("a")).toBeNull();
    expect(c).toHaveTextContent("click and rel");
  });

  it("never renders an <img>: images become their description", () => {
    const c = md("![holiday photo](https://evil.example/p.gif) ![](x.png)");
    expect(c.querySelector("img")).toBeNull();
    expect(c).toHaveTextContent("[image: holiday photo] [image: no description]");
  });

  it("renders task list checkboxes disabled", () => {
    const boxes = md("- [x] done\n- [ ] todo").querySelectorAll("input");
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box).toBeDisabled();
      expect(box).toHaveAttribute("type", "checkbox");
    }
    expect(boxes[0]).toBeChecked();
  });

  it("shows raw HTML as visible text", () => {
    const c = md('Hello <b onclick="x()">bold</b>\n\n<div>block</div>');
    expect(c.querySelector("b")).toBeNull();
    expect(c.querySelector("div div")).toBeNull();
    expect(c).toHaveTextContent('Hello <b onclick="x()">bold</b>');
    expect(c).toHaveTextContent("<div>block</div>");
  });
});
