"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  CalendarClock,
  ChevronDown,
  ClipboardList,
  Clock,
  Droplets,
  LayoutGrid,
  Loader2,
  LogOut,
  Settings,
  ShieldCheck,
  Snowflake,
  Sun,
  UserRound,
  Users,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { LONDON_TIME_ZONE } from "@/lib/london-time";
import { ChamberThemeProvider, useActiveChamber } from "./ChamberThemeProvider";
import { OfflineBanner } from "./OfflineBanner";

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  stage?: number;
}

const NAV_ITEMS: NavItem[] = [
  { label: "Live", href: "/live", icon: Clock },
  { label: "Toilet", href: "/toilet", icon: Droplets },
  { label: "Shift Setup", href: "/setup", icon: ClipboardList },
  { label: "Stations", href: "/stations", icon: LayoutGrid },
  { label: "Break Planner", href: "/planner", icon: CalendarClock },
  { label: "Staff", href: "/staff", icon: Users },
  { label: "Reports", href: "/reports", icon: BarChart3 },
  { label: "Settings", href: "/settings", icon: Settings },
];

function getInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return "M";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    const word = parts[0].split("@")[0] ?? parts[0];
    return word.slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

function formatLiveLondonClock(now: Date): { time: string; zone: string } {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  });
  const parts = formatter.formatToParts(now);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "--";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "--";
  const zone = parts.find((p) => p.type === "timeZoneName")?.value ?? "UK";
  return { time: `${hour}:${minute}`, zone };
}

export function AppShell(props: {
  managerName: string;
  managerEmail?: string;
  canManageSettings?: boolean;
  children: React.ReactNode;
}) {
  return (
    <ChamberThemeProvider>
      <AppShellInner {...props} />
    </ChamberThemeProvider>
  );
}

function AppShellInner({
  managerName,
  managerEmail = "",
  canManageSettings = false,
  children,
}: {
  managerName: string;
  managerEmail?: string;
  canManageSettings?: boolean;
  children: React.ReactNode;
}) {
  const { chamberName, theme: chamberTheme } = useActiveChamber();
  const visibleNavItems = NAV_ITEMS.filter(
    (item) => item.href !== "/settings" || canManageSettings
  );
  const pathname = usePathname();
  const router = useRouter();
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [clock, setClock] = useState<{ time: string; zone: string } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isNavigating = pendingHref !== null && pendingHref !== pathname;

  const initials = getInitials(managerName);
  const roleLabel = canManageSettings ? "Admin" : "Manager";

  useEffect(() => {
    setPendingHref(null);
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    const updateClock = () => setClock(formatLiveLondonClock(new Date()));
    updateClock();
    const id = setInterval(updateClock, 15_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  async function handleSignOut() {
    setMenuOpen(false);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace("/login");
  }

  function renderNavItems(compact: boolean) {
    return visibleNavItems.map((item) => {
      const Icon = item.icon;
      const currentHref = pendingHref ?? pathname;
      const isActive = currentHref === item.href || currentHref.startsWith(`${item.href}/`);
      const isItemPending = pendingHref === item.href && pathname !== item.href;
      if (item.stage) {
        return (
          <span
            key={item.href}
            title={`Available in Stage ${item.stage}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 cursor-not-allowed select-none"
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{item.label}</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
              S{item.stage}
            </span>
          </span>
        );
      }
      return (
        <Link
          key={item.href}
          href={item.href}
          prefetch={true}
          aria-current={isActive ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            if (pathname === item.href) return;
            // Let <Link> navigate natively so Next.js immediately swaps to loading.tsx
            // instead of freezing the old page inside startTransition.
            setPendingHref(item.href);
          }}
          className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg text-xs font-semibold transition-all duration-100 active:scale-[0.96] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 ${
            compact ? "min-h-[34px] px-2.5 py-1.5" : "min-h-[36px] px-3 py-1.5"
          } ${isActive ? chamberTheme.navActive : chamberTheme.navInactive}`}
        >
          {isItemPending ? (
            <Loader2
              className={`h-3.5 w-3.5 animate-spin ${chamberTheme.navActiveIcon}`}
              aria-hidden="true"
            />
          ) : (
            <Icon
              className={`h-3.5 w-3.5 ${isActive ? chamberTheme.navActiveIcon : "text-slate-400"}`}
            />
          )}
          <span>{item.label}</span>
          {isActive && (
            <span
              aria-hidden="true"
              className={`absolute inset-x-2 -bottom-[11px] hidden h-0.5 rounded-full lg:block transition-colors ${chamberTheme.navIndicator}`}
            />
          )}
        </Link>
      );
    });
  }

  return (
    <div className={`min-h-screen flex flex-col transition-colors duration-200 ${chamberTheme.pageBg}`}>
      <OfflineBanner />
      <header
        className={`no-print sticky top-0 z-30 border-b shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors duration-200 ${chamberTheme.headerSurface}`}
      >
        {/* Unmistakable top chamber color strip */}
        {(chamberTheme.isChill || chamberTheme.isAmbient) && (
          <div
            aria-hidden="true"
            className={`h-1 w-full transition-colors duration-200 ${chamberTheme.headerStrip}`}
          />
        )}
        {isNavigating && (
          <div
            role="progressbar"
            aria-label="Loading page"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-40 h-1 overflow-hidden bg-slate-200/70"
          >
            <div
              className={`h-full w-1/2 animate-nav-progress will-change-transform ${
                chamberTheme.isChill
                  ? "bg-sky-600"
                  : chamberTheme.isAmbient
                    ? "bg-orange-500"
                    : "bg-slate-900"
              }`}
            />
          </div>
        )}
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-2">
          <div className="flex items-center gap-5 min-w-0">
            <Link
              href="/live"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                if (pathname === "/live") return;
                setPendingHref("/live");
              }}
              className="flex shrink-0 items-center gap-2.5 rounded-lg transition-transform active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
            >
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold tracking-tight text-white shadow-xs transition-colors duration-200 ${
                  chamberTheme.isChill
                    ? "bg-sky-600"
                    : chamberTheme.isAmbient
                      ? "bg-orange-500"
                      : "bg-slate-900"
                }`}
              >
                {chamberTheme.isChill ? (
                  <Snowflake className="h-4 w-4" />
                ) : chamberTheme.isAmbient ? (
                  <Sun className="h-4 w-4" />
                ) : (
                  "BP"
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold leading-tight text-slate-900">
                  Break Planner
                </div>
                <div className="truncate text-[11px] font-medium leading-tight text-slate-500">
                  CFC4 · Night Shift
                </div>
              </div>
            </Link>

            <nav aria-label="Primary" className="hidden lg:flex items-center gap-0.5">
              {renderNavItems(true)}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {chamberName && (chamberTheme.isChill || chamberTheme.isAmbient) && (
              <div
                aria-label={`Active chamber: ${chamberName}`}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide shadow-xs ${chamberTheme.badge}`}
              >
                {chamberTheme.isChill ? (
                  <Snowflake className="h-3.5 w-3.5" />
                ) : (
                  <Sun className="h-3.5 w-3.5" />
                )}
                <span>{chamberName}</span>
              </div>
            )}

            {clock && (
              <div
                title="Current London time (Europe/London)"
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700"
              >
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {clock.time}
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  {clock.zone}
                </span>
              </div>
            )}

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-200 bg-white pl-1.5 pr-2.5 py-1 text-left transition-colors hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
              >
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 text-[11px] font-bold tracking-tight text-white"
                >
                  {initials}
                </span>
                <span className="hidden sm:flex flex-col leading-tight min-w-0 max-w-[140px]">
                  <span className="truncate text-xs font-semibold text-slate-900">
                    {managerName}
                  </span>
                  <span className="truncate text-[10px] font-medium text-slate-500">
                    {roleLabel}
                  </span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    menuOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="Account menu"
                  className="absolute right-0 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg ring-1 ring-slate-900/5"
                >
                  <div className="border-b border-slate-100 px-3 py-2.5 mb-1">
                    <div className="flex items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white"
                      >
                        {initials}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-900">
                          {managerName}
                        </div>
                        {managerEmail && (
                          <div className="truncate text-[11px] text-slate-500">{managerEmail}</div>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                      {canManageSettings ? (
                        <ShieldCheck className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <UserRound className="h-3 w-3 text-slate-500" />
                      )}
                      <span>{roleLabel}</span>
                    </div>
                  </div>

                  {canManageSettings && (
                    <Link
                      href="/settings"
                      role="menuitem"
                      onClick={(e) => {
                        setMenuOpen(false);
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        if (pathname === "/settings") return;
                        setPendingHref("/settings");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Settings className="h-3.5 w-3.5 text-slate-400" />
                      <span>Settings</span>
                    </Link>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleSignOut}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <nav
          aria-label="Primary mobile"
          className="mx-auto flex max-w-7xl gap-1 overflow-x-auto border-t border-slate-100 px-4 py-1.5 lg:hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {renderNavItems(false)}
        </nav>
      </header>

      <main className="print-container mx-auto w-full max-w-7xl flex-1 px-4 py-5">
        {children}
      </main>
    </div>
  );
}
