import { CloudOff, TriangleAlert } from "lucide-react";
import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useConnection } from "@/offline/hooks";
import { retryFailedLoads } from "@/lib/lazy-retry";
import { cn } from "@/lib/utils";

type Props = { children: ReactNode; fallback: (retry: () => void) => ReactNode };

/**
 * Shows `fallback` when its children fail to render, instead of React removing the whole app
 * (an empty page). The usual cause is a part of the app that could not be downloaded because
 * the browser is offline and no service worker serves it: plain HTTP, a private window, or
 * the first visit (spec 007). `retry` renders the children again; parts loaded with
 * `lazyRetry` then download again.
 */
export class LoadBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  retry = () => {
    retryFailedLoads();
    this.setState({ failed: false });
  };

  render() {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

/**
 * The message for a part that could not be loaded. `floating` places it over the page, for
 * parts that would have covered it (the editor, the viewer); otherwise it sits in place.
 */
export function LoadFailed({ what, onRetry, onClose, floating = false }: { what: string; onRetry: () => void; onClose?: () => void; floating?: boolean }) {
  const offline = useConnection() === "offline";
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col gap-2 text-sm",
        floating && "fixed bottom-4 left-1/2 z-50 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-popover p-3 text-popover-foreground shadow-lg ring-1 ring-foreground/10",
      )}
    >
      <div className="flex items-start gap-2">
        {offline ? <CloudOff aria-hidden className="mt-0.5 size-4 shrink-0" /> : <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />}
        <p className="min-w-0 flex-1">
          <span className="font-medium">Couldn't load {what}.</span>{" "}
          <span className="text-muted-foreground">{offline ? "You're offline. Try again once you're back online." : "Check your connection and try again."}</span>
        </p>
      </div>
      <div className="flex gap-2 pl-6">
        <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={onRetry}>
          Try again
        </Button>
        {onClose && (
          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-8" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

/** Last resort for any error while rendering: a way back instead of an empty page. */
export function AppFailed() {
  return (
    <main role="alert" className="flex min-h-svh flex-col items-center justify-center gap-3 p-8 text-center text-sm">
      <TriangleAlert aria-hidden className="size-8 text-destructive" />
      <p className="font-medium">Something went wrong.</p>
      <p className="max-w-sm text-muted-foreground">
        Changes you saved, including those kept on this device, are not lost. Reload the page to continue.
      </p>
      <Button className="min-h-11 sm:min-h-9" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </main>
  );
}
