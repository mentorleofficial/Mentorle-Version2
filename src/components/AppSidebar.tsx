import { useEffect, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useBranding } from "@/contexts/BrandingContext";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import {
  Inbox,
  Mic,
  Library,
  Package,
  Radio,
  LayoutDashboard,
  Users,
  Settings,
  ClipboardList,
  ClipboardCheck,
  User,
  Calendar,
  BookOpen,
  LogOut,
  UsersRound,
  Star,
  ShieldCheck,
  Trophy,
  ExternalLink,
  Tag,
  CalendarDays,
  MessageCircle,
  Sparkles,
  Wallet,
  Coins,
  type LucideIcon,
  Undo2,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";


// `href`: an outside page, opened in a new tab.
type NavItem = { title: string; icon: LucideIcon; path: string; badge?: number; href?: string };
const AppSidebar = () => {
  const { profile, signOut, isApproved } = useAuth();
  const branding = useBranding();
  const navigate = useNavigate();
  const location = useLocation();
  const role = profile?.role;
  const [pendingApps, setPendingApps] = useState(0);
  const [pendingRefunds, setPendingRefunds] = useState(0);

  useEffect(() => {
    if (role !== "admin") return;
    supabase
      .from("mentor_applications")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending")
      .then(({ count }) => setPendingApps(count || 0));
    // refund_requests was added after the generated types.
    (supabase as unknown as SupabaseClient)
      .from("refund_requests")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending")
      .then(({ count }) => setPendingRefunds(count || 0));
  }, [role, location.pathname]);

  const adminItems: NavItem[] = [
    { title: "Dashboard", icon: LayoutDashboard, path: "/dashboard" },
    { title: "Users", icon: Users, path: "/admin/users" },
    { title: "Applications", icon: ClipboardCheck, path: "/admin/applications", badge: pendingApps },
    { title: "Mentorship Listings", icon: Tag, path: "/admin/offerings" },
    { title: "Sessions", icon: BookOpen, path: "/admin/sessions" },
    { title: "Memberships", icon: Sparkles, path: "/admin/memberships" },
    { title: "Withdrawals", icon: Wallet, path: "/admin/withdrawals" },
    { title: "Refunds", icon: Undo2, path: "/admin/refunds", badge: pendingRefunds },
    { title: "Mentor Earnings", icon: Coins, path: "/admin/mentor-earnings" },
    { title: "Events", icon: CalendarDays, path: "/admin/events" },
    { title: "Event mode", icon: Radio, path: "/admin/event-mode" },
    { title: "Speaker requests", icon: Mic, path: "/admin/speaker-requests" },
    { title: "Messages", icon: Inbox, path: "/admin/messages" },
    { title: "Books", icon: Library, path: "/admin/books" },
    { title: "Book orders", icon: Package, path: "/admin/book-orders" },
    { title: "Feedback", icon: Star, path: "/admin/feedback" },
    { title: "Platform Feedback", icon: MessageCircle, path: "/admin/general-feedback" },
    { title: "Leaderboard", icon: Trophy, path: "/mentor/leaderboard" },
    { title: "Settings", icon: Settings, path: "/admin/settings" },
    { title: "Privacy Requests", icon: ShieldCheck, path: "/admin/privacy-requests" },
    { title: "Audit Logs", icon: ClipboardList, path: "/admin/audit-logs" },
  ];

  const mentorItems: NavItem[] = [
    { title: "Dashboard", icon: LayoutDashboard, path: "/dashboard" },
    { title: "My Profile", icon: User, path: "/mentor/profile" },
    { title: "Offerings", icon: Tag, path: "/mentor/offerings" },
    { title: "Availability", icon: Calendar, path: "/mentor/availability" },
    { title: "Events", icon: CalendarDays, path: "/mentor/events" },
    { title: "My Mentees", icon: UsersRound, path: "/mentor/mentees" },
    { title: "Bookings", icon: BookOpen, path: "/mentor/sessions" },
    { title: "Earnings", icon: Wallet, path: "/mentor/earnings" },
    { title: "My Feedback", icon: MessageCircle, path: "/feedback" },
    ...(branding.leaderboard_enabled
      ? [{ title: "Leaderboard", icon: Trophy, path: "/mentor/leaderboard" }]
      : []),
    ...(branding.mentor_community_url
      ? [{ title: "Mentor Community", icon: ExternalLink, path: "__community__", href: branding.mentor_community_url }]
      : []),
  ];

  const items: NavItem[] = role === "admin" ? adminItems : role === "mentor" ? mentorItems : [];
  const initials = profile?.full_name?.split(" ").map((n) => n[0]).join("").toUpperCase() || "?";

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="border-b border-sidebar-border p-4 group-data-[collapsible=icon]:p-2">
        <div className="flex items-center gap-3 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0">
          {branding.logo_url ? (
            <img src={branding.logo_url} alt={branding.app_name} className="h-8 w-8 rounded shrink-0" />
          ) : (
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-sidebar-primary text-sidebar-primary-foreground font-bold text-sm">
              M
            </div>
          )}
          <span className="font-semibold text-sidebar-foreground text-sm truncate group-data-[collapsible=icon]:hidden">
            {branding.app_name}
          </span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel className="text-xs uppercase tracking-wider">Navigation</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => {
                const Icon = item.icon;
                const content = (
                  <>
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="flex-1 truncate">{item.title}</span>
                    {item.badge ? (
                      <Badge
                        variant="secondary"
                        className="h-5 min-w-5 px-1.5 text-xs group-data-[collapsible=icon]:hidden"
                      >
                        {item.badge}
                      </Badge>
                    ) : null}
                    {item.badge ? (
                      <span
                        aria-hidden
                        className="hidden group-data-[collapsible=icon]:block absolute top-1 right-1 h-2 w-2 rounded-full bg-sidebar-primary ring-2 ring-sidebar"
                      />
                    ) : null}
                  </>
                );
                return (
                  <SidebarMenuItem key={item.path}>
                    {/* Real links, so items open in a new tab (Ctrl/Cmd-click, middle-click, right-click menu) like
                        any web page; a plain click still switches pages inside the app. */}
                    <SidebarMenuButton
                      asChild
                      isActive={location.pathname === item.path}
                      tooltip={
                        item.badge ? `${item.title} (${item.badge})` : item.title
                      }
                      className="gap-3 transition-all duration-200"
                    >
                      {item.href ? (
                        <a href={item.href} target="_blank" rel="noopener noreferrer">{content}</a>
                      ) : (
                        <Link to={item.path}>{content}</Link>
                      )}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border p-4 group-data-[collapsible=icon]:p-2">
        <div className="flex items-center gap-3 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-2">
          <Avatar className="h-8 w-8 shrink-0">
            <AvatarImage src={profile?.avatar_url || undefined} />
            <AvatarFallback className="text-xs bg-sidebar-accent text-sidebar-accent-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0 group-data-[collapsible=icon]:hidden">
            <p className="text-sm font-medium text-sidebar-foreground truncate">{profile?.full_name}</p>
            <p className="text-xs text-sidebar-foreground/60 capitalize">
              {profile?.role}{role === "mentor" && !isApproved ? " · not live" : ""}
            </p>
          </div>
          <button
            onClick={() => signOut().then(() => navigate("/login"))}
            className="text-sidebar-foreground/60 hover:text-sidebar-foreground transition-colors"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
};

export default AppSidebar;
