import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { useCurrentFolder } from "@/hooks/use-current-folder";
import { folderFromRoute, folderRoute } from "@/lib/routes";

function Show() {
  return <p data-testid="dir">{useCurrentFolder()}</p>;
}

describe("folder routes", () => {
  it.each(["/", "/Photos", "/100% done/a b", "/literal %41 name", "/写真/🎉 party", "/a#b?c"])("round-trips %s", (dir) => {
    const route = folderRoute(dir);
    expect(route.startsWith("/files")).toBe(true);
    expect(folderFromRoute(route.replace(/^\/files\/?/, ""))).toBe(dir);
  });

  it("decodes each segment of the URL exactly once", () => {
    render(
      <MemoryRouter initialEntries={[folderRoute("/literal %41 name/100% done")]}>
        <Routes>
          <Route path="/files/*" element={<Show />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("dir")).toHaveTextContent("/literal %41 name/100% done");
  });
});
