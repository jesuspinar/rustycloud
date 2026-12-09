import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/client";
import { UploadQueue } from "@/components/UploadQueue";
import { useUploadQueue, type ConflictAnswer } from "@/hooks/use-upload-queue";
import { uploadErrorMessage, type UploadItem } from "@/lib/uploads";

/** A stand-in for XMLHttpRequest that answers each upload with `FakeXHR.respond`. */
class FakeXHR {
  static requests: FakeXHR[] = [];
  static respond: (xhr: FakeXHR) => { status: number; body?: unknown } = () => ({
    status: 201,
    body: { name: "x", path: "/x", kind: "file", size: 1, modified: "2026-01-01T00:00:00Z", etag: "t" },
  });
  method = "";
  url = "";
  body: unknown = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader() {}
  abort() {
    this.onabort?.();
  }
  send(body: unknown) {
    this.body = body;
    FakeXHR.requests.push(this);
    queueMicrotask(() => {
      const size = body instanceof Blob ? body.size : 0;
      this.upload.onprogress?.({ loaded: size, total: size, lengthComputable: true } as ProgressEvent);
      const r = FakeXHR.respond(this);
      this.status = r.status;
      this.responseText = r.body === undefined ? "" : JSON.stringify(r.body);
      this.onload?.();
    });
  }
}

beforeEach(() => {
  FakeXHR.requests = [];
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
});
afterEach(() => vi.unstubAllGlobals());

const file = (name: string, text = "data") => new File([text], name);

function setup(existingFiles: string[], askConflict: (name: string, remaining: number) => Promise<ConflictAnswer>) {
  const onUploaded = vi.fn();
  const hook = renderHook(() =>
    useUploadQueue({ dir: "/docs", existingFiles: new Set(existingFiles), askConflict, onUploaded }),
  );
  return { hook, onUploaded };
}

const urls = () => FakeXHR.requests.map((r) => decodeURIComponent(r.url));

describe("useUploadQueue", () => {
  it("asks about an existing name before sending any bytes", async () => {
    const askConflict = vi.fn(async (): Promise<ConflictAnswer> => {
      expect(FakeXHR.requests).toHaveLength(0);
      return { choice: "keep_both", applyToAll: false };
    });
    const { hook, onUploaded } = setup(["a.txt"], askConflict);
    await act(() => hook.result.current.add([{ file: file("a.txt"), relPath: "a.txt" }, { file: file("b.txt"), relPath: "b.txt" }]));
    expect(askConflict).toHaveBeenCalledWith("a.txt", 0);
    expect(urls()).toEqual(["/api/v1/content/docs/a.txt?conflict=keep_both", "/api/v1/content/docs/b.txt?conflict=fail"]);
    expect(FakeXHR.requests.every((r) => r.method === "PUT")).toBe(true);
    expect(hook.result.current.items.map((i) => i.status)).toEqual(["done", "done"]);
    expect(onUploaded).toHaveBeenCalled();
  });

  it("uploads folders to their relative paths", async () => {
    const { hook } = setup([], vi.fn());
    await act(() => hook.result.current.add([{ file: file("x.jpg"), relPath: "pics/2026/x.jpg" }]));
    expect(urls()).toEqual(["/api/v1/content/docs/pics/2026/x.jpg?conflict=fail"]);
  });

  it("asks once when the choice applies to every conflict", async () => {
    const askConflict = vi.fn(async (): Promise<ConflictAnswer> => ({ choice: "replace", applyToAll: true }));
    const { hook } = setup(["a.txt", "b.txt"], askConflict);
    await act(() => hook.result.current.add([{ file: file("a.txt"), relPath: "a.txt" }, { file: file("b.txt"), relPath: "b.txt" }]));
    expect(askConflict).toHaveBeenCalledTimes(1);
    expect(askConflict).toHaveBeenCalledWith("a.txt", 1);
    expect(urls()).toEqual(["/api/v1/content/docs/a.txt?conflict=replace", "/api/v1/content/docs/b.txt?conflict=replace"]);
  });

  it("skips without sending anything", async () => {
    const { hook } = setup(["a.txt"], async () => ({ choice: "skip", applyToAll: false }));
    await act(() => hook.result.current.add([{ file: file("a.txt"), relPath: "a.txt" }]));
    expect(FakeXHR.requests).toHaveLength(0);
    expect(hook.result.current.items[0].status).toBe("skipped");
  });

  it("asks again when a concurrent change makes the upload conflict, then retries", async () => {
    let calls = 0;
    FakeXHR.respond = () =>
      calls++ === 0
        ? { status: 409, body: { code: "already_exists", message: "An item with this name already exists." } }
        : { status: 200, body: { name: "c.txt", path: "/docs/c.txt", kind: "file", size: 4, modified: "2026-01-01T00:00:00Z", etag: "t" } };
    const askConflict = vi.fn(async (): Promise<ConflictAnswer> => ({ choice: "replace", applyToAll: false }));
    const { hook } = setup([], askConflict);
    await act(() => hook.result.current.add([{ file: file("c.txt"), relPath: "c.txt" }]));
    expect(askConflict).toHaveBeenCalledWith("c.txt", 0);
    expect(urls()).toEqual(["/api/v1/content/docs/c.txt?conflict=fail", "/api/v1/content/docs/c.txt?conflict=replace"]);
    expect(hook.result.current.items[0].status).toBe("done");
  });

  it("reports quota and disk errors on the item", async () => {
    FakeXHR.respond = () => ({ status: 413, body: { code: "quota_exceeded", message: "Storage limit reached: 9.8 GB of 10 GB used." } });
    const { hook } = setup([], vi.fn());
    await act(() => hook.result.current.add([{ file: file("big.bin"), relPath: "big.bin" }]));
    const item = hook.result.current.items[0];
    expect(item.status).toBe("error");
    expect(item.error).toContain("Storage limit reached: 9.8 GB of 10 GB used.");
  });
});

describe("uploadErrorMessage", () => {
  it.each([
    [new ApiError(413, "quota_exceeded", "Storage limit reached: 1 GB of 1 GB used."), "Storage limit reached: 1 GB of 1 GB used."],
    [new ApiError(507, "insufficient_storage", "x"), "The server is out of disk space."],
    [new ApiError(0, "network", "x"), "The connection was lost."],
    [new ApiError(400, "invalid_path", "Invalid name: names must be at most 255 bytes long."), "Invalid name: names must be at most 255 bytes long."],
  ])("%s", (err, text) => {
    expect(uploadErrorMessage(err)).toContain(text);
  });
});

describe("UploadQueue", () => {
  const items: UploadItem[] = [
    { id: 1, name: "photos/a.jpg", status: "uploading", loaded: 50, total: 100 },
    { id: 2, name: "b.txt", status: "done", loaded: 10, total: 10 },
    { id: 3, name: "c.bin", status: "error", loaded: 0, total: 5, error: "The server is out of disk space." },
    { id: 4, name: "d.txt", status: "skipped", loaded: 0, total: 1 },
    { id: 5, name: "e.txt", status: "queued", loaded: 0, total: 1 },
  ];

  it("shows progress and the state of each upload", () => {
    render(<UploadQueue items={items} onClear={vi.fn()} />);
    expect(screen.getByRole("progressbar", { name: "photos/a.jpg" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("photos/a.jpg")).toBeInTheDocument();
    expect(screen.getByText("The server is out of disk space.")).toBeInTheDocument();
    expect(screen.getByText("Skipped")).toBeInTheDocument();
    expect(screen.getByText("Waiting")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Uploading 4 of 5");
  });

  it("can clear finished uploads once nothing is running", async () => {
    const onClear = vi.fn();
    render(<UploadQueue items={items.filter((i) => i.status !== "uploading" && i.status !== "queued")} onClear={onClear} />);
    act(() => screen.getByRole("button", { name: "Clear" }).click());
    await waitFor(() => expect(onClear).toHaveBeenCalled());
  });

  it("renders nothing without uploads", () => {
    const { container } = render(<UploadQueue items={[]} onClear={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
