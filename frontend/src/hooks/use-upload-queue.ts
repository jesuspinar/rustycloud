import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/api/client";
import type { Conflict } from "@/api/types";
import type { ConflictChoice } from "@/components/ConflictDialog";
import { joinPath } from "@/lib/format";
import { freeFolderName, putFile, uploadErrorMessage, type UploadItem, type UploadSource } from "@/lib/uploads";

export interface ConflictAnswer {
  choice: ConflictChoice;
  applyToAll: boolean;
}

interface UploadQueueOptions {
  /** The folder uploads go into. */
  dir: string;
  /** Names of the files in the loaded folder listing, to ask about conflicts before sending. */
  existingFiles: ReadonlySet<string>;
  /** Shows the conflict dialog and resolves with the user's choice. */
  askConflict: (name: string, remaining: number) => Promise<ConflictAnswer>;
  /** Called after a batch in which at least one file landed (to reload the listing). */
  onUploaded: () => void;
  /**
   * Visitor uploads through a share link (spec 008 Story 4): the server always keeps both, so
   * nothing is asked; a dropped folder whose name is taken goes under `Name (1)`; and each file
   * reports when it was saved under a new name.
   */
  visitor?: {
    contentUrl: (path: string) => string;
    /** Every name (files and folders) in the folder uploads go into. */
    takenNames: ReadonlySet<string>;
  };
}

interface Job {
  id: number;
  source: UploadSource;
  target: string;
}

/**
 * Uploads files one at a time. A name already in the folder listing is asked about before
 * its bytes are sent (FR-008). A `409` from a change made meanwhile asks the same question
 * and retries.
 */
export function useUploadQueue(options: UploadQueueOptions) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });
  const nextId = useRef(1);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const update = useCallback((id: number, patch: Partial<UploadItem>) => {
    setItems((all) => all.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  }, []);

  const runVisitorBatch = useCallback(
    async (jobs: Job[], contentUrl: (path: string) => string) => {
      let landed = false;
      for (const job of jobs) {
        update(job.id, { status: "uploading", loaded: 0 });
        try {
          const entry = await putFile(job.target, job.source.file, "keep_both", (loaded, total) => update(job.id, { loaded, total }), contentUrl(job.target));
          const wanted = job.target.slice(job.target.lastIndexOf("/") + 1);
          const note = entry.name && entry.name !== wanted ? `Saved as ${entry.name} because ${wanted} already exists.` : undefined;
          update(job.id, { status: "done", loaded: job.source.file.size, note });
          landed = true;
        } catch (err) {
          update(job.id, { status: "error", error: uploadErrorMessage(err) });
        }
      }
      if (landed) optionsRef.current.onUploaded();
    },
    [update],
  );

  const runBatch = useCallback(
    async (jobs: Job[]) => {
      const { existingFiles } = optionsRef.current;
      let forAll: ConflictChoice | null = null;
      const ask = async (name: string, remaining: number) => {
        if (forAll) return forAll;
        const answer = await optionsRef.current.askConflict(name, remaining);
        if (answer.applyToAll) forAll = answer.choice;
        return answer.choice;
      };

      const known = new Set(jobs.filter((j) => !j.source.relPath.includes("/") && existingFiles.has(j.source.relPath)).map((j) => j.id));
      let remainingKnown = known.size;
      let landed = false;

      for (const job of jobs) {
        let conflict: Conflict = "fail";
        if (known.has(job.id)) {
          remainingKnown--;
          const choice = await ask(job.source.relPath, remainingKnown);
          if (choice === "skip") {
            update(job.id, { status: "skipped" });
            continue;
          }
          conflict = choice;
        }
        for (;;) {
          update(job.id, { status: "uploading", loaded: 0 });
          try {
            await putFile(job.target, job.source.file, conflict, (loaded, total) => update(job.id, { loaded, total }));
            update(job.id, { status: "done", loaded: job.source.file.size });
            landed = true;
            break;
          } catch (err) {
            if (err instanceof ApiError && err.code === "already_exists" && conflict === "fail") {
              const choice = await ask(job.source.relPath, 0);
              if (choice === "skip") {
                update(job.id, { status: "skipped" });
                break;
              }
              conflict = choice;
              continue;
            }
            update(job.id, { status: "error", error: uploadErrorMessage(err) });
            break;
          }
        }
      }
      if (landed) optionsRef.current.onUploaded();
    },
    [update],
  );

  /** Queues files for upload into the current folder. Resolves when they are all handled. */
  const add = useCallback(
    (sources: UploadSource[]) => {
      const { dir, visitor } = optionsRef.current;
      // Visitors: each dropped top-level folder whose name is taken goes under a free name.
      const renamed = new Map<string, string>();
      if (visitor) {
        const taken = new Set(visitor.takenNames);
        for (const s of sources) {
          const top = s.relPath.includes("/") ? s.relPath.slice(0, s.relPath.indexOf("/")) : null;
          if (top !== null && !renamed.has(top)) {
            const name = freeFolderName(top, taken);
            renamed.set(top, name);
            taken.add(name);
          }
        }
      }
      const relPathOf = (s: UploadSource) => {
        const i = s.relPath.indexOf("/");
        return i < 0 ? s.relPath : `${renamed.get(s.relPath.slice(0, i)) ?? s.relPath.slice(0, i)}${s.relPath.slice(i)}`;
      };
      const jobs = sources.map((source) => ({ id: nextId.current++, source, target: joinPath(dir, relPathOf(source)) }));
      setItems((all) => [
        ...all,
        ...jobs.map((j) => ({ id: j.id, name: j.source.relPath, status: "queued" as const, loaded: 0, total: j.source.file.size })),
      ]);
      const run = chain.current.then(() => (visitor ? runVisitorBatch(jobs, visitor.contentUrl) : runBatch(jobs)));
      chain.current = run.catch(() => undefined);
      return run;
    },
    [runBatch, runVisitorBatch],
  );

  const clearFinished = useCallback(() => {
    setItems((all) => all.filter((i) => i.status === "queued" || i.status === "uploading"));
  }, []);

  return { items, add, clearFinished };
}
