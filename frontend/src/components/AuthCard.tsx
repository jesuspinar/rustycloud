import { Cloud } from "lucide-react";
import type { ReactNode } from "react";

/** The centered panel used by the setup and sign-in pages. */
export function AuthCard({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-svh items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-sm rounded-xl border bg-background p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2 font-semibold">
          <Cloud className="size-5" aria-hidden /> rustycloud
        </div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {description && <div className="mt-1 text-sm text-muted-foreground">{description}</div>}
        <div className="mt-6">{children}</div>
      </div>
    </main>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}
