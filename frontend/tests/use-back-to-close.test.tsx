import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { BrowserRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBackToClose } from "@/hooks/use-back-to-close";

function Overlay({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useBackToClose(open, () => {
    setOpen(false);
    onClose?.();
  });
  return (
    <div>
      <p>path: {location.pathname}</p>
      <p>{open ? "open" : "closed"}</p>
      <button onClick={() => setOpen(true)}>Open</button>
      <button onClick={() => setOpen(false)}>Close</button>
      <button
        onClick={() => {
          setOpen(false);
          navigate("/other", { replace: open });
        }}
      >
        Go
      </button>
    </div>
  );
}

/** Waits for jsdom's asynchronous history traversal (`history.back()` → `popstate`). */
async function settle() {
  await act(() => new Promise((r) => setTimeout(r, 20)));
}

describe("useBackToClose", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/files");
  });

  afterEach(() => vi.restoreAllMocks());

  it("pushes exactly one entry for the same URL when opened", async () => {
    render(<Overlay />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(window.location.pathname).toBe("/files");
    expect(window.history.state).toMatchObject({ rcOverlay: expect.any(Number) });
    // One step back is the original entry: same URL, no marker.
    act(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe("/files");
    expect(window.history.state?.rcOverlay).toBeUndefined();
  });

  it("closes on back without changing the route", async () => {
    const onClose = vi.fn();
    render(<Overlay onClose={onClose} />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    act(() => window.history.back());
    await settle();
    expect(screen.getByText("closed")).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByText("path: /files")).toBeInTheDocument();
  });

  it("removes its entry with one history.back() when closed another way", async () => {
    const back = vi.spyOn(window.history, "back");
    render(<Overlay />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.history.state?.rcOverlay).toBeUndefined();
    expect(screen.getByText("path: /files")).toBeInTheDocument();
  });

  it("leaves no extra entry when closing by navigating with replace", async () => {
    const back = vi.spyOn(window.history, "back");
    render(<Overlay />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/other");
    expect(window.history.state?.rcOverlay).toBeUndefined();
    // /other replaced the overlay entry, so one back press returns to /files directly.
    act(() => window.history.back());
    await settle();
    expect(window.location.pathname).toBe("/files");
    expect(window.history.state?.rcOverlay).toBeUndefined();
  });

  it("cleans up when unmounted while open", async () => {
    const back = vi.spyOn(window.history, "back");
    const { unmount } = render(<Overlay />, { wrapper: BrowserRouter });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    unmount();
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  });
});
