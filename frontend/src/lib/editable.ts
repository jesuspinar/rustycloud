import type { Entry } from "@/api/types";
import { extension } from "@/lib/viewable";

/**
 * The largest file the editor opens (spec 006 FR-003, data-model.md "Editable file.size"). In the
 * decimal units the file list shows, so a file listed as "5.0 MB" is at the limit (research R2).
 */
export const MAX_EDITABLE_BYTES = 5_000_000;

/** The only extensions the editor opens (FR-002, data-model.md "Editable file.name"). */
const EDITABLE = new Set(["txt", "md"]);

/** Whether a file with this name is a text or Markdown file, whatever its size. */
export function hasEditableName(name: string): boolean {
  const ext = extension(name);
  return ext !== null && EDITABLE.has(ext);
}

/** Whether Preview is offered (data-model.md "Editable file.markdown"). */
export function isMarkdown(name: string): boolean {
  return extension(name) === "md";
}

/**
 * Whether opening this entry shows the editor: a file with an editable name within the size
 * limit. A size the listing does not know is checked again on the fetched bytes.
 */
export function isEditable(entry: Entry): boolean {
  return entry.kind === "file" && hasEditableName(entry.name) && (entry.size ?? 0) <= MAX_EDITABLE_BYTES;
}

/** The result of checking a name typed for a new text file. */
export type NewNameResult = { ok: true; name: string } | { ok: false; error: string };

/**
 * Checks a name typed for *New text file* before anything is sent (spec 006 FR-018, FR-019,
 * data-model.md "New file name", research R11). A name without an extension gets `.txt`.
 * The server still has the last word: it refuses taken names (409) and invalid ones (400).
 */
export function newTextFileName(input: string, existingNames: readonly string[]): NewNameResult {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false, error: "Enter a name." };
  // A "/" would make the upload create folders (research R11).
  if (trimmed.includes("/")) return { ok: false, error: "Names cannot contain “/”." };
  const name = extension(trimmed) === null ? `${trimmed}.txt` : trimmed;
  if (!hasEditableName(name)) return { ok: false, error: "Text files must end in .txt or .md." };
  if (existingNames.includes(name)) return { ok: false, error: "An item with this name already exists." };
  return { ok: true, name };
}

/** `Untitled.txt`, or the first free `Untitled (n).txt`, matching the server's keep-both names. */
export function defaultNewName(existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  if (!taken.has("Untitled.txt")) return "Untitled.txt";
  for (let n = 1; ; n++) {
    const name = `Untitled (${n}).txt`;
    if (!taken.has(name)) return name;
  }
}
