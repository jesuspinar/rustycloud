import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { resetChannel } from "@/offline/channel";
import { resetConnection } from "@/offline/connection";
import { closeDb } from "@/offline/db";
import { resetEnv } from "@/offline/env";
import { installBlobUrls, resetAppearanceDom } from "./helpers";

beforeEach(() => {
  installBlobUrls();
});

afterEach(() => {
  cleanup();
  resetAppearanceDom();
  // Offline state lives in modules (spec 007): no test may inherit another's connection state,
  // storage or channel subscribers.
  resetConnection();
  resetChannel();
  closeDb();
  resetEnv();
});
