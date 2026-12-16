import { createContext } from "react";
import type { PendingSave } from "./store";

/** What `<OfflineProvider>` shares (spec 007); read it through the hooks in `hooks.ts`. */
export interface OfflineValue {
  accountKey: string | null;
  pending: PendingSave[];
  /** An upload pass is running in this tab. */
  uploading: boolean;
  /** Starts an upload pass now; `force` ("Try again now") also retries saves that are backing off. */
  runPassNow: (force?: boolean) => void;
}

export const OfflineContext = createContext<OfflineValue | null>(null);
