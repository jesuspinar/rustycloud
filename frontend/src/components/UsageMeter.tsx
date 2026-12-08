import { useAuth } from "@/auth/AuthContext";
import { formatBytes } from "@/lib/format";

/** Storage used, and the limit if there is one. Completed in T073. */
export function UsageMeter() {
  const { me } = useAuth();
  if (!me) return null;
  return <div className="px-2 text-xs text-muted-foreground">{formatBytes(me.used_bytes)} used</div>;
}
