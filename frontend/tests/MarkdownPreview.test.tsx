import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MarkdownPreview from "@/components/editor/MarkdownPreview";

// Spec 006 Story 4: FR-021, FR-023, FR-025, SC-007; research R9; contract §5.

const FIXTURES = join(__dirname, "fixtures");
const read = (...p: string[]) => readFileSync(join(FIXTURES, ...p), "utf8");

describe("MarkdownPreview formatting (FR-021)", () => {
  it("renders headings, lists, a table, code, strikethrough and task lists", () => {
    const { container } = render(<MarkdownPreview text={read("editor-text", "b-readme.md")} />);
    expect(container.querySelector("h1")).toHaveTextContent("Trip plan");
    expect(container.querySelector("h2")).toHaveTextContent("Days");
    expect(container.querySelector("ul li")).toBeInTheDocument();
    expect(container.querySelector("ol li")).toHaveTextContent("Pack");
    expect(container.querySelector("table th")).toHaveTextContent("Day");
    expect(container.querySelector("pre code")).toHaveTextContent("let x = 1;");
    expect(container.querySelector("del")).toHaveTextContent("old plan");
    expect(container.querySelector("em")).toHaveTextContent("arrive");
    expect(container.querySelector("strong")).toHaveTextContent("museum");
    const boxes = container.querySelectorAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect([...boxes].every((b) => (b as HTMLInputElement).disabled)).toBe(true);
    expect(container.querySelector('a[href="https://example.org/map"]')).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders nothing harmful for an empty text", () => {
    const { container } = render(<MarkdownPreview text="" />);
    expect(container.textContent).toBe("");
  });
});

describe("Malicious Markdown fixtures (SC-007, FR-025)", () => {
  const files = readdirSync(join(FIXTURES, "editor-malicious")).filter((f) => f.endsWith(".md"));

  it("has the full fixture set from contract §5", () => {
    expect(files).toHaveLength(11);
  });

  it.each(files)("%s renders no active content", (file) => {
    const { container } = render(<MarkdownPreview text={read("editor-malicious", file)} />);
    expect(container.querySelectorAll("script, iframe, object, embed, img, style, svg, form, link, meta, base, video, audio")).toHaveLength(0);
    for (const el of container.querySelectorAll("*")) {
      for (const attr of el.attributes) {
        expect(attr.name.startsWith("on"), `${el.tagName} has ${attr.name}`).toBe(false);
        expect(attr.name === "style", `${el.tagName} has a style attribute`).toBe(false);
      }
    }
    for (const a of container.querySelectorAll("a")) expect(a.getAttribute("href")).toMatch(/^(https?:|mailto:)/);
  });

  it("shows raw script tags as visible text instead of running them", () => {
    const { container } = render(<MarkdownPreview text={read("editor-malicious", "script-tag.md")} />);
    expect(container).toHaveTextContent("<script>document.title");
    expect(container).toHaveTextContent("Inline <script>alert(1)</script> too.");
  });

  it("keeps the safe autolinks in the autolink fixture", () => {
    const { container } = render(<MarkdownPreview text={read("editor-malicious", "autolink-js.md")} />);
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://ok.example/", "mailto:a@example.org"]);
  });
});

describe("the editor's source (FR-025)", () => {
  it("never uses dangerouslySetInnerHTML", () => {
    const dir = join(__dirname, "..", "src", "components", "editor");
    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file), "utf8"), file).not.toContain("dangerouslySetInnerHTML");
    }
  });
});
