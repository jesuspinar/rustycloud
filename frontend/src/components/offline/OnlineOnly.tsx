import { CloudOff } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useAuth } from "@/auth/AuthContext";
import { useConnection } from "@/offline/hooks";

/** Pages that need the server say so while offline (spec 007 contract §5 "Files page while offline"). */
export function OnlineOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const connection = useConnection();
  if (status !== "offline" && connection !== "offline") return children;
  return (
    <div role="status" className="flex flex-col items-center gap-3 p-8 text-center text-sm text-muted-foreground">
      <CloudOff aria-hidden className="size-8" />
      <p>Not available offline.</p>
      <Link className="text-foreground underline underline-offset-2" to="/files">
        Go to Files
      </Link>
    </div>
  );
}
