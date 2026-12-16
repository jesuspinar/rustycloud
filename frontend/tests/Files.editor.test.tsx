import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { AuthProvider } from "@/auth/AuthContext";
import { Files } from "@/pages/Files";
import { fireViewportChange, listing, ME, mockFetch, setViewport } from "./helpers";

// Spec 006 through the Files page: Story 1 (open and edit), contract §2–§4, research R7,
// data-model.md "Editor route.edit", ".editorFromList", ".rcOverlay", "Editor state".

const FIXTURES = join(__dirname, "fixtures", "editor-text");
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

const sizes = Object.fromEntries(
  ["clientWidth", "clientHeight", "offsetHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]),
);
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 40 });
});
afterAll(() => {
  for (const [k, d] of Object.entries(sizes)) if (d) Object.defineProperty(HTMLElement.prototype, k, d);
});

const downloads: string[] = [];
beforeEach(() => {
  window.history.replaceState(null, "", "/");
  setViewport("wide");
  downloads.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.getAttribute("href") ?? "");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Item = { name: string; kind?: "file" | "folder"; size?: number };

const ITEMS: Item[] = [
  { name: "a-notes.txt", size: 16 },
  { name: "b-readme.md", size: 238 },
  { name: "big.txt", size: 5_100_000 },
  { name: "latin.txt", size: 11 },
  { name: "photo.jpg" },
  { name: "z.zip" },
  { name: "Sub", kind: "folder" },
];

const CONTENT: Record<string, Uint8Array> = {
  "a-notes.txt": fixture("a-notes.txt"),
  "b-readme.md": fixture("b-readme.md"),
  "latin.txt": fixture("h-latin1.txt"),
};

interface ServerOptions {
  items?: Item[];
  /** Holds `GET /content` until resolved, to observe the loading state. */
  holdContent?: Promise<void>;
}

function server({ items = ITEMS, holdContent }: ServerOptions = {}) {
  return mockFetch(async (url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/tree/Notes")) return { status: 200, body: listing("/Notes", items) };
    const m = url.match(/\/content\/Notes\/([^?]+)/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (init.method === "PUT") return { status: 200, body: { ...listing("/Notes", [{ name }]).entries[0], etag: "e-saved" } };
      if (holdContent) await holdContent;
      const bytes = CONTENT[name] ?? new Uint8Array(0);
      return { status: 200, bytes, headers: { ETag: `"e-${name}"` } };
    }
  });
}

/** Shows where the router is and how it got there. */
function Where() {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <p data-testid="where">{location.pathname + location.search}</p>
      <p data-testid="how">{type}</p>
      <p data-testid="state">{JSON.stringify(location.state)}</p>
    </>
  );
}

function renderFiles(entries: string[] = ["/files/Notes"]) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <AuthProvider>
        <Routes>
          <Route
            path="/files/*"
            element={
              <>
                <Files />
                <Where />
              </>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId("where").textContent;
const how = () => screen.getByTestId("how").textContent;
const row = (name: string) => screen.getAllByRole("row").find((r) => r.querySelector(`[title="${name}"]`))!;
const textarea = () => screen.getByRole("textbox", { name: /./ }) as HTMLTextAreaElement;

/** Waits for jsdom's asynchronous history traversal (`history.back()` → `popstate`). */
async function settle() {
  await act(() => new Promise((r) => setTimeout(r, 30)));
}

/** The browser's Back button: pops the top window history entry (the editor's overlay). */
async function browserBack() {
  act(() => window.history.back());
  await settle();
}

async function openByDoubleClick(name: string) {
  await screen.findByTitle(name);
  await userEvent.dblClick(row(name));
  const dialog = await screen.findByRole("dialog", { name });
  await waitFor(() => expect(within(dialog).getByRole("textbox")).toBeInTheDocument());
  return dialog;
}

async function closeEditor() {
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close editor" }));
}

describe("Opening text files in the editor (Story 1)", () => {
  it("double-click on a .txt file opens the editor with its text, instead of downloading (FR-001)", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("a-notes.txt");
    expect(where()).toBe("/files/Notes?edit=a-notes.txt");
    expect(how()).toBe("PUSH");
    expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ editorFromList: true });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const field = within(dialog).getByRole("textbox", { name: "a-notes.txt" }) as HTMLTextAreaElement;
    expect(field.value).toBe("Milk\nEggs\nBread\n");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field.selectionStart).toBe(0);
    expect(downloads).toEqual([]);
  });

  it("Enter on the active row opens a .md file in the editor too", async () => {
    server();
    renderFiles();
    await screen.findByTitle("b-readme.md");
    screen.getByRole("grid").focus();
    // Folders sort first: Sub, a-notes.txt, b-readme.md.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "b-readme.md" });
    await waitFor(() => expect((within(dialog).getByRole("textbox") as HTMLTextAreaElement).value).toContain("# Trip plan"));
  });

  it("files that are too large or not text-or-Markdown still download; images still open the viewer (FR-001, FR-003)", async () => {
    server();
    renderFiles();
    await screen.findByTitle("big.txt");
    await userEvent.dblClick(row("big.txt"));
    await userEvent.dblClick(row("z.zip"));
    expect(downloads).toEqual(["/api/v1/content/Notes/big.txt", "/api/v1/content/Notes/z.zip"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.dblClick(row("photo.jpg"));
    await waitFor(() => expect(where()).toBe("/files/Notes?view=photo.jpg"));
  });

  it("the context menu offers Open and Download for editable files, Download only for large ones (FR-004, contract §3)", async () => {
    server();
    renderFiles();
    await screen.findByTitle("a-notes.txt");
    fireEvent.contextMenu(row("a-notes.txt"));
    let menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Notes/a-notes.txt"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.contextMenu(row("big.txt"));
    menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Open" })).not.toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(row("a-notes.txt"));
    await userEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Open" }));
    expect(await screen.findByRole("dialog", { name: "a-notes.txt" })).toBeInTheDocument();
  });

  it("on a phone, the item menu offers Open and Download for editable files", async () => {
    setViewport("narrow");
    server();
    renderFiles();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for a-notes.txt" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
    expect(await screen.findByRole("dialog", { name: "a-notes.txt" })).toBeInTheDocument();
  });

  it("a file that is not UTF-8 text says it cannot be edited, offering Download and Close (FR-003)", async () => {
    server();
    renderFiles();
    await screen.findByTitle("latin.txt");
    await userEvent.dblClick(row("latin.txt"));
    const dialog = await screen.findByRole("dialog", { name: "latin.txt" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("This file can't be edited here. It isn't plain UTF-8 text.");
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(within(alert).getByRole("button", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Notes/latin.txt"]);
  });

  it("shows a loading indicator while the file is being fetched", async () => {
    let release!: () => void;
    server({ holdContent: new Promise<void>((r) => (release = r)) });
    renderFiles();
    await screen.findByTitle("a-notes.txt");
    await userEvent.dblClick(row("a-notes.txt"));
    const dialog = await screen.findByRole("dialog", { name: "a-notes.txt" });
    expect(within(dialog).getByText("Loading…")).toBeInTheDocument();
    release();
    await waitFor(() => expect(within(dialog).getByRole("textbox")).toBeInTheDocument());
  });

  it("Download in the editor saves the stored file like the list does", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("a-notes.txt");
    await userEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(downloads).toEqual(["/api/v1/content/Notes/a-notes.txt"]);
  });

  it.each([
    ["the Close button", closeEditor],
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["the browser's Back button", browserBack],
  ])("closing an unchanged file with %s returns to the folder with focus on its row, without asking (FR-006)", async (_, close) => {
    const fetch = server();
    renderFiles();
    await screen.findByTitle("a-notes.txt");
    await userEvent.click(row("a-notes.txt"));
    await openByDoubleClick("a-notes.txt");
    await close();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Notes");
    expect(how()).toBe("POP");
    expect(row("a-notes.txt")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByRole("grid")).toHaveFocus());
    expect(row("a-notes.txt")).toHaveAttribute("data-active", "true");
    // Nothing was written (spec Story 1 scenario 5).
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it.each([
    ["the Close button", closeEditor],
    ["Escape", () => userEvent.keyboard("{Escape}")],
  ])("closing with unsaved changes by %s asks first; Keep editing keeps the text (FR-013)", async (_, close) => {
    server();
    renderFiles();
    await openByDoubleClick("a-notes.txt");
    await userEvent.type(textarea(), "Tea ");
    await close();
    const confirm = await screen.findByRole("alertdialog", { name: "Discard unsaved changes to a-notes.txt?" });
    expect(within(confirm).getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await userEvent.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(textarea().value).toBe("Milk\nEggs\nBread\nTea ");
    expect(where()).toBe("/files/Notes?edit=a-notes.txt");

    await close();
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Notes");
  });

  it("Back with unsaved changes asks too, and asks again after Keep editing (FR-013, research R7)", async () => {
    server();
    renderFiles();
    await openByDoubleClick("a-notes.txt");
    await userEvent.type(textarea(), "Tea ");
    await browserBack();
    let confirm = await screen.findByRole("alertdialog", { name: "Discard unsaved changes to a-notes.txt?" });
    expect(where()).toBe("/files/Notes?edit=a-notes.txt");
    await userEvent.click(within(confirm).getByRole("button", { name: "Keep editing" }));
    expect(textarea().value).toBe("Milk\nEggs\nBread\nTea ");

    // The guard is armed again (data-model.md "Editor route.rcOverlay").
    await waitFor(() => expect(window.history.state?.rcOverlay).toBeDefined());
    await browserBack();
    confirm = await screen.findByRole("alertdialog");
    expect(screen.getByRole("dialog", { name: "a-notes.txt" })).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Notes");
  });

  it("asks the browser to confirm leaving the page only while there are unsaved changes (FR-013)", async () => {
    server();
    renderFiles();
    await openByDoubleClick("a-notes.txt");
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await userEvent.type(textarea(), "x");
    expect(leave()).toBe(true);
  });

  it("saving reloads the folder listing so size and date update (FR-010)", async () => {
    const fetch = server();
    renderFiles();
    await openByDoubleClick("a-notes.txt");
    const listings = () => fetch.mock.calls.filter(([u]) => String(u).endsWith("/tree/Notes")).length;
    const before = listings();
    await userEvent.type(textarea(), "x");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(listings()).toBe(before + 1));
  });

  it("a reloaded or pasted editor address opens the file; Close then replaces it with the folder (FR-007)", async () => {
    server();
    renderFiles(["/files/Notes?edit=a-notes.txt"]);
    const dialog = await screen.findByRole("dialog", { name: "a-notes.txt" });
    await waitFor(() => expect(within(dialog).getByRole("textbox")).toBeInTheDocument());
    await closeEditor();
    await waitFor(() => expect(where()).toBe("/files/Notes"));
    expect(how()).toBe("REPLACE");
  });

  it("prefers ?edit= when the address also has ?view=", async () => {
    server();
    renderFiles(["/files/Notes?view=photo.jpg&edit=a-notes.txt"]);
    expect(await screen.findByRole("dialog", { name: "a-notes.txt" })).toBeInTheDocument();
  });

  it.each(["missing.txt", "../a-notes.txt", "Sub", "photo.jpg", "z.zip"])(
    "?edit=%s shows that the file is not available and loads nothing (data-model.md Editor route.edit)",
    async (name) => {
      const fetch = server();
      renderFiles([`/files/Notes?edit=${encodeURIComponent(name)}`]);
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("alert")).toHaveTextContent("This file is no longer available.");
      expect(fetch.mock.calls.some(([u]) => String(u).includes("/content/"))).toBe(false);
    },
  );

  it("?edit= for a file over the limit says it is too large and offers Download", async () => {
    const fetch = server();
    renderFiles(["/files/Notes?edit=big.txt"]);
    const dialog = await screen.findByRole("dialog", { name: "big.txt" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This file is too large to edit here");
    expect(fetch.mock.calls.some(([u]) => String(u).includes("/content/"))).toBe(false);
  });
});

describe("Save as copy through the Files page (Story 2)", () => {
  it("switches the address to the copy in the same history entry, and Close focuses the copy's row", async () => {
    const items: Item[] = [{ name: "a-notes.txt", size: 16 }];
    mockFetch((url, init) => {
      if (url.endsWith("/me")) return { status: 200, body: ME };
      if (url.endsWith("/tree/Notes")) return { status: 200, body: listing("/Notes", items) };
      if (url.includes("?conflict=keep_both")) {
        items.push({ name: "a-notes (1).txt", size: 20 });
        const created = listing("/Notes", [{ name: "a-notes (1).txt" }]).entries[0];
        return { status: 201, bytes: new TextEncoder().encode(JSON.stringify(created)), headers: { "Content-Type": "application/json", ETag: '"e-copy"' } };
      }
      if (url.includes("/content/Notes/a-notes.txt")) {
        if (init.method === "PUT") return { status: 412, body: { code: "precondition_failed", message: "Changed." } };
        return { status: 200, bytes: CONTENT["a-notes.txt"], headers: { ETag: '"e-old"' } };
      }
    });
    renderFiles();
    await openByDoubleClick("a-notes.txt");
    await userEvent.type(textarea(), "mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await userEvent.click(await screen.findByRole("button", { name: "Save as copy" }));
    await waitFor(() => expect(where()).toBe("/files/Notes?edit=a-notes%20(1).txt"));
    expect(how()).toBe("REPLACE");
    expect(await screen.findByRole("dialog", { name: "a-notes (1).txt" })).toBeInTheDocument();
    // The guard is armed again on top of the replaced entry.
    await waitFor(() => expect(window.history.state?.rcOverlay).toBeDefined());

    await closeEditor();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(where()).toBe("/files/Notes");
    await waitFor(() => expect(row("a-notes (1).txt")).toHaveAttribute("data-active", "true"));
  });
});

describe("Creating a text file (Story 3)", () => {
  /** A folder that gains files when they are created with PUT ?conflict=fail. */
  function creatingServer(initial: Item[] = [{ name: "Untitled.txt", size: 0 }], refuse?: { status: number; body: unknown }) {
    const items = [...initial];
    const fetch = mockFetch((url, init) => {
      if (url.endsWith("/me")) return { status: 200, body: ME };
      if (url.endsWith("/tree/Notes")) return { status: 200, body: listing("/Notes", items) };
      const m = url.match(/\/content\/Notes\/([^?]+)/);
      if (!m) return undefined;
      const name = decodeURIComponent(m[1]);
      if (init.method === "PUT") {
        if (refuse) return refuse;
        items.push({ name, size: 0 });
        const created = listing("/Notes", [{ name, size: 0 }]).entries[0];
        return { status: 201, bytes: new TextEncoder().encode(JSON.stringify(created)), headers: { "Content-Type": "application/json", ETag: `"e-${name}"` } };
      }
      return { status: 200, bytes: new Uint8Array(0), headers: { ETag: `"e-${name}"` } };
    });
    return fetch;
  }

  async function openPrompt() {
    await screen.findByTitle("Untitled.txt");
    await userEvent.click(screen.getByRole("button", { name: "New text file" }));
    return screen.findByRole("dialog", { name: "New text file" });
  }

  it("asks for a name, pre-filled with a free default whose name part is selected (FR-018)", async () => {
    creatingServer();
    renderFiles();
    const dialog = await openPrompt();
    const field = within(dialog).getByLabelText("File name") as HTMLInputElement;
    expect(field.value).toBe("Untitled (1).txt");
    await waitFor(() => expect([field.selectionStart, field.selectionEnd]).toEqual([0, "Untitled (1)".length]));
  });

  it("creates an empty file with conflict=fail and opens it in the editor (FR-019, FR-020)", async () => {
    const fetch = creatingServer();
    renderFiles();
    const dialog = await openPrompt();
    const field = within(dialog).getByLabelText("File name");
    await userEvent.clear(field);
    await userEvent.type(field, "ideas.md{Enter}");
    const editor = await screen.findByRole("dialog", { name: "ideas.md" });
    await waitFor(() => expect(within(editor).getByRole("textbox")).toHaveValue(""));
    expect(where()).toBe("/files/Notes?edit=ideas.md");
    expect(JSON.parse(screen.getByTestId("state").textContent!)).toEqual({ editorFromList: true });
    const put = fetch.mock.calls.find(([, i]) => i?.method === "PUT")!;
    expect(String(put[0])).toBe("/api/v1/content/Notes/ideas.md?conflict=fail");
    expect((put[1]!.body as Uint8Array).length).toBe(0);
    // The new file is in the list behind the editor.
    expect(document.querySelector('[role="grid"] [title="ideas.md"]')).not.toBeNull();
  });

  it("adds .txt to a name without an extension", async () => {
    const fetch = creatingServer();
    renderFiles();
    const field = within(await openPrompt()).getByLabelText("File name");
    await userEvent.clear(field);
    await userEvent.type(field, "ideas{Enter}");
    expect(await screen.findByRole("dialog", { name: "ideas.txt" })).toBeInTheDocument();
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/content/Notes/ideas.txt?conflict=fail"))).toBe(true);
  });

  it.each([
    ["a/b.txt", "Names cannot contain “/”."],
    ["notes.doc", "Text files must end in .txt or .md."],
    ["Untitled.txt", "An item with this name already exists."],
  ])("refuses %j before sending anything: %s", async (input, message) => {
    const fetch = creatingServer();
    renderFiles();
    const dialog = await openPrompt();
    const field = within(dialog).getByLabelText("File name");
    await userEvent.clear(field);
    await userEvent.type(field, `${input}{Enter}`);
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(fetch.mock.calls.some(([, i]) => i?.method === "PUT")).toBe(false);
  });

  it.each([
    [409, { code: "already_exists", message: "Exists." }, "An item with this name already exists."],
    [400, { code: "invalid_name", message: "Names cannot end with a space or a dot." }, "Names cannot end with a space or a dot."],
  ])("shows the server's refusal (%i) and stays in the folder", async (status, body, message) => {
    creatingServer(undefined, { status, body });
    renderFiles();
    const dialog = await openPrompt();
    const field = within(dialog).getByLabelText("File name");
    await userEvent.clear(field);
    await userEvent.type(field, "race.txt{Enter}");
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(where()).toBe("/files/Notes");
  });

  it("on a phone the button is an icon with an accessible name", async () => {
    setViewport("narrow");
    creatingServer();
    renderFiles();
    const button = await screen.findByRole("button", { name: "New text file" });
    expect(button).toHaveClass("size-11");
  });
});

describe("Markdown preview (Story 4)", () => {
  const mode = (name: string) => screen.getByRole("button", { name });

  it("offers Edit, Preview and Side by side for .md files only, starting in Edit (data-model.md Preview mode)", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    expect(mode("Edit")).toHaveAttribute("aria-pressed", "true");
    expect(mode("Preview")).toHaveAttribute("aria-pressed", "false");
    expect(mode("Side by side")).toHaveAttribute("aria-pressed", "false");
    await closeEditor();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await openByDoubleClick("a-notes.txt");
    expect(screen.queryByRole("button", { name: "Preview" })).not.toBeInTheDocument();
  });

  it("previews the unsaved text, and Edit brings back the text with its selection (FR-021, FR-022)", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    const el = textarea();
    await userEvent.type(el, "\n## Added heading\n");
    el.setSelectionRange(2, 6);
    await userEvent.click(mode("Preview"));
    const preview = await screen.findByRole("region", { name: "Preview" });
    // The parser loads lazily and the preview text is deferred: wait for it.
    expect(await within(preview).findByRole("heading", { name: "Added heading" })).toBeInTheDocument();
    expect(within(preview).getByRole("heading", { name: "Trip plan" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    await userEvent.click(mode("Edit"));
    const back = textarea();
    expect(back).toBe(el);
    expect(back.value).toContain("## Added heading");
    expect([back.selectionStart, back.selectionEnd]).toEqual([2, 6]);
    expect(screen.queryByRole("region", { name: "Preview" })).not.toBeInTheDocument();
  });

  it("side by side keeps the text editable and follows typing", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    await userEvent.click(mode("Side by side"));
    const preview = await screen.findByRole("region", { name: "Preview" });
    await userEvent.type(textarea(), "\n# Live");
    await waitFor(() => expect(within(preview).getByRole("heading", { name: "Live" })).toBeInTheDocument());
  });

  it("links in the preview open in a new tab, leaving the editor as it is (FR-023)", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    await userEvent.type(textarea(), "x");
    await userEvent.click(mode("Preview"));
    const link = within(await screen.findByRole("region", { name: "Preview" })).getByRole("link", { name: "map" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(where()).toBe("/files/Notes?edit=b-readme.md");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("on a phone there is no side by side, and a switch to a narrow screen leaves it", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    await userEvent.click(mode("Side by side"));
    act(() => fireViewportChange("narrow"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Side by side" })).not.toBeInTheDocument());
    expect(mode("Edit")).toHaveAttribute("aria-pressed", "true");
    expect(textarea()).toBeInTheDocument();
  });

  it("opens in Edit every time", async () => {
    server();
    renderFiles();
    await openByDoubleClick("b-readme.md");
    await userEvent.click(mode("Preview"));
    await closeEditor();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await openByDoubleClick("b-readme.md");
    expect(mode("Edit")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Assistive technology (FR-028)", () => {
  it("exposes the save state as the editor's description", async () => {
    server();
    renderFiles();
    const dialog = await openByDoubleClick("a-notes.txt");
    expect(dialog).toHaveAccessibleDescription("");
    await userEvent.type(textarea(), "x");
    expect(dialog).toHaveAccessibleDescription("Unsaved changes");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(dialog).toHaveAccessibleDescription("Saved"));
  });
});
