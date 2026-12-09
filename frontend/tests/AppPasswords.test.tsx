import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "@/pages/Settings";
import { ME, mockFetch, renderAt } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const SECRET = "k3j9q-x8m2p-a7c4d-z5w1e-h6t0r-b2n8v";

interface AppPw {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

function server(initial: AppPw[], create: { status: number; body: unknown } = { status: 201, body: undefined }) {
  let list = [...initial];
  return mockFetch((url, init) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/me/app-passwords") && init.method === "GET") return { status: 200, body: list };
    if (url.endsWith("/me/app-passwords") && init.method === "POST") {
      if (create.status !== 201) return create;
      const name = JSON.parse(String(init.body)).name;
      const item = { id: 9, name, created_at: "2026-12-09T10:00:00Z", last_used_at: null };
      list = [...list, item];
      return { status: 201, body: { ...item, secret: SECRET } };
    }
    const m = url.match(/\/me\/app-passwords\/(\d+)$/);
    if (m && init.method === "DELETE") {
      list = list.filter((a) => a.id !== Number(m[1]));
      return { status: 204 };
    }
  });
}

const LAPTOP: AppPw = { id: 1, name: "Laptop", created_at: "2026-12-01T10:00:00Z", last_used_at: "2026-12-08T09:30:00Z" };
const PHONE: AppPw = { id: 2, name: "Phone", created_at: "2026-12-02T10:00:00Z", last_used_at: null };

describe("App passwords", () => {
  it("lists devices with their last use, never their secrets", async () => {
    server([LAPTOP, PHONE]);
    renderAt("/settings", "/settings", <Settings />);
    const phone = await screen.findByRole("row", { name: /Phone/ });
    expect(phone).toHaveTextContent("Never used");
    expect(screen.getByRole("row", { name: /Laptop/ })).not.toHaveTextContent("Never used");
  });

  it("shows a new secret once, with the WebDAV address and username, and can copy it", async () => {
    const user = userEvent.setup();
    const fetch = server([]);
    renderAt("/settings", "/settings", <Settings />);
    await user.click(await screen.findByRole("button", { name: "New app password" }));
    await user.type(screen.getByLabelText("Device name"), "Laptop – Dolphin");
    await user.click(screen.getByRole("button", { name: "Create" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(SECRET)).toBeInTheDocument();
    expect(dialog).toHaveTextContent(`${window.location.origin}/dav/`);
    expect(dialog).toHaveTextContent("alice");
    expect(dialog).toHaveTextContent(/only time/i);
    const post = fetch.mock.calls.find(([u, i]) => String(u).endsWith("/me/app-passwords") && i?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: "Laptop – Dolphin" });

    await user.click(within(dialog).getByRole("button", { name: "Copy password" }));
    expect(await navigator.clipboard.readText()).toBe(SECRET);

    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByText(SECRET)).not.toBeInTheDocument());
    expect(await screen.findByRole("row", { name: /Laptop – Dolphin/ })).toHaveTextContent("Never used");
  });

  it("shows why a name was refused", async () => {
    const user = userEvent.setup();
    server([], { status: 400, body: { code: "invalid_request", message: "name: use 1–64 characters" } });
    renderAt("/settings", "/settings", <Settings />);
    await user.click(await screen.findByRole("button", { name: "New app password" }));
    await user.type(screen.getByLabelText("Device name"), "x");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("name: use 1–64 characters");
  });

  it("revokes after confirmation", async () => {
    const user = userEvent.setup();
    const fetch = server([LAPTOP, PHONE]);
    renderAt("/settings", "/settings", <Settings />);
    const row = await screen.findByRole("row", { name: /Laptop/ });
    await user.click(within(row).getByRole("button", { name: "Revoke Laptop" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent(/Laptop/);
    expect(fetch.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByRole("row", { name: /Laptop/ })).not.toBeInTheDocument());
    expect(fetch.mock.calls.some(([u, i]) => String(u).endsWith("/me/app-passwords/1") && i?.method === "DELETE")).toBe(true);
    expect(screen.getByRole("row", { name: /Phone/ })).toBeInTheDocument();
  });
});
