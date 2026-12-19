import { Download, Eye, File as FileIcon, FolderUp, Upload } from "lucide-react";
import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "@/api/client";
import { shareClient, type InfoResult } from "@/api/share-client";
import type { Entry, Listing, ShareInfo } from "@/api/types";
import { DropZone } from "@/components/DropZone";
import { LoadBoundary, LoadFailed } from "@/components/LoadBoundary";
import { UploadQueue } from "@/components/UploadQueue";
import { PublicFileList } from "@/components/shares/PublicFileList";
import { Button } from "@/components/ui/button";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { ContentSourceProvider, type ContentSource } from "@/lib/content-source";
import { compare, DEFAULT_SORT } from "@/lib/file-sort";
import { formatBytes, formatDate } from "@/lib/format";
import { lazyRetry } from "@/lib/lazy-retry";
import { shareRoute, shareViewerRoute } from "@/lib/share-routes";
import { isViewable } from "@/lib/viewable";
import { useUploadQueue } from "@/hooks/use-upload-queue";
import { sourcesFromInput } from "@/lib/uploads";
import { ShareLocked, ShareRateLimited, ShareUnavailable } from "./ShareLocked";

// The viewer (spec 004) is only downloaded once a file is opened.
const FileViewer = lazyRetry(() => import("@/components/viewer/FileViewer").then((m) => ({ default: m.FileViewer })));

/** Whether this browser can pick a whole folder (as on the Files page). */
function canPickFolders(): boolean {
  return "webkitdirectory" in HTMLInputElement.prototype && !window.matchMedia("(pointer: coarse)").matches;
}

/** Starts a browser download without leaving the page (responses are `attachment`s). */
function startDownload(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
}

type Info = "loading" | InfoResult;

/**
 * The visitor's page for one link (spec 008 contract §7). It only talks to the link's public
 * API, never shows anything about the owner, and never uses a signed-in account.
 */
export function SharePage({ token, folderPath, view }: { token: string; folderPath: string; view: string | null }) {
  const client = useMemo(() => shareClient(token), [token]);
  const [info, setInfo] = useState<Info>("loading");
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    client.info().then(
      (result) => !cancelled && setInfo(result),
      () => !cancelled && setInfo("unavailable"),
    );
    return () => {
      cancelled = true;
    };
  }, [client, version]);

  const shown = typeof info === "object" && "ok" in info ? info.ok : null;
  useEffect(() => {
    document.title = shown ? `${shown.name} – rustycloud` : "rustycloud";
  }, [shown]);

  /** A later answer said the link is locked or gone: show that instead. */
  const onLinkError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && (err.code === "link_locked" || err.code === "link_unavailable" || err.code === "rate_limited")) reload();
    },
    [reload],
  );

  if (info === "loading") return <p className="p-8 text-sm text-muted-foreground">Loading…</p>;
  if (info === "unavailable") return <ShareUnavailable />;
  if (info === "locked")
    return (
      <ShareLocked
        unlock={async (password) => {
          await client.unlock(password);
          reload();
        }}
      />
    );
  if ("rateLimited" in info) return <ShareRateLimited seconds={info.rateLimited} />;

  return (
    <main className="mx-auto flex h-dvh max-w-5xl flex-col gap-4 p-4">
      {info.ok.kind === "file" ? (
        <FileShare token={token} info={info.ok} client={client} view={view} onLinkError={onLinkError} />
      ) : (
        <FolderShare token={token} info={info.ok} client={client} folderPath={folderPath} view={view} onLinkError={onLinkError} />
      )}
      <p className="mt-auto text-center text-xs text-muted-foreground">Shared with rustycloud</p>
    </main>
  );
}

interface ShareViewProps {
  token: string;
  info: ShareInfo;
  client: ReturnType<typeof shareClient>;
  view: string | null;
  onLinkError: (err: unknown) => void;
}

/** A file link: its details, Download, and View for images and PDFs. */
function FileShare({ token, info, client, view, onLinkError }: ShareViewProps) {
  const navigate = useNavigate();
  const entry: Entry = { name: info.name, path: "/", kind: "file", size: info.size, modified: info.modified, etag: info.etag ?? "" };
  const source: ContentSource = useMemo(() => ({ contentUrl: () => client.contentUrl("/"), onUnauthorized: () => onLinkError(new ApiError(401, "link_locked", "")) }), [client, onLinkError]);
  const viewable = isViewable(entry);
  return (
    <ContentSourceProvider source={source}>
      <section className="mx-auto mt-12 grid w-full max-w-md gap-4 rounded-lg border p-6 text-center">
        <FileIcon className="mx-auto size-10 text-muted-foreground" aria-hidden />
        <h1 className="break-all text-lg font-semibold">{info.name}</h1>
        <p className="text-sm text-muted-foreground">
          {formatBytes(info.size)} · {formatDate(info.modified)}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild>
            <a href={client.contentUrl("/")} download rel="noopener">
              <Download aria-hidden /> Download
            </a>
          </Button>
          {viewable && (
            <Button variant="outline" onClick={() => navigate(shareViewerRoute(token, "/", info.name))}>
              <Eye aria-hidden /> View
            </Button>
          )}
        </div>
      </section>
      {viewable && view === info.name && (
        <LoadBoundary fallback={(retry) => <LoadFailed floating what="the viewer" onRetry={retry} onClose={() => navigate(shareRoute(token), { replace: true })} />}>
          <Suspense fallback={null}>
            <FileViewer name={info.name} entry={entry} onClose={() => navigate(shareRoute(token), { replace: true })} onDownload={() => startDownload(client.contentUrl("/"))} />
          </Suspense>
        </LoadBoundary>
      )}
    </ContentSourceProvider>
  );
}

/** A folder link: breadcrumb from the shared folder, the list, Download all and the viewer. */
function FolderShare({ token, info, client, folderPath, view, onLinkError }: ShareViewProps & { folderPath: string }) {
  const navigate = useNavigate();
  // The listing (or error) of the folder it was loaded for; anything else is still loading.
  const [loaded, setLoaded] = useState<{ path: string; listing: Listing | null; error: string | null; version: number } | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    client.tree(folderPath).then(
      (result) => !cancelled && setLoaded({ path: folderPath, listing: result, error: null, version }),
      (err: unknown) => {
        if (cancelled) return;
        onLinkError(err);
        const error = err instanceof ApiError && err.code === "not_found" ? "This folder does not exist." : err instanceof ApiError ? err.message : "Something went wrong.";
        setLoaded({ path: folderPath, listing: null, error, version });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, folderPath, onLinkError, version]);

  const current = loaded?.path === folderPath ? loaded : null;
  const listing = current?.listing ?? null;
  const error = current?.error ?? null;
  const entries = useMemo(() => listing?.entries ?? [], [listing]);
  const source: ContentSource = useMemo(
    () => ({ contentUrl: (path: string) => client.contentUrl(path), onUnauthorized: () => onLinkError(new ApiError(401, "link_locked", "")) }),
    [client, onLinkError],
  );
  const sequence = useMemo(() => entries.filter(isViewable).sort((a, b) => compare(a, b, DEFAULT_SORT)), [entries]);
  const viewEntry = view === null ? null : (sequence.find((e) => e.name === view) ?? null);

  // Visitor uploads (Story 4): always kept as new files; the server never replaces anything.
  const takenNames = useMemo(() => new Set(entries.map((e) => e.name)), [entries]);
  const noFiles = useMemo(() => new Set<string>(), []);
  const uploads = useUploadQueue({
    dir: folderPath,
    existingFiles: noFiles,
    askConflict: async () => ({ choice: "keep_both", applyToAll: true }),
    onUploaded: refresh,
    visitor: { contentUrl: client.contentUrl, takenNames },
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const canUpload = info.allow_upload;

  function open(entry: Entry) {
    if (entry.kind === "folder") navigate(shareRoute(token, entry.path));
    else if (isViewable(entry)) navigate(shareViewerRoute(token, folderPath, entry.name));
    else startDownload(client.contentUrl(entry.path));
  }

  const segments = folderPath.split("/").filter(Boolean);
  const crumbs = [{ name: info.name, path: "/" }, ...segments.map((name, i) => ({ name, path: `/${segments.slice(0, i + 1).join("/")}` }))];

  return (
    <ContentSourceProvider source={source}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="sr-only">{info.name}</h1>
        <Breadcrumb>
          <BreadcrumbList>
            {crumbs.map((c, i) => (
              <Fragment key={c.path}>
                {i > 0 && <BreadcrumbSeparator />}
                <BreadcrumbItem>
                  {i === crumbs.length - 1 ? (
                    <BreadcrumbPage className="max-w-60 truncate">{c.name}</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink asChild className="max-w-40 truncate">
                      <Link to={shareRoute(token, c.path)}>{c.name}</Link>
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              </Fragment>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
        <div className="flex flex-wrap items-center gap-1.5">
          {canUpload && (
            <>
              <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                <Upload aria-hidden /> Upload
              </Button>
              {canPickFolders() && (
                <Button size="sm" variant="outline" onClick={() => folderInput.current?.click()}>
                  <FolderUp aria-hidden /> Upload folder
                </Button>
              )}
            </>
          )}
          <Button asChild size="sm">
            <a href={client.archiveUrl(folderPath)} download rel="noopener">
              <Download aria-hidden /> Download all
            </a>
          </Button>
        </div>
      </div>
      {canUpload && (
        <>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            aria-label="Files to upload"
            onChange={(e) => {
              void uploads.add(sourcesFromInput(e.target.files));
              e.target.value = "";
            }}
          />
          <input
            ref={(el) => {
              folderInput.current = el;
              el?.setAttribute("webkitdirectory", "");
            }}
            type="file"
            hidden
            aria-label="Folder to upload"
            onChange={(e) => {
              void uploads.add(sourcesFromInput(e.target.files));
              e.target.value = "";
            }}
          />
        </>
      )}
      {error ? (
        <p role="alert" className="rounded-md border p-8 text-center text-sm text-muted-foreground">
          {error}
        </p>
      ) : listing === null ? (
        <p className="p-8 text-sm text-muted-foreground">Loading…</p>
      ) : canUpload ? (
        <DropZone label={crumbs[crumbs.length - 1].name} onFiles={(sources) => void uploads.add(sources)}>
          <PublicFileList entries={entries} onOpen={open} downloadUrl={(e) => client.contentUrl(e.path)} />
        </DropZone>
      ) : (
        <PublicFileList entries={entries} onOpen={open} downloadUrl={(e) => client.contentUrl(e.path)} />
      )}
      {canUpload && (
        <div className="fixed bottom-4 right-4 z-20">
          <UploadQueue items={uploads.items} onClear={uploads.clearFinished} />
        </div>
      )}
      {view !== null && listing !== null && (
        <LoadBoundary fallback={(retry) => <LoadFailed floating what="the viewer" onRetry={retry} onClose={() => navigate(shareRoute(token, folderPath), { replace: true })} />}>
          <Suspense fallback={null}>
            <FileViewer
              name={view}
              entry={viewEntry}
              sequence={sequence}
              onStep={(entry) => navigate(shareViewerRoute(token, folderPath, entry.name), { replace: true })}
              onClose={() => navigate(shareRoute(token, folderPath), { replace: true })}
              onDownload={(entry) => startDownload(client.contentUrl(entry.path))}
            />
          </Suspense>
        </LoadBoundary>
      )}
    </ContentSourceProvider>
  );
}
