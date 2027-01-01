"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Mail,
  Shield,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Chamber } from "@/lib/types";

export interface ManagerPermissionEntry {
  chamber_id: string;
  permission: string;
}

export interface AdminManagerRow {
  id: string;
  auth_user_id: string;
  email: string | null;
  display_name: string;
  active: boolean;
  created_at: string;
  is_self: boolean;
  permissions: ManagerPermissionEntry[];
}

const PERMISSION_LABELS: { key: string; label: string; description: string }[] = [
  { key: "view_shift", label: "View shift", description: "See live board, setup, and rosters" },
  { key: "manage_shift", label: "Manage shift", description: "Add/edit staff, scan breaks, stations, toilet" },
  { key: "manage_requirements", label: "Requirements", description: "Edit break planner requirements" },
  { key: "view_reports", label: "View reports", description: "Access reports and audit history" },
  { key: "manage_settings", label: "Settings & Users", description: "Admin: edit settings and manage users" },
];

const FLOOR_MANAGER_PERMS = ["view_shift", "manage_shift", "manage_requirements", "view_reports"];
const ALL_PERMS = [...FLOOR_MANAGER_PERMS, "manage_settings"];
const VIEW_ONLY_PERMS = ["view_shift", "view_reports"];

function permKey(chamberId: string, permission: string) {
  return `${chamberId}::${permission}`;
}

export function ManagersAdminPanel({
  chambers,
  initialManagers,
}: {
  chambers: Chamber[];
  initialManagers: AdminManagerRow[];
}) {
  const supabase = useMemo(() => createClient(), []);
  const [managers, setManagers] = useState<AdminManagerRow[]>(initialManagers);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add manager form state
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newChamberIds, setNewChamberIds] = useState<string[]>(() => chambers.map((c) => c.id));
  const [newRolePreset, setNewRolePreset] = useState<"floor" | "view" | "admin">("floor");
  const [adding, setAdding] = useState(false);

  // Edit manager state
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftPerms, setDraftPerms] = useState<Set<string>>(new Set());

  async function refreshManagers() {
    const { data, error } = await supabase.rpc("list_managers_admin");
    if (error) {
      setBanner({ kind: "err", text: error.message });
      return;
    }
    if (Array.isArray(data)) {
      setManagers(data as AdminManagerRow[]);
    }
  }

  function openEditor(m: AdminManagerRow) {
    if (expandedId === m.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(m.id);
    setDraftName(m.display_name);
    setDraftPerms(new Set(m.permissions.map((p) => permKey(p.chamber_id, p.permission))));
    setBanner(null);
  }

  function toggleDraftPerm(chamberId: string, permission: string, isSelf: boolean) {
    if (isSelf && permission === "manage_settings") {
      // Ensure you always keep at least one manage_settings entry for yourself.
      const existingSettingsCount = Array.from(draftPerms).filter((k) =>
        k.endsWith("::manage_settings")
      ).length;
      const target = permKey(chamberId, permission);
      if (draftPerms.has(target) && existingSettingsCount <= 1) {
        return;
      }
    }

    setDraftPerms((prev) => {
      const next = new Set(prev);
      const key = permKey(chamberId, permission);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function applyPresetToDraft(perms: string[], targetChambers: Chamber[]) {
    setDraftPerms((prev) => {
      const next = new Set<string>();
      for (const c of targetChambers) {
        for (const p of perms) {
          next.add(permKey(c.id, p));
        }
      }
      // Preserve self manage_settings if the current user is editing themselves.
      const current = managers.find((m) => m.id === expandedId);
      if (current?.is_self && !Array.from(next).some((k) => k.endsWith("::manage_settings"))) {
        for (const k of prev) {
          if (k.endsWith("::manage_settings")) {
            next.add(k);
            break;
          }
        }
      }
      return next;
    });
  }

  function buildNewChamberPermissions() {
    const perms =
      newRolePreset === "admin"
        ? ALL_PERMS
        : newRolePreset === "view"
          ? VIEW_ONLY_PERMS
          : FLOOR_MANAGER_PERMS;

    return newChamberIds.flatMap((chamber_id) =>
      perms.map((permission) => ({ chamber_id, permission }))
    );
  }

  async function handleInviteManager(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);

    if (newChamberIds.length === 0) {
      setBanner({ kind: "err", text: "Select at least one chamber for this manager." });
      return;
    }

    setAdding(true);
    try {
      const res = await fetch("/api/admin/invite-manager", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: newEmail.trim(),
          displayName: newName.trim(),
          chamberPermissions: buildNewChamberPermissions(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setBanner({ kind: "err", text: json.error ?? "Failed to send invite email." });
        return;
      }
      setBanner({
        kind: "ok",
        text: json.message ?? `Invite sent to ${newEmail.trim()}.`,
      });
      setNewEmail("");
      setNewName("");
      setNewRolePreset("floor");
      await refreshManagers();
    } finally {
      setAdding(false);
    }
  }

  async function handleLinkExistingOnly() {
    setBanner(null);

    if (!newEmail.trim() || !newName.trim()) {
      setBanner({ kind: "err", text: "Enter both email and display name first." });
      return;
    }

    if (newChamberIds.length === 0) {
      setBanner({ kind: "err", text: "Select at least one chamber for this manager." });
      return;
    }

    setAdding(true);
    try {
      const { error } = await supabase.rpc("upsert_manager_by_email", {
        p_email: newEmail.trim(),
        p_display_name: newName.trim(),
        p_chamber_permissions: buildNewChamberPermissions(),
      });
      if (error) {
        setBanner({ kind: "err", text: error.message });
        return;
      }
      setBanner({
        kind: "ok",
        text: `Linked ${newName.trim()} (${newEmail.trim()}) successfully.`,
      });
      setNewEmail("");
      setNewName("");
      setNewRolePreset("floor");
      await refreshManagers();
    } finally {
      setAdding(false);
    }
  }

  async function handleToggleActive(m: AdminManagerRow) {
    setBanner(null);
    setBusyId(m.id);
    try {
      const { error } = await supabase.rpc("set_manager_active", {
        p_manager_id: m.id,
        p_active: !m.active,
      });
      if (error) {
        setBanner({ kind: "err", text: error.message });
        return;
      }
      setBanner({
        kind: "ok",
        text: !m.active
          ? `Reactivated ${m.display_name}.`
          : `Deactivated ${m.display_name}. They can no longer access the floor tools.`,
      });
      await refreshManagers();
    } finally {
      setBusyId(null);
    }
  }

  async function handleSavePermissions(m: AdminManagerRow) {
    setBanner(null);
    setBusyId(m.id);
    try {
      const payload = Array.from(draftPerms).map((k) => {
        const [chamber_id, permission] = k.split("::");
        return { chamber_id, permission };
      });
      const { error } = await supabase.rpc("set_manager_permissions", {
        p_manager_id: m.id,
        p_display_name: draftName.trim() || m.display_name,
        p_chamber_permissions: payload,
      });
      if (error) {
        setBanner({ kind: "err", text: error.message });
        return;
      }
      setBanner({ kind: "ok", text: `Saved permissions for ${draftName.trim() || m.display_name}.` });
      setExpandedId(null);
      await refreshManagers();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-slate-800" />
            <h2 className="text-base font-bold text-slate-900">Managers &amp; Permissions</h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Admin only. Floor staff do <strong>not</strong> need accounts — they use{" "}
            <span className="font-mono">/my-break</span>. Only managers with{" "}
            <span className="font-mono">Settings &amp; Users</span> can see or change this page.
          </p>
        </div>
      </div>

      {banner && (
        <div
          role="alert"
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-medium ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-red-200 bg-red-50 text-red-900"
          }`}
        >
          {banner.kind === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Invite / Link Manager Form */}
      <form
        onSubmit={handleInviteManager}
        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
      >
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700">
          <UserPlus className="h-4 w-4" />
          <span>Invite a manager</span>
        </div>
        <p className="text-xs text-slate-500">
          Enter their email and role, then click <strong>Send invite email</strong>. They&apos;ll
          get a link to create their own password and sign straight in. (If you already created them
          in Supabase Dashboard, click <strong>Link existing only</strong>.)
        </p>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Auth email</span>
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="manager@ocado.com"
              className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Display name</span>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Jane Doe"
              className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-600">Role preset</span>
            <select
              value={newRolePreset}
              onChange={(e) => setNewRolePreset(e.target.value as "floor" | "view" | "admin")}
              className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="floor">Floor Manager (no Settings access)</option>
              <option value="view">View Only (read shifts &amp; reports)</option>
              <option value="admin">Admin (includes Settings &amp; Users)</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-slate-600">Chambers:</span>
            {chambers.map((c) => {
              const checked = newChamberIds.includes(c.id);
              return (
                <label
                  key={c.id}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setNewChamberIds((prev) =>
                        checked ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                      )
                    }
                    className="h-4 w-4 rounded border-slate-300 text-slate-900"
                  />
                  <span>{c.name}</span>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={adding || chambers.length === 0}
              onClick={handleLinkExistingOnly}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
            >
              <span>Link existing only</span>
            </button>
            <button
              type="submit"
              disabled={adding || chambers.length === 0}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {adding ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Mail className="h-3.5 w-3.5" />
              )}
              <span>{adding ? "Sending…" : "Send invite email"}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Managers list */}
      {managers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
          No managers returned yet. If you haven&apos;t applied the new migration, run{" "}
          <code className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[11px]">
            supabase/migrations/20270101000002_manager_admin_rpcs.sql
          </code>{" "}
          in Supabase SQL Editor, then refresh.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
          {managers.map((m) => {
            const isAdmin = m.permissions.some((p) => p.permission === "manage_settings");
            const isManager = m.permissions.some((p) => p.permission === "manage_shift");
            const isExpanded = expandedId === m.id;
            const chamberNames = Array.from(
              new Set(
                m.permissions
                  .map((p) => chambers.find((c) => c.id === p.chamber_id)?.name)
                  .filter(Boolean)
              )
            );

            return (
              <div key={m.id} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{m.display_name}</span>
                      {m.is_self && (
                        <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                          You
                        </span>
                      )}
                      {isAdmin ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                          <Shield className="h-3 w-3" />
                          Admin
                        </span>
                      ) : isManager ? (
                        <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
                          Floor Manager
                        </span>
                      ) : (
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                          View Only
                        </span>
                      )}
                      {!m.active && (
                        <span className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                          Inactive
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                      <span>{m.email ?? m.auth_user_id}</span>
                      <span>·</span>
                      <span>
                        {chamberNames.length > 0 ? chamberNames.join(", ") : "No chambers assigned"}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === m.id || m.is_self}
                      title={
                        m.is_self
                          ? "You cannot deactivate your own account"
                          : m.active
                            ? "Revoke access without deleting history"
                            : "Restore access"
                      }
                      onClick={() => handleToggleActive(m)}
                      className={`min-h-[34px] rounded-lg border px-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        m.active
                          ? "border-slate-200 bg-white text-slate-700 hover:bg-red-50 hover:border-red-200 hover:text-red-700"
                          : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                      }`}
                    >
                      {m.active ? "Deactivate" : "Reactivate"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditor(m)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <span>Permissions</span>
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-4">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <label className="space-y-1">
                        <span className="text-xs font-semibold text-slate-600">Display name</span>
                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          className="min-h-[38px] w-64 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        />
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => applyPresetToDraft(VIEW_ONLY_PERMS, chambers)}
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          View Only (All)
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPresetToDraft(FLOOR_MANAGER_PERMS, chambers)}
                          className="rounded-md border border-sky-300 bg-sky-50 px-2.5 py-1.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                        >
                          Floor Manager (All)
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPresetToDraft(ALL_PERMS, chambers)}
                          className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                        >
                          Admin (All)
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[460px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-600">
                            <th className="py-2 pr-3 font-semibold">Permission</th>
                            {chambers.map((c) => (
                              <th key={c.id} className="py-2 px-3 text-center font-semibold">
                                {c.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70">
                          {PERMISSION_LABELS.map((perm) => (
                            <tr key={perm.key}>
                              <td className="py-2 pr-3">
                                <div className="font-semibold text-slate-800">{perm.label}</div>
                                <div className="text-[11px] text-slate-500">{perm.description}</div>
                              </td>
                              {chambers.map((c) => {
                                const key = permKey(c.id, perm.key);
                                const checked = draftPerms.has(key);
                                const selfSettingsCount = Array.from(draftPerms).filter((k) =>
                                  k.endsWith("::manage_settings")
                                ).length;
                                const lockSelf =
                                  m.is_self &&
                                  perm.key === "manage_settings" &&
                                  checked &&
                                  selfSettingsCount <= 1;

                                return (
                                  <td key={c.id} className="py-2 px-3 text-center">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={lockSelf}
                                      title={
                                        lockSelf
                                          ? "You must keep manage_settings on at least one chamber"
                                          : `${perm.label} in ${c.name}`
                                      }
                                      onChange={() => toggleDraftPerm(c.id, perm.key, m.is_self)}
                                      className="h-4 w-4 rounded border-slate-300 text-slate-900 disabled:opacity-50"
                                    />
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedId(null)}
                        className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleSavePermissions(m)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        {busyId === m.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Save permissions</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
