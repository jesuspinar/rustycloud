import { Link } from "react-router";

export function NotFound() {
  return (
    <div className="mx-auto mt-16 max-w-md text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        This page does not exist. <Link to="/files" className="underline">Go to your files</Link>.
      </p>
    </div>
  );
}
