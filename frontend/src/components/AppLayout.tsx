import { Cloud, FolderOpen, Link2, LogOut, Settings, Shield, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useAuth } from "@/auth/AuthContext";
import { ConflictPrompt } from "@/components/offline/ConflictPrompt";
import { OfflineAnnouncer } from "@/components/offline/OfflineAnnouncer";
import { PendingSheet } from "@/components/offline/PendingSheet";
import { SignOutDialog } from "@/components/offline/SignOutDialog";
import { usePendingSaves } from "@/offline/hooks";
import { UsageMeter } from "@/components/UsageMeter";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useBackToClose } from "@/hooks/use-back-to-close";

/**
 * A menu entry. On a narrow screen, choosing it closes the menu sheet (FR-011). It navigates
 * with `replace`, so the new page takes the sheet's history entry; choosing the current page
 * only closes the sheet (research R6, R7). Wide screens are unchanged (FR-013).
 */
function NavItem({ to, icon, children }: { to: string; icon: ReactNode; children: ReactNode }) {
  const location = useLocation();
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const active = location.pathname === to || location.pathname.startsWith(`${to}/`);
  const current = location.pathname === to;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active}>
        <NavLink
          to={to}
          replace={isMobile && openMobile ? true : undefined}
          onClick={(e) => {
            if (!isMobile) return;
            if (current) e.preventDefault();
            setOpenMobile(false);
          }}
        >
          {icon}
          <span>{children}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Lets back close the menu sheet on a narrow screen (FR-012, data-model.md "Side menu open (narrow)"). */
function SheetBackButton() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  useBackToClose(isMobile && openMobile, () => setOpenMobile(false));
  return null;
}

/** Sidebar navigation around every signed-in page. */
export function AppLayout() {
  const { me, signOut } = useAuth();
  const navigate = useNavigate();
  const pending = usePendingSaves();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  async function doSignOut() {
    setConfirmSignOut(false);
    const { deferred } = await signOut();
    navigate("/login", { state: deferred ? { signedOutOffline: true } : undefined });
  }
  return (
    <TooltipProvider>
      {/* Exactly one viewport tall: page content scrolls inside, so file lists get a bounded
          scroll box and stay virtualized (a minimum height let them grow to full length). */}
      <SidebarProvider className="h-svh">
        <SheetBackButton />
        <Sidebar>
          <SidebarHeader>
            <div className="flex items-center gap-2 px-2 py-1.5 font-semibold">
              <Cloud className="size-5" aria-hidden />
              rustycloud
            </div>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu>
                  <NavItem to="/files" icon={<FolderOpen />}>Files</NavItem>
                  <NavItem to="/shared" icon={<Link2 />}>Shared links</NavItem>
                  <NavItem to="/trash" icon={<Trash2 />}>Trash</NavItem>
                  <NavItem to="/settings" icon={<Settings />}>Settings</NavItem>
                  {me?.role === "admin" && <NavItem to="/admin" icon={<Shield />}>Users</NavItem>}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>
            <UsageMeter />
            <div className="flex items-center justify-between gap-2 px-2 text-sm">
              <span className="truncate text-muted-foreground" title={me?.username}>
                {me?.username}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  // Changes not uploaded yet would be removed: ask first (spec 007 FR-020).
                  if (pending.length > 0) setConfirmSignOut(true);
                  else void doSignOut();
                }}
              >
                <LogOut aria-hidden /> Sign out
              </Button>
            </div>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-h-0">
          <header className="flex h-12 items-center gap-2 border-b px-3">
            <SidebarTrigger />
            <PendingSheet open={sheetOpen} onOpenChange={setSheetOpen} />
          </header>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
            <Outlet />
          </div>
          <ConflictPrompt onReview={() => setSheetOpen(true)} />
          <OfflineAnnouncer />
          {/* Part of the main bundle: signing out with changes not uploaded (spec 007 FR-020)
              happens mostly offline, when a tab with no service worker could not download it. */}
          {confirmSignOut && <SignOutDialog pending={pending} onCancel={() => setConfirmSignOut(false)} onConfirm={() => void doSignOut()} />}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
