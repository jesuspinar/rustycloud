import { CloudOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatRelative } from "@/lib/format";
import { editorRoute } from "@/lib/routes";
import { subscribe } from "@/offline/channel";
import { useOfflineAccount } from "@/offline/hooks";
import { listAvailableOffline, type AvailableOffline } from "@/offline/store";
import { PendingMark } from "./PendingMark";

/**
 * What the Files page shows while offline with no folder listing (spec 007 FR-022, contract §5):
 * the text files kept on this device, which open in the editor at their normal address.
 */
export function OfflineFiles() {
  const account = useOfflineAccount();
  const [loaded, setLoaded] = useState<{ account: string; items: AvailableOffline[] } | null>(null);

  useEffect(() => {
    if (account === null) return;
    let cancelled = false;
    const load = () =>
      listAvailableOffline(account).then(
        (items) => !cancelled && setLoaded({ account, items }),
        () => !cancelled && setLoaded({ account, items: [] }),
      );
    void load();
    const off = subscribe((m) => m.accountKey === account && m.type !== "signed-out" && void load());
    return () => {
      cancelled = true;
      off();
    };
  }, [account]);

  const items = loaded && loaded.account === account ? loaded.items : [];
  return (
    <section className="flex flex-col gap-3 rounded-md border p-4">
      <div className="flex items-center gap-2">
        <CloudOff aria-hidden className="size-5 text-muted-foreground" />
        <h2 className="text-base font-medium">You're offline</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        {items.length > 0 ? "These text files can be opened and edited until you're back online." : "No files are available offline on this device yet."}
      </p>
      <h3 id="available-offline" className="text-sm font-medium">
        Available offline
      </h3>
      <ul aria-labelledby="available-offline" className="flex flex-col divide-y">
        {items.map((item) => (
          <li key={item.path} className="flex min-h-11 items-center gap-2 py-1.5">
            <Link className="truncate font-medium underline-offset-2 hover:underline" to={editorRoute(item.dir, item.name)} state={{ editorFromList: true }}>
              {item.name}
            </Link>
            {item.pending && <PendingMark />}
            <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">
              {item.dir} · {formatRelative(item.at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
