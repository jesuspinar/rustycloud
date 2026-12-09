import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/auth/AuthContext";
import { UsageMeter } from "@/components/UsageMeter";
import { parseSize } from "@/lib/format";
import { Settings } from "@/pages/Settings";
import { ME, mockFetch, renderAt } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

function meter(me: object) {
  mockFetch((url) => (url.endsWith("/me") ? { status: 200, body: { ...ME, ...me } } : undefined));
  render(
    <AuthProvider>
      <UsageMeter />
    </AuthProvider>,
  );
}

describe("Usage meter", () => {
  it("shows usage against the limit", async () => {
    meter({ used_bytes: 42_000_000, quota_bytes: 100_000_000 });
    expect(await screen.findByText("42 MB of 100 MB used")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
  });

  it("shows usage alone when there is no limit", async () => {
    meter({ used_bytes: 2_500_000_000, quota_bytes: null });
    expect(await screen.findByText("2.5 GB used")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("warns when the limit is nearly reached", async () => {
    meter({ used_bytes: 96_000_000, quota_bytes: 100_000_000 });
    expect(await screen.findByText(/almost full/i)).toBeInTheDocument();
  });
});

describe("parseSize", () => {
  it.each([
    ["", null],
    ["500 MB", 500_000_000],
    ["10gb", 10_000_000_000],
    ["1.5 TB", 1_500_000_000_000],
    ["2", 2_000_000_000],
    ["1,5 GB", 1_500_000_000],
    ["100 B", 100],
  ])("reads %j", (text, bytes) => expect(parseSize(text)).toBe(bytes));

  it.each(["lots", "0", "0 MB", "-5 GB", "5 PB", "1e3"])("refuses %j", (text) => expect(parseSize(text)).toBeUndefined());
});

describe("Change password", () => {
  function server(reply: { status: number; body?: unknown } = { status: 204 }) {
    return mockFetch((url, init) => {
      if (url.endsWith("/me")) return { status: 200, body: ME };
      if (url.endsWith("/me/app-passwords")) return { status: 200, body: [] };
      if (url.endsWith("/me/password") && init.method === "PUT") return reply;
    });
  }

  async function fill(current: string, next: string, confirm: string) {
    const user = userEvent.setup();
    const section = await screen.findByRole("region", { name: "Password" });
    await user.type(within(section).getByLabelText("Current password"), current);
    await user.type(within(section).getByLabelText("New password"), next);
    await user.type(within(section).getByLabelText("Repeat new password"), confirm);
    await user.click(within(section).getByRole("button", { name: "Change password" }));
    return section;
  }

  const puts = (fetch: ReturnType<typeof mockFetch>) =>
    fetch.mock.calls.filter(([u, i]) => String(u).endsWith("/me/password") && i?.method === "PUT").map(([, i]) => JSON.parse(String(i?.body)));

  it("changes the password and says other sessions were signed out", async () => {
    const fetch = server();
    renderAt("/settings", "/settings", <Settings />);
    const section = await fill("old-password-1", "new-password-22", "new-password-22");
    expect(await within(section).findByRole("status")).toHaveTextContent(/other.*signed out/i);
    expect(puts(fetch)).toEqual([{ current_password: "old-password-1", new_password: "new-password-22" }]);
    await waitFor(() => expect(within(section).getByLabelText("Current password")).toHaveValue(""));
    expect(within(section).getByLabelText("New password")).toHaveValue("");
  });

  it("checks the repeated password and the length before sending", async () => {
    const fetch = server();
    renderAt("/settings", "/settings", <Settings />);
    const section = await fill("old-password-1", "new-password-22", "new-password-23");
    expect(await within(section).findByRole("alert")).toHaveTextContent(/do not match/i);
    const user = userEvent.setup();
    for (const label of ["New password", "Repeat new password"]) {
      await user.clear(within(section).getByLabelText(label));
      await user.type(within(section).getByLabelText(label), "short");
    }
    await user.click(within(section).getByRole("button", { name: "Change password" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(/at least 10 characters/i);
    expect(puts(fetch)).toEqual([]);
  });

  it("shows the server's refusal of a wrong current password", async () => {
    server({ status: 403, body: { code: "invalid_credentials", message: "Your current password is not correct." } });
    renderAt("/settings", "/settings", <Settings />);
    const section = await fill("wrong-password", "new-password-22", "new-password-22");
    expect(await within(section).findByRole("alert")).toHaveTextContent("Your current password is not correct.");
  });
});
