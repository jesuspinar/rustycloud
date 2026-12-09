import { useAuth } from "@/auth/AuthContext";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";

/** From this share of the limit on, the meter warns. */
const NEARLY_FULL = 0.9;

/** Storage used (files and trash), and the limit if there is one (FR-016). */
export function UsageMeter() {
  const { me } = useAuth();
  if (!me) return null;
  const used = formatBytes(me.used_bytes);
  if (!me.quota_bytes) {
    return <div className="px-2 text-xs text-muted-foreground">{used} used</div>;
  }
  const share = me.used_bytes / me.quota_bytes;
  const pct = Math.min(100, Math.round(share * 100));
  const full = share >= NEARLY_FULL;
  return (
    <div className="grid gap-1.5 px-2 text-xs">
      <span className="text-muted-foreground">
        {used} of {formatBytes(me.quota_bytes)} used
      </span>
      <Progress value={pct} aria-label="Storage used" className={full ? "[&>*]:bg-destructive" : ""} />
      {full && <span className="text-destructive">{share >= 1 ? "Storage is full." : "Storage is almost full."} Empty the trash to free space.</span>}
    </div>
  );
}
