import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { SettingsClient } from "@/components/SettingsClient";
import type { AdminManagerRow } from "@/components/ManagersAdminPanel";
import type { AuditEventRow } from "@/components/AuditLogPanel";
import type { Chamber } from "@/lib/types";

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export default async function SettingsPage() {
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

  const [
    { data: settingsRows },
    { data: chambers },
    { data: managers },
    { data: rawEvents },
    { data: managerNames },
  ] = await Promise.all([
    supabase
      .from("settings")
      .select("*")
      .is("chamber_id", null)
      .order("key"),
    supabase.from("chambers").select("id, name, created_at").order("name"),
    supabase.rpc("list_managers_admin"),
    supabase
      .from("events")
      .select("id, shift_member_id, manager_id, type, old, new, reason, created_at, request_id")
      .order("created_at", { ascending: false })
      .limit(500),
    supabase.from("managers").select("id, display_name"),
  ]);

  const chamberNameById: Record<string, string> = {};
  for (const c of (chambers ?? []) as Chamber[]) {
    chamberNameById[c.id] = c.name;
  }

  const managerNameById: Record<string, string> = {};
  for (const m of (managerNames ?? []) as { id: string; display_name: string }[]) {
    managerNameById[m.id] = m.display_name;
  }

  // Resolve staff names for events referencing a shift_member_id
  const memberIds = Array.from(
    new Set(
      (rawEvents ?? [])
        .map((e) => e.shift_member_id as string | null)
        .filter((id): id is string => Boolean(id))
    )
  );

  const memberInfoById = new Map<string, { employeeId: string; chamberId: string }>();
  for (const chunk of chunkArray(memberIds, 100)) {
    const { data: memberRows } = await supabase
      .from("shift_members")
      .select("id, employee_id, chamber_id")
      .in("id", chunk);
    for (const m of (memberRows ?? []) as {
      id: string;
      employee_id: string;
      chamber_id: string;
    }[]) {
      memberInfoById.set(m.id, { employeeId: m.employee_id, chamberId: m.chamber_id });
    }
  }

  const employeeIds = Array.from(
    new Set(Array.from(memberInfoById.values()).map((m) => m.employeeId))
  );
  const employeeById = new Map<string, { username: string; display_name: string | null }>();
  for (const chunk of chunkArray(employeeIds, 100)) {
    const { data: empRows } = await supabase
      .from("employees")
      .select("id, username, display_name")
      .in("id", chunk);
    for (const e of (empRows ?? []) as {
      id: string;
      username: string;
      display_name: string | null;
    }[]) {
      employeeById.set(e.id, { username: e.username, display_name: e.display_name });
    }
  }

  const initialEvents: AuditEventRow[] = (rawEvents ?? []).map((e) => {
    const mInfo = e.shift_member_id ? memberInfoById.get(e.shift_member_id) : undefined;
    const emp = mInfo ? employeeById.get(mInfo.employeeId) : undefined;
    return {
      id: e.id as string,
      type: e.type as string,
      reason: (e.reason as string | null) ?? null,
      created_at: e.created_at as string,
      request_id: e.request_id as string,
      old: e.old ?? null,
      new: e.new ?? null,
      manager_id: (e.manager_id as string | null) ?? null,
      manager_name: e.manager_id ? managerNameById[e.manager_id as string] ?? "Manager" : null,
      staff_username: emp?.username ?? null,
      staff_display_name: emp?.display_name ?? null,
      chamber_name: mInfo ? chamberNameById[mInfo.chamberId] ?? null : null,
    };
  });

  return (
    <SettingsClient
      initialSettings={settingsRows ?? []}
      chambers={(chambers ?? []) as Chamber[]}
      initialManagers={Array.isArray(managers) ? (managers as AdminManagerRow[]) : []}
      initialEvents={initialEvents}
      chamberNameById={chamberNameById}
    />
  );
}
