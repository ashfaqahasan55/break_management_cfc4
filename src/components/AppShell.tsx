"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, ClipboardList, Users, Clock, CalendarClock, BarChart3, Settings, Droplets } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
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
  { label: "Break Planner", href: "/planner", icon: CalendarClock },
  { label: "Staff", href: "/staff", icon: Users },
  { label: "Reports", href: "/reports", icon: BarChart3 },
  { label: "Settings", href: "/settings", icon: Settings },
];

export function AppShell({
  managerName,
  children,
}: {
  managerName: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  useEffect(() => {
    setPendingHref(null);
  }, [pathname]);

  async function handleSignOut() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace("/login");
  }

  return (
    <div className="min-h-screen flex flex-col">
      <OfflineBanner />
      <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        {isPending && (
          <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-slate-200">
            <div className="h-full w-1/2 animate-pulse bg-slate-900" />
          </div>
        )}
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
              BP
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-slate-900">Break Planner</div>
              <div className="truncate text-xs text-slate-500">Night Shift · Europe/London</div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline-block rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
              {managerName}
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        </div>

        <nav
          aria-label="Primary"
          className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const currentHref = pendingHref ?? pathname;
            const isActive = currentHref === item.href || currentHref.startsWith(`${item.href}/`);
            if (item.stage) {
              return (
                <span
                  key={item.href}
                  title={`Available in Stage ${item.stage}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-400 cursor-not-allowed select-none"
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
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  if (pathname === item.href) return;
                  e.preventDefault();
                  setPendingHref(item.href);
                  startTransition(() => {
                    router.push(item.href);
                  });
                }}
                className={`inline-flex shrink-0 min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                  isActive
                    ? "bg-slate-900 text-white shadow-sm"
                    : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </header>

      <main className="print-container mx-auto w-full max-w-7xl flex-1 px-4 py-6">
        {children}
      </main>
    </div>
  );
}
