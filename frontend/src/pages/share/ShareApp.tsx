import { useLocation } from "react-router";
import { parseShareLocation } from "@/lib/share-routes";
import { SharePage } from "./SharePage";
import { ShareUnavailable } from "./ShareLocked";

/**
 * The visitor's app for `/s/…` (spec 008 research R15). It is rendered instead of the signed-in
 * app, with no account, offline or sign-in state, so a visitor who happens to be signed in to
 * rustycloud sees exactly what anyone else sees.
 */
export default function ShareApp() {
  const { pathname, search } = useLocation();
  const where = parseShareLocation(pathname, search);
  if (where === null) return <ShareUnavailable />;
  return <SharePage key={where.token} token={where.token} folderPath={where.folderPath} view={where.view} />;
}
