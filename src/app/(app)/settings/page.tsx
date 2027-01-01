import { Suspense } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { SettingsClient } from "@/components/SettingsClient";
import { SettingsSkeleton } from "@/components/PageSkeletons";
import type { AdminManagerRow } from "@/components/ManagersAdminPanel";
import type { Chamber } from "@/lib/types";

async function SettingsContent() {
  const supabase = await createClient();

  const { data: canManageSettings } = await supabase.rpc("has_any_chamber_permission", {
    p_permission: "manage_settings",
  });

  if (!canManageSettings) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-800">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-bold text-slate-900">Settings restricted</h1>
          <p className="mt-2 text-sm text-slate-600">
            Only authorised administrators with the{" "}
            <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">
              manage_settings
            </code>{" "}
            permission can view or change app settings, manager access, and audit logs.
          </p>
          <Link
            href="/live"
            className="mt-5 inline-flex min-h-[42px] items-center justify-center rounded-lg bg-slate-900 px-5 text-sm font-semibold text-white transition hover:bg-slate-800"
          >
            Back to Live Board
          </Link>
        </div>
      </div>
    );
  }

  // Audit log events (up to 500 rows) are lazy-loaded client-side only when the
  // user opens the Audit Log tab so Settings renders much faster.
  const [{ data: settingsRows }, { data: chambers }, { data: managers }] = await Promise.all([
    supabase
      .from("settings")
      .select("*")
      .is("chamber_id", null)
      .order("key"),
    supabase.from("chambers").select("id, name, created_at").order("name"),
    supabase.rpc("list_managers_admin"),
  ]);

  const chamberNameById: Record<string, string> = {};
  for (const c of (chambers ?? []) as Chamber[]) {
    chamberNameById[c.id] = c.name;
  }

  return (
    <SettingsClient
      initialSettings={settingsRows ?? []}
      chambers={(chambers ?? []) as Chamber[]}
      initialManagers={Array.isArray(managers) ? (managers as AdminManagerRow[]) : []}
      chamberNameById={chamberNameById}
    />
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <SettingsContent />
    </Suspense>
  );
}
