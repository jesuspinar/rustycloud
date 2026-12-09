import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/api/client";
import type { Conflict } from "@/api/types";
import type { ConflictChoice } from "@/components/ConflictDialog";
import { joinPath } from "@/lib/format";
import { putFile, uploadErrorMessage, type UploadItem, type UploadSource } from "@/lib/uploads";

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
      const { dir } = optionsRef.current;
      const jobs = sources.map((source) => ({ id: nextId.current++, source, target: joinPath(dir, source.relPath) }));
      setItems((all) => [
        ...all,
        ...jobs.map((j) => ({ id: j.id, name: j.source.relPath, status: "queued" as const, loaded: 0, total: j.source.file.size })),
      ]);
      const run = chain.current.then(() => runBatch(jobs));
      chain.current = run.catch(() => undefined);
      return run;
    },
    [runBatch],
  );

  const clearFinished = useCallback(() => {
    setItems((all) => all.filter((i) => i.status === "queued" || i.status === "uploading"));
  }, []);

  return { items, add, clearFinished };
}
