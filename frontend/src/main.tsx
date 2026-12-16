import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { AppFailed, LoadBoundary } from "./components/LoadBoundary";
import { AuthProvider } from "./auth/AuthContext";
import { OfflineProvider } from "./offline/OfflineContext";
import { registerShellWorker } from "./sw/register";
import "./index.css";
import { appearance } from "./lib/appearance";

// theme-init.js already applied the appearance before the first paint; from here on the app
// follows device changes and other tabs (feature 003, contract C5).
appearance.start();

// Keeps the interface available offline where the browser allows it (spec 007 Story 4).
registerShellWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Any error while rendering shows a way back instead of an empty page. */}
    <LoadBoundary fallback={() => <AppFailed />}>
      <BrowserRouter>
        <AuthProvider>
          <OfflineProvider>
            <App />
          </OfflineProvider>
        </AuthProvider>
      </BrowserRouter>
    </LoadBoundary>
  </StrictMode>,
);
