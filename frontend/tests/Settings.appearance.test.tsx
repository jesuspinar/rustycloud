import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appearance, STORAGE_KEY } from "@/lib/appearance";
import { Settings } from "@/pages/Settings";
import { ME, mockFetch, renderAt, setDeviceDark } from "./helpers";

function server() {
  return mockFetch((url) => {
    if (url.endsWith("/me")) return { status: 200, body: ME };
    if (url.endsWith("/me/app-passwords")) return { status: 200, body: [] };
  });
}

async function section() {
  renderAt("/settings", "/settings", <Settings />);
  return screen.findByRole("region", { name: "Appearance" });
}

beforeEach(() => {
  server();
  setDeviceDark(false);
});
afterEach(() => {
  appearance.stop();
  vi.unstubAllGlobals();
});

describe("Settings → Appearance (contract C6)", () => {
  it("offers Match device, Light and Dark in that order, as one radio group", async () => {
    const s = await section();
    const group = within(s).getByRole("radiogroup", { name: "Appearance" });
    const names = within(group)
      .getAllByRole("radio")
      .map((r) => r.id)
      .map((id) => s.querySelector(`label[for="${id}"]`)?.textContent?.trim());
    expect(names).toEqual(["Match device", "Light", "Dark"]);
  });

  it("selects Match device when nothing is stored", async () => {
    const s = await section();
    expect(within(s).getByRole("radio", { name: "Match device" })).toBeChecked();
    expect(within(s).getByRole("radio", { name: "Light" })).not.toBeChecked();
    expect(within(s).getByRole("radio", { name: "Dark" })).not.toBeChecked();
  });

  it("selects the stored choice", async () => {
    localStorage.setItem(STORAGE_KEY, "dark");
    const s = await section();
    expect(within(s).getByRole("radio", { name: "Dark" })).toBeChecked();
  });

  it("applies a choice at once, with no save button (FR-006)", async () => {
    setDeviceDark(true);
    appearance.start();
    expect(document.documentElement).toHaveClass("dark");
    const s = await section();

    await userEvent.click(within(s).getByRole("radio", { name: "Light" }));

    expect(document.documentElement).not.toHaveClass("dark");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("light");
    expect(within(s).getByRole("radio", { name: "Light" })).toBeChecked();
    expect(within(s).queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("can be operated with the arrow keys", async () => {
    const s = await section();
    await userEvent.click(within(s).getByRole("radio", { name: "Match device" }));
    // Radix checks the radio that receives focus while an arrow key is held down, and moves focus
    // a tick after keydown; hold the key the way a real keyboard does.
    const arrowDown = async () => {
      await userEvent.keyboard("{ArrowDown>}");
      await act(() => new Promise((r) => setTimeout(r, 0)));
      await userEvent.keyboard("{/ArrowDown}");
    };
    await arrowDown();
    expect(within(s).getByRole("radio", { name: "Light" })).toBeChecked();
    await arrowDown();
    expect(within(s).getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(document.documentElement).toHaveClass("dark");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("dark");
  });

  it("says the choice applies to this browser only", async () => {
    const s = await section();
    expect(within(s).getByText(/this browser only/i)).toBeInTheDocument();
  });

  it("follows a change made in another tab without remounting (FR-012)", async () => {
    appearance.start();
    const s = await section();
    const radio = within(s).getByRole("radio", { name: "Match device" });

    act(() => {
      localStorage.setItem(STORAGE_KEY, "light");
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY, newValue: "light" }));
    });

    expect(within(s).getByRole("radio", { name: "Light" })).toBeChecked();
    expect(within(s).getByRole("radio", { name: "Match device" })).toBe(radio);
  });
});
