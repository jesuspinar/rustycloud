import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthContext";
import "./index.css";
import { appearance } from "./lib/appearance";

// theme-init.js already applied the appearance before the first paint; from here on the app
// follows device changes and other tabs (feature 003, contract C5).
appearance.start();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
