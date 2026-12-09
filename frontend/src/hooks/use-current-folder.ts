import { useLocation } from "react-router";
import { folderFromRoute } from "@/lib/routes";

/**
 * The folder shown by the file browser, from the still-encoded URL path. React Router's `*`
 * param is already decoded, and decoding it again would corrupt names such as `100%41.txt`.
 */
export function useCurrentFolder(): string {
  const { pathname } = useLocation();
  return folderFromRoute(pathname.replace(/^\/files\/?/, ""));
}
