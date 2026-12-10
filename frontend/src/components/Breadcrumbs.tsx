import { Fragment } from "react";
import { Link } from "react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { folderRoute } from "@/lib/routes";

/**
 * "Files › Photos › 2026", each part linking to its folder. `replace` makes the links replace
 * the current history entry, used while an overlay holds one (research R6).
 */
export function Breadcrumbs({ path, replace = false }: { path: string; replace?: boolean }) {
  const segments = path.split("/").filter(Boolean);
  const crumbs = [{ name: "Files", path: "/" }, ...segments.map((name, i) => ({ name, path: `/${segments.slice(0, i + 1).join("/")}` }))];
  return (
    <Breadcrumb>
      <BreadcrumbList>
        {crumbs.map((c, i) => (
          <Fragment key={c.path}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem>
              {i === crumbs.length - 1 ? (
                <BreadcrumbPage className="max-w-60 truncate">{c.name}</BreadcrumbPage>
              ) : (
                <BreadcrumbLink asChild className="max-w-40 truncate">
                  <Link to={folderRoute(c.path)} replace={replace}>
                    {c.name}
                  </Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
