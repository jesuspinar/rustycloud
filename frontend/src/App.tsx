import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { useAuth } from "@/auth/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { OnlineOnly } from "@/components/offline/OnlineOnly";
import { Admin } from "@/pages/Admin";
import { Files } from "@/pages/Files";
import { Login } from "@/pages/Login";
import { NotFound } from "@/pages/NotFound";
import { Settings } from "@/pages/Settings";
import { SharedLinks } from "@/pages/SharedLinks";
import { Setup } from "@/pages/Setup";
import { Trash } from "@/pages/Trash";

function Loading() {
  return <div className="p-8 text-sm text-muted-foreground">Loading…</div>;
}

/**
 * Pages that need a session: sends visitors to setup or sign-in instead. The full address,
 * query included, is kept so signing in returns to it (e.g. `?view=` of the viewer, spec 004).
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading") return <Loading />;
  if (status === "setup") return <Navigate to="/setup" replace />;
  if (status === "signed-out") return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (me?.role !== "admin") return <NotFound />;
  return children;
}

export function App() {
  return (
    <Routes>
      <Route path="/setup" element={<Setup />} />
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route path="/" element={<Navigate to="/files" replace />} />
        <Route path="/files/*" element={<Files />} />
        <Route
          path="/shared"
          element={
            <OnlineOnly>
              <SharedLinks />
            </OnlineOnly>
          }
        />
        <Route
          path="/trash"
          element={
            <OnlineOnly>
              <Trash />
            </OnlineOnly>
          }
        />
        <Route
          path="/settings"
          element={
            <OnlineOnly>
              <Settings />
            </OnlineOnly>
          }
        />
        <Route
          path="/admin"
          element={
            <RequireAdmin>
              <OnlineOnly>
                <Admin />
              </OnlineOnly>
            </RequireAdmin>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
