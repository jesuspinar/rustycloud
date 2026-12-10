import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "@/pages/Settings";
import { ME, mockFetch, renderAt } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// FR-003: a wide table may scroll sideways only inside its own box, never the page.
describe("pages fit narrow screens (FR-003)", () => {
  it("scrolls the app-password table inside its own container", async () => {
    mockFetch((url) =>
      url.endsWith("/me")
        ? { status: 200, body: ME }
        : url.endsWith("/me/app-passwords")
          ? { status: 200, body: [{ id: 1, name: "Laptop", created_at: "2026-12-01T10:00:00Z", last_used_at: null }] }
          : undefined,
    );
    renderAt("/settings", "/settings", <Settings />);
    const table = await screen.findByRole("table");
    expect(table.parentElement).toHaveClass("overflow-x-auto");
  });
});
