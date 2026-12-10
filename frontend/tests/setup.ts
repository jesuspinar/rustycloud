import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { resetAppearanceDom } from "./helpers";

afterEach(() => {
  cleanup();
  resetAppearanceDom();
});
