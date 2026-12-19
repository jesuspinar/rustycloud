import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { ShareDialog } from "@/components/shares/ShareDialog";
import { createFakeServer, type FakeShareInit } from "./fake-server";

// Spec 008 contract §8: the share dialog.

const folder = { name: "Holiday 2026", path: "/Holiday 2026", kind: "folder" as const };

function serve(shares: FakeShareInit[] = []) {
  return createFakeServer({ files: { "/Holiday 2026/a.jpg": "a", "/notes.txt": "n" }, shares });
}

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ShareDialog, Story 1", () => {
  it("explains links and creates one", async () => {
    const server = serve();
    const onChanged = vi.fn();
    render(<ShareDialog item={folder} onClose={() => {}} onChanged={onChanged} />);
    const dialog = await screen.findByRole("dialog", { name: "Share “Holiday 2026”" });
    expect(await within(dialog).findByText("Anyone with a link can open this folder without signing in.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Create link" }));
    const field = await within(dialog).findByRole("textbox", { name: "Link address" });
    expect(field).toHaveValue(`${location.origin}/s/${server.shares[0].token}`);
    expect(within(dialog).getByText("Active")).toBeInTheDocument();
    expect(within(dialog).getByText("No expiry")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/s/${server.shares[0].token}`);
    expect(await within(dialog).findByText("Copied")).toBeInTheDocument();
  });

  it("falls back to execCommand when the clipboard API is missing (plain HTTP)", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    serve([{ token: "t".repeat(43), path: "/Holiday 2026" }]);
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(exec).toHaveBeenCalledWith("copy");
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("adds another link, and revokes one after asking", async () => {
    const server = serve([{ token: "t".repeat(43), path: "/Holiday 2026" }, { token: "u".repeat(43), path: "/notes.txt", kind: "file" }]);
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    // Only this item's links.
    expect(await within(dialog).findAllByRole("textbox", { name: "Link address" })).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole("button", { name: "Create another link" }));
    await waitFor(() => expect(within(dialog).getAllByRole("textbox", { name: "Link address" })).toHaveLength(2));

    await userEvent.click(within(dialog).getAllByRole("button", { name: "Revoke" })[0]);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Anyone using it will lose access right away.");
    await userEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(within(dialog).getAllByRole("textbox", { name: "Link address" })).toHaveLength(1));
    expect(server.shares.filter((s) => s.path === "/Holiday 2026")).toHaveLength(1);
  });

  it("shows when each link was created and last opened (Story 2)", async () => {
    serve([
      { token: "t".repeat(43), path: "/Holiday 2026", last_opened_at: "2026-12-20T08:12:00Z" },
      { token: "u".repeat(43), path: "/Holiday 2026", state: "expired" },
    ]);
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    const rows = await within(dialog).findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(/Created .* · Last opened/);
    expect(rows[1]).toHaveTextContent("Never opened");
    expect(rows[1]).toHaveTextContent("Expired");
  });
});

describe("ShareDialog, Story 3: expiry and password", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 19, 10, 0, 0) });
  });
  afterEach(() => vi.useRealTimers());

  async function editFirst() {
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Edit" }));
    return dialog;
  }

  it("sets the expiry to the end of the chosen day, refuses past days, and clears it", async () => {
    const server = serve([{ token: "t".repeat(43), path: "/Holiday 2026" }]);
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await editFirst();
    const date = within(dialog).getByLabelText("Expiry date");

    await userEvent.type(date, "2026-12-18");
    expect(await within(dialog).findByText("Pick today or a later date.")).toBeInTheDocument();
    expect(server.shares[0].expires_at).toBeNull();

    await userEvent.clear(date);
    await userEvent.type(date, "2026-12-31");
    await waitFor(() => expect(server.shares[0].expires_at).toBe(new Date(2026, 11, 31, 23, 59, 59, 999).toISOString()));
    expect(within(dialog).getByText(/^Expires /)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Clear expiry" }));
    await waitFor(() => expect(server.shares[0].expires_at).toBeNull());
    expect(within(dialog).getByText("No expiry")).toBeInTheDocument();
  });

  it("sets, changes and removes the password, never showing it", async () => {
    const server = serve([{ token: "t".repeat(43), path: "/Holiday 2026" }]);
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await editFirst();
    expect(within(dialog).getByText(/^At least 10 characters\./)).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText("New password"), "short");
    await userEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    expect(await within(dialog).findByText("The password must be at least 10 characters long.")).toBeInTheDocument();
    expect(server.shares[0].password).toBeNull();

    await userEvent.clear(within(dialog).getByLabelText("New password"));
    await userEvent.type(within(dialog).getByLabelText("New password"), "correct horse battery");
    await userEvent.click(within(dialog).getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(server.shares[0].password).toBe("correct horse battery"));
    expect(within(dialog).getByText("Password")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("New password")).toHaveValue("");
    expect(within(dialog).getByRole("button", { name: "Change password" })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Remove password" }));
    await waitFor(() => expect(server.shares[0].password).toBeNull());
    expect(within(dialog).queryByText("Password")).not.toBeInTheDocument();
  });
});

describe("ShareDialog, Story 4: allow uploads", () => {
  it("offers uploads for folders only, and warns before turning them on", async () => {
    const server = createFakeServer({
      files: { "/Holiday 2026/a.jpg": "a", "/notes.txt": "n" },
      quotaBytes: 10_000_000_000,
      shares: [{ token: "t".repeat(43), path: "/Holiday 2026" }],
    });
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Edit" }));
    const toggle = within(dialog).getByRole("switch", { name: "Allow uploads" });
    expect(toggle).not.toBeChecked();

    await userEvent.click(toggle);
    let warning = await screen.findByRole("alertdialog");
    expect(warning).toHaveTextContent("Anyone with this link will be able to add files to “Holiday 2026”.");
    expect(warning).toHaveTextContent("count toward your storage limit of 10 GB");
    await userEvent.click(within(warning).getByRole("button", { name: "Cancel" }));
    expect(server.shares[0].allow_upload).toBe(false);

    await userEvent.click(toggle);
    warning = await screen.findByRole("alertdialog");
    await userEvent.click(within(warning).getByRole("button", { name: "Allow uploads" }));
    await waitFor(() => expect(server.shares[0].allow_upload).toBe(true));
    expect(within(dialog).getByText("Uploads allowed")).toBeInTheDocument();

    // Turning it off needs no warning.
    await userEvent.click(within(dialog).getByRole("switch", { name: "Allow uploads" }));
    await waitFor(() => expect(server.shares[0].allow_upload).toBe(false));
  });

  it("says when there is no storage limit", async () => {
    createFakeServer({ files: { "/Holiday 2026/a.jpg": "a" }, shares: [{ token: "t".repeat(43), path: "/Holiday 2026" }] });
    render(
      <AuthProvider>
        <ShareDialog item={folder} onClose={() => {}} />
      </AuthProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Edit" }));
    await userEvent.click(within(dialog).getByRole("switch", { name: "Allow uploads" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Without a limit, they can use up the server's free disk space.");
  });

  it("has no upload switch for a file", async () => {
    createFakeServer({ files: { "/notes.txt": "n" }, shares: [{ token: "u".repeat(43), path: "/notes.txt", kind: "file" }] });
    render(<ShareDialog item={{ name: "notes.txt", path: "/notes.txt", kind: "file" }} onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Edit" }));
    expect(within(dialog).queryByRole("switch", { name: "Allow uploads" })).not.toBeInTheDocument();
  });
});
