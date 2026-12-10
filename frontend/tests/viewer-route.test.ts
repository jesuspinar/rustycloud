import { describe, expect, it } from "vitest";
import { viewerRoute, viewParam } from "@/lib/routes";

// research R6, contract §2, data-model.md "Viewer route" (dir, view).
describe("viewer routes", () => {
  it("adds the file name as ?view= to the folder route", () => {
    expect(viewerRoute("/", "a.jpg")).toBe("/files?view=a.jpg");
    expect(viewerRoute("/Photos/2026", "a.jpg")).toBe("/files/Photos/2026?view=a.jpg");
    expect(viewerRoute("/My Photos", "b.pdf")).toBe("/files/My%20Photos?view=b.pdf");
  });

  it.each(["my photo.jpg", "a#b.png", "what?.pdf", "100%.png", "a&b=c.jpg", "1+1.png", "café ☕.jpg", "日本.pdf"])(
    "round-trips %s",
    (name) => {
      const route = viewerRoute("/Photos", name);
      const search = route.slice(route.indexOf("?"));
      expect(search).not.toContain("#");
      expect(search.slice(1).split("&")).toHaveLength(1);
      expect(viewParam(search)).toBe(name);
    },
  );

  it("reads nothing from a missing, empty or malformed parameter", () => {
    expect(viewParam("")).toBeNull();
    expect(viewParam("?other=1")).toBeNull();
    expect(viewParam("?view=")).toBeNull();
    expect(viewParam("?view=%E0%A4%A")).toBeNull();
  });

  it("returns path-like values unchanged; matching against the listing happens elsewhere", () => {
    expect(viewParam("?view=..%2Fx")).toBe("../x");
    expect(viewParam("?view=a%2Fb")).toBe("a/b");
  });
});
