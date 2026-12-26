"use client";

import { useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Edit3, Plus, Search, Trash2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Chamber, Employee } from "@/lib/types";

export function StaffProfilesClient({
  initialChambers,
  initialEmployees,
}: {
  initialChambers: Chamber[];
  initialEmployees: Employee[];
}) {
  const supabase = useMemo(() => createClient(), []);
  const [employees, setEmployees] = useState<Employee[]>(initialEmployees);
  const [search, setSearch] = useState("");
  const [chamberFilter, setChamberFilter] = useState<string>("all");
  const [activeFilter, setActiveFilter] = useState<"active" | "inactive" | "all">("active");

  const [editing, setEditing] = useState<Employee | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ emp: Employee; pastCount: number | null } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [homeChamberId, setHomeChamberId] = useState(initialChambers[0]?.id ?? "");
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const chamberMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of initialChambers) map.set(c.id, c.name);
    return map;
  }, [initialChambers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((emp) => {
      if (chamberFilter !== "all" && emp.home_chamber_id !== chamberFilter) return false;
      if (activeFilter === "active" && !emp.active) return false;
      if (activeFilter === "inactive" && emp.active) return false;
      if (!q) return true;
      return (
        emp.username.toLowerCase().includes(q) ||
        (emp.display_name ?? "").toLowerCase().includes(q)
      );
    });
  }, [employees, search, chamberFilter, activeFilter]);

  function openCreate() {
    setEditing(null);
    setUsername("");
    setDisplayName("");
    setHomeChamberId(initialChambers[0]?.id ?? "");
    setActive(true);
    setError(null);
    setShowCreate(true);
  }

  function openEdit(emp: Employee) {
    setShowCreate(false);
    setEditing(emp);
    setUsername(emp.username);
    setDisplayName(emp.display_name ?? "");
    setHomeChamberId(emp.home_chamber_id);
    setActive(emp.active);
    setError(null);
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setError(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!navigator.onLine) {
      setError("You are offline. Cannot save staff profile right now.");
      return;
    }

    const cleanUsername = username.trim().toUpperCase();
    if (!cleanUsername) {
      setError("Username is required.");
      return;
    }

    setSaving(true);
    try {
      const { data, error: rpcError } = await supabase.rpc("upsert_employee", {
        p_username: cleanUsername,
        p_home_chamber_id: homeChamberId,
        p_display_name: displayName.trim() || null,
        p_active: active,
        p_employee_id: editing?.id ?? null,
      });

      if (rpcError) {
        setError(rpcError.message);
        return;
      }

      const saved = data as Employee;
      setEmployees((prev) => {
        const idx = prev.findIndex((p) => p.id === saved.id);
        if (idx === -1) return [...prev, saved].sort((a, b) => a.username.localeCompare(b.username));
        const next = [...prev];
        next[idx] = saved;
        return next.sort((a, b) => a.username.localeCompare(b.username));
      });
      setNotice(editing ? `Updated ${saved.username}.` : `Added ${saved.username}.`);
      closeModal();
    } catch {
      setError("Failed to save profile. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  function requestDelete(emp: Employee) {
    setError(null);
    setNotice(null);
    setDeleteTarget({ emp, pastCount: null });
  }

  async function confirmDelete(deleteHistory = false) {
    if (!deleteTarget) return;
    const emp = deleteTarget.emp;
    setError(null);
    setNotice(null);

    if (!navigator.onLine) {
      setError("You are offline. Cannot delete staff profile right now.");
      setDeleteTarget(null);
      return;
    }

    setDeleting(true);
    try {
      const { data, error: rpcError } = await supabase.rpc("delete_employee", {
        p_employee_id: emp.id,
        p_delete_history: deleteHistory,
      });

      if (rpcError) {
        setError(rpcError.message);
        setDeleteTarget(null);
        return;
      }

      const res = data as { status: string; message?: string; past_count?: number; past_removed?: number };
      if (res.status === "has_history" && !deleteHistory) {
        // Ask for explicit second confirmation before removing past shift history
        setDeleteTarget({ emp, pastCount: res.past_count ?? 1 });
        return;
      }

      if (res.status === "deleted") {
        setEmployees((prev) => prev.filter((p) => p.id !== emp.id));
        setNotice(
          res.past_removed && res.past_removed > 0
            ? `Permanently deleted ${emp.username} and ${res.past_removed} past shift record(s).`
            : `Deleted ${emp.username}.`
        );
      } else {
        setError(res.message ?? "Could not delete staff member.");
      }
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Staff Profiles</h1>
          <p className="text-sm text-slate-600">
            Fictional directory ({employees.length} total). New usernames scanned or pasted on Shift
            Setup are also added here automatically.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreate}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
        >
          <Plus className="h-4 w-4" />
          <span>Add staff member</span>
        </button>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {error && !showCreate && !editing && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search username or display name…"
            className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
        </div>

        <select
          value={chamberFilter}
          onChange={(e) => setChamberFilter(e.target.value)}
          className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-slate-900 focus:outline-none"
        >
          <option value="all">All chambers</option>
          {initialChambers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={activeFilter}
          onChange={(e) => setActiveFilter(e.target.value as "active" | "inactive" | "all")}
          className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-slate-900 focus:outline-none"
        >
          <option value="active">Active only</option>
          <option value="inactive">Inactive only</option>
          <option value="all">All statuses</option>
        </select>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-4 py-3">Username</th>
                <th className="px-4 py-3">Display name</th>
                <th className="px-4 py-3">Home chamber</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    No staff profiles match your filters.
                  </td>
                </tr>
              ) : (
                filtered.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      {emp.username}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{emp.display_name ?? "—"}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {chamberMap.get(emp.home_chamber_id) ?? "Unknown"}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          emp.active
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-slate-200 text-slate-700"
                        }`}
                      >
                        {emp.active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(emp)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => requestDelete(emp)}
                          aria-label={`Delete ${emp.username}`}
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(showCreate || editing) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {editing ? `Edit ${editing.username}` : "Add staff member"}
              </h2>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Username</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toUpperCase())}
                  placeholder="TEST031"
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 font-mono text-sm uppercase focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">
                  Display name (optional)
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Fictional Picker 031"
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 text-sm focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">
                  Home chamber
                </label>
                <select
                  value={homeChamberId}
                  onChange={(e) => setHomeChamberId(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-slate-900 focus:outline-none"
                >
                  {initialChambers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Active</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[42px] rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Delete Staff Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl space-y-4">
            <h2 className="text-lg font-bold text-slate-900">
              Delete <span className="font-mono">{deleteTarget.emp.username}</span>?
            </h2>
            {deleteTarget.pastCount ? (
              <p className="text-sm text-amber-900 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <strong>{deleteTarget.emp.username}</strong> has{" "}
                <strong>{deleteTarget.pastCount} past shift record(s)</strong>. Deleting permanently
                will remove their profile and those past shift records. Or click{" "}
                <strong>Cancel</strong> and uncheck <strong>Active</strong> in Edit instead.
              </p>
            ) : (
              <p className="text-sm text-slate-600">
                This will permanently remove <strong>{deleteTarget.emp.username}</strong> from the
                staff directory. Anyone currently on an active shift cannot be deleted.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => confirmDelete(Boolean(deleteTarget.pastCount))}
                className="min-h-[42px] rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleting
                  ? "Deleting…"
                  : deleteTarget.pastCount
                  ? "Delete permanently"
                  : "Confirm delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
