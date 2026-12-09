import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AuthProvider } from "@/auth/AuthContext";
import { Admin } from "@/pages/Admin";
import { ME, mockFetch, renderAt } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

interface Account {
  id: number;
  username: string;
  role: "admin" | "user";
  enabled: boolean;
  quota_bytes: number | null;
  used_bytes: number;
  created_at: string;
}

const ALICE: Account = { ...ME, role: "admin", enabled: true, quota_bytes: null, used_bytes: 2_500_000_000, created_at: "2026-12-01T10:00:00Z" };
const BOB: Account = { id: 2, username: "bob", role: "user", enabled: true, quota_bytes: 100_000_000, used_bytes: 42_000_000, created_at: "2026-12-02T10:00:00Z" };

type Reply = { status: number; body?: unknown };

/** A fake `/admin/users` backend. `override` answers a request first when it returns a reply. */
function server(initial: Account[], override: (url: string, init: RequestInit) => Reply | undefined = () => undefined) {
  let list = initial.map((a) => ({ ...a }));
  const fetch = mockFetch((url, init) => {
    const o = override(url, init);
    if (o) return o;
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/admin/users") && init.method === "GET") return { status: 200, body: list };
    if (url.endsWith("/admin/users") && init.method === "POST") {
      const req = JSON.parse(String(init.body));
      const created: Account = { id: 3, enabled: true, used_bytes: 0, created_at: "2026-12-09T10:00:00Z", role: "user", quota_bytes: null, ...req };
      delete (created as Partial<{ password: string }>).password;
      list = [...list, created];
      return { status: 201, body: created };
    }
    const pw = url.match(/\/admin\/users\/(\d+)\/password$/);
    if (pw && init.method === "POST") return { status: 204 };
    const m = url.match(/\/admin\/users\/(\d+)$/);
    if (m && init.method === "PATCH") {
      const req = JSON.parse(String(init.body));
      list = list.map((a) => (a.id === Number(m[1]) ? { ...a, ...req } : a));
      return { status: 200, body: list.find((a) => a.id === Number(m[1])) };
    }
    if (m && init.method === "DELETE") {
      list = list.filter((a) => a.id !== Number(m[1]));
      return { status: 204 };
    }
  });
  return fetch;
}

function calls(fetch: ReturnType<typeof mockFetch>, method: string, suffix: string) {
  return fetch.mock.calls.filter(([u, i]) => String(u).endsWith(suffix) && i?.method === method).map(([, i]) => JSON.parse(String(i?.body ?? "null")));
}

async function openActions(user: ReturnType<typeof userEvent.setup>, username: string) {
  const row = await screen.findByRole("row", { name: new RegExp(`^${username}`) });
  await user.click(within(row).getByRole("button", { name: `Actions for ${username}` }));
  return screen.findByRole("menu");
}

describe("Admin: users", () => {
  it("lists accounts with role, status and usage against the limit", async () => {
    server([ALICE, { ...BOB, enabled: false }]);
    renderAt("/admin", "/admin", <Admin />);
    const alice = await screen.findByRole("row", { name: /^alice/ });
    expect(alice).toHaveTextContent("you");
    expect(alice).toHaveTextContent("Admin");
    expect(alice).toHaveTextContent("2.5 GB");
    expect(alice).toHaveTextContent("No limit");
    const bob = screen.getByRole("row", { name: /^bob/ });
    expect(bob).toHaveTextContent("User");
    expect(bob).toHaveTextContent("Disabled");
    expect(bob).toHaveTextContent("42 MB of 100 MB");
  });

  it("creates an account with a role and a storage limit", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE]);
    renderAt("/admin", "/admin", <Admin />);
    await user.click(await screen.findByRole("button", { name: "New account" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Username"), "carol");
    await user.type(within(dialog).getByLabelText("Password"), "carol-password-1");
    await user.type(within(dialog).getByLabelText(/Storage limit/), "100 MB");
    await user.click(within(dialog).getByLabelText("Administrator"));
    await user.click(within(dialog).getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls(fetch, "POST", "/admin/users")).toEqual([{ username: "carol", password: "carol-password-1", role: "admin", quota_bytes: 100_000_000 }]);
    expect(await screen.findByRole("row", { name: /^carol/ })).toHaveTextContent("Admin");
  });

  it("refuses a limit it cannot read, and shows the server's validation message", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE], (url, init) =>
      url.endsWith("/admin/users") && init.method === "POST"
        ? { status: 400, body: { code: "invalid_request", message: "username: use 1–32 lowercase letters" } }
        : undefined,
    );
    renderAt("/admin", "/admin", <Admin />);
    await user.click(await screen.findByRole("button", { name: "New account" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Username"), "Carol");
    await user.type(within(dialog).getByLabelText("Password"), "carol-password-1");
    await user.type(within(dialog).getByLabelText(/Storage limit/), "lots");
    await user.click(within(dialog).getByRole("button", { name: "Create account" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/limit/i);
    expect(calls(fetch, "POST", "/admin/users")).toEqual([]);

    await user.clear(within(dialog).getByLabelText(/Storage limit/));
    await user.click(within(dialog).getByRole("button", { name: "Create account" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("username: use 1–32 lowercase letters");
    expect(calls(fetch, "POST", "/admin/users")).toEqual([{ username: "Carol", password: "carol-password-1", role: "user", quota_bytes: null }]);
  });

  it("edits and removes a storage limit", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE, BOB]);
    renderAt("/admin", "/admin", <Admin />);
    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Edit storage limit" }));
    let dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByLabelText(/Storage limit/);
    expect(input).toHaveValue("100 MB");
    await user.clear(input);
    await user.type(input, "2 GB");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("row", { name: /^bob/ })).toHaveTextContent("42 MB of 2 GB");

    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Edit storage limit" }));
    dialog = await screen.findByRole("dialog");
    await user.clear(within(dialog).getByLabelText(/Storage limit/));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("row", { name: /^bob/ })).toHaveTextContent("No limit"));
    expect(calls(fetch, "PATCH", "/admin/users/2")).toEqual([{ quota_bytes: 2_000_000_000 }, { quota_bytes: null }]);
  });

  it("disables and re-enables an account", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE, BOB]);
    renderAt("/admin", "/admin", <Admin />);
    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Disable" }));
    await waitFor(() => expect(screen.getByRole("row", { name: /^bob/ })).toHaveTextContent("Disabled"));
    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Enable" }));
    await waitFor(() => expect(screen.getByRole("row", { name: /^bob/ })).not.toHaveTextContent("Disabled"));
    expect(calls(fetch, "PATCH", "/admin/users/2")).toEqual([{ enabled: false }, { enabled: true }]);
  });

  it("shows a last_admin refusal inline", async () => {
    const user = userEvent.setup();
    server([ALICE, BOB], (url, init) =>
      url.endsWith("/admin/users/1") && init.method === "PATCH"
        ? { status: 409, body: { code: "last_admin", message: "The last enabled administrator cannot be disabled, demoted or deleted." } }
        : undefined,
    );
    renderAt("/admin", "/admin", <Admin />);
    await user.click(within(await openActions(user, "alice")).getByRole("menuitem", { name: "Remove admin role" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The last enabled administrator cannot be disabled, demoted or deleted.");
    expect(screen.getByRole("row", { name: /^alice/ })).toHaveTextContent("Admin");
  });

  it("resets a password", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE, BOB]);
    renderAt("/admin", "/admin", <Admin />);
    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Reset password" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("New password"), "bob-new-password-1");
    await user.click(within(dialog).getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/bob.*signed out/i);
    expect(calls(fetch, "POST", "/admin/users/2/password")).toEqual([{ new_password: "bob-new-password-1" }]);
  });

  it("deletes only after the username is typed", async () => {
    const user = userEvent.setup();
    const fetch = server([ALICE, BOB]);
    renderAt("/admin", "/admin", <Admin />);
    await user.click(within(await openActions(user, "bob")).getByRole("menuitem", { name: "Delete" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent(/files, app passwords and trash/i);
    const button = within(confirm).getByRole("button", { name: "Delete account" });
    expect(button).toBeDisabled();
    await user.type(within(confirm).getByLabelText(/Type bob/), "bo");
    expect(button).toBeDisabled();
    await user.type(within(confirm).getByLabelText(/Type bob/), "b");
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => expect(screen.queryByRole("row", { name: /^bob/ })).not.toBeInTheDocument());
    expect(calls(fetch, "DELETE", "/admin/users/2")).toEqual([{ confirm_username: "bob" }]);
  });

  it("is reachable only by admins", async () => {
    mockFetch((url) => (url.endsWith("/me") ? { status: 200, body: { ...ME, role: "user" } } : undefined));
    // The sidebar asks whether the screen is narrow.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New account" })).not.toBeInTheDocument();
  });
});
