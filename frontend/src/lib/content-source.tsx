import { createContext, useContext, type ReactNode } from "react";
import { contentUrl, notifyUnauthorized } from "@/api/client";

/**
 * Where the viewer (spec 004) gets file bytes, and what a 401 means (spec 008 research R15).
 * By default: the signed-in owner's `/api/v1/content/…`, and a 401 sends them to sign in. Share
 * pages provide the link's content URLs, and a 401 there only means the link became locked.
 */
export interface ContentSource {
  contentUrl: (path: string) => string;
  onUnauthorized: () => void;
}

// eslint-disable-next-line react-refresh/only-export-components -- the default, next to its context
export const OWNER_CONTENT: ContentSource = { contentUrl, onUnauthorized: notifyUnauthorized };

const Context = createContext<ContentSource>(OWNER_CONTENT);

export function ContentSourceProvider({ source, children }: { source: ContentSource; children: ReactNode }) {
  return <Context.Provider value={source}>{children}</Context.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- a hook next to its provider
export function useContentSource(): ContentSource {
  return useContext(Context);
}
