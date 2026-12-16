import { useContext, useSyncExternalStore } from "react";
import { connectionState, subscribeConnection, type ConnectionState } from "./connection";
import { OfflineContext } from "./context";
import type { PendingSave } from "./store";

const EMPTY: PendingSave[] = [];
const noop = () => {};

/** online | offline, for this tab (spec 007 research R5). Works without the provider. */
export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribeConnection, connectionState, connectionState);
}

/** The signed-in (or remembered) account's key, or `null`. */
export function useOfflineAccount(): string | null {
  return useContext(OfflineContext)?.accountKey ?? null;
}

/** The account's pending saves, newest first (empty without the provider). */
export function usePendingSaves(): PendingSave[] {
  return useContext(OfflineContext)?.pending ?? EMPTY;
}

/** The pending save of `path`, or `null`. */
export function usePendingSave(path: string | null): PendingSave | null {
  const pending = usePendingSaves();
  return path === null ? null : (pending.find((p) => p.path === path) ?? null);
}

/** Starts an upload pass (a no-op without the provider or a session). */
export function useRunPass(): (force?: boolean) => void {
  return useContext(OfflineContext)?.runPassNow ?? noop;
}

/** Whether an upload pass is running in this tab. */
export function useUploading(): boolean {
  return useContext(OfflineContext)?.uploading ?? false;
}
