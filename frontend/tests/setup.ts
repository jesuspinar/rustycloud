import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { installBlobUrls, resetAppearanceDom } from "./helpers";

beforeEach(() => {
  installBlobUrls();
});

afterEach(() => {
  cleanup();
  resetAppearanceDom();
});
