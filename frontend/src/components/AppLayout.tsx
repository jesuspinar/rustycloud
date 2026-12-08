import { Cloud, FolderOpen, LogOut, Settings, Shield, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useAuth } from "@/auth/AuthContext";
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
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";

function NavItem({ to, icon, children }: { to: string; icon: ReactNode; children: ReactNode }) {
  const location = useLocation();
  const active = location.pathname === to || location.pathname.startsWith(`${to}/`);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active}>
        <NavLink to={to}>
          {icon}
          <span>{children}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Sidebar navigation around every signed-in page. */
export function AppLayout() {
  const { me, signOut } = useAuth();
  const navigate = useNavigate();
  return (
    <TooltipProvider>
      <SidebarProvider>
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
                onClick={async () => {
                  await signOut();
                  navigate("/login");
                }}
              >
                <LogOut aria-hidden /> Sign out
              </Button>
            </div>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset>
          <header className="flex h-12 items-center gap-2 border-b px-3">
            <SidebarTrigger />
          </header>
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
