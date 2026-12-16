import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppFailed, LoadBoundary, LoadFailed } from "@/components/LoadBoundary";
import { lazyRetry } from "@/lib/lazy-retry";
import { reportOutcome, resetConnection } from "@/offline/connection";

// A part of the app that cannot be downloaded (offline with no service worker, spec 007) must
// not leave an empty page, and must load once "Try again" is chosen with a connection back.

function Part({ text }: { text: string }) {
  return <p>{text}</p>;
}

/** Fails the first `failures` downloads, like a chunk requested while offline. */
function flakyLoad(failures: number) {
  let calls = 0;
  const load = vi.fn(() => {
    calls += 1;
    if (calls <= failures) return Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
    return Promise.resolve({ default: Part });
  });
  return load;
}

function renderPart(Lazy: ReturnType<typeof lazyRetry<typeof Part>>) {
  return render(
    <LoadBoundary fallback={(retry) => <LoadFailed what="the editor" onRetry={retry} />}>
      <Suspense fallback={<p>Loading…</p>}>
        <Lazy text="loaded" />
      </Suspense>
    </LoadBoundary>,
  );
}

afterEach(() => {
  resetConnection();
  vi.restoreAllMocks();
});

describe("LoadBoundary with lazyRetry", () => {
  it("shows a message instead of an empty page, and loads on Try again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = flakyLoad(1);
    renderPart(lazyRetry(load));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the editor.");
    expect(screen.getByRole("alert")).toHaveTextContent("Check your connection and try again.");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("loaded")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("says when the cause is being offline", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => reportOutcome("network"));
    renderPart(lazyRetry(flakyLoad(1)));
    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline. Try again once you're back online.");
  });

  it("keeps offering Try again while downloads keep failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = flakyLoad(2);
    renderPart(lazyRetry(load));

    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("loaded")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("offers Close when given", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onClose = vi.fn();
    const Lazy = lazyRetry(flakyLoad(1));
    render(
      <LoadBoundary fallback={(retry) => <LoadFailed floating what="the viewer" onRetry={retry} onClose={onClose} />}>
        <Suspense fallback={null}>
          <Lazy text="loaded" />
        </Suspense>
      </LoadBoundary>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("AppFailed", () => {
  it("replaces an app that failed to render with a way back", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function Broken(): never {
      throw new Error("boom");
    }
    render(
      <LoadBoundary fallback={() => <AppFailed />}>
        <Broken />
      </LoadBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });
});
