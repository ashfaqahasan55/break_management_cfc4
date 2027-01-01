"use client";

import { useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ClipboardPaste, Edit3, Plus, Search, Trash2, X } from "lucide-react";
import { parseRosterNamePaste, type ParsedRosterNameRow } from "@/lib/roster-name-parser";
import {
  compareStrings,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";
import { createClient } from "@/lib/supabase/client";
import type { Chamber, Employee } from "@/lib/types";

type StaffSortKey = "username" | "display_name" | "chamber" | "status";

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
  const [sort, setSort] = useState<SortState<StaffSortKey>>({ key: "username", dir: "asc" });

  const [editing, setEditing] = useState<Employee | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showSync, setShowSync] = useState(false);
  const [syncText, setSyncText] = useState("");
  const [syncCreateNew, setSyncCreateNew] = useState(false);
  const [syncChamberId, setSyncChamberId] = useState(initialChambers[0]?.id ?? "");
  const [syncOverrides, setSyncOverrides] = useState<Record<number, string>>({});
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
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

  function handleSort(key: StaffSortKey, defaultDir: SortDirection = "asc") {
    setSort((prev) => toggleSort(prev, key, defaultDir));
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = employees.filter((emp) => {
      if (chamberFilter !== "all" && emp.home_chamber_id !== chamberFilter) return false;
      if (activeFilter === "active" && !emp.active) return false;
      if (activeFilter === "inactive" && emp.active) return false;
      if (!q) return true;
      return (
        emp.username.toLowerCase().includes(q) ||
        (emp.display_name ?? "").toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "username":
          cmp = compareStrings(a.username, b.username, sort.dir);
          break;
        case "display_name":
          cmp = compareStrings(a.display_name, b.display_name, sort.dir);
          break;
        case "chamber":
          cmp = compareStrings(
            chamberMap.get(a.home_chamber_id) ?? "",
            chamberMap.get(b.home_chamber_id) ?? "",
            sort.dir
          );
          break;
        case "status": {
          const val = (e: Employee) => (e.active ? 0 : 1);
          cmp = sort.dir === "asc" ? val(a) - val(b) : val(b) - val(a);
          break;
        }
      }
      return cmp !== 0 ? cmp : compareStrings(a.username, b.username, "asc");
    });
  }, [employees, search, chamberFilter, activeFilter, sort, chamberMap]);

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

  function openSyncModal() {
    setSyncText("");
    setSyncCreateNew(false);
    setSyncChamberId(initialChambers[0]?.id ?? "");
    setSyncOverrides({});
    setSyncError(null);
    setShowSync(true);
  }

  const parsedSync = useMemo(() => {
    if (!showSync || !syncText.trim()) return null;
    const base = parseRosterNamePaste(syncText, employees);
    const empByUsername = new Map(employees.map((e) => [e.username.toUpperCase(), e]));

    const rows: ParsedRosterNameRow[] = base.rows.map((row) => {
      const overrideUsername = syncOverrides[row.lineNumber];
      if (row.status === "missing_barcode" && overrideUsername) {
        const matched = empByUsername.get(overrideUsername.toUpperCase()) ?? null;
        if (matched) {
          const isSame = (matched.display_name ?? "").trim() === row.displayName;
          return {
            ...row,
            username: matched.username,
            existingEmployee: matched,
            status: isSame ? "unchanged" : "ready_update",
            reason: undefined,
          };
        }
      }
      return row;
    });

    const counts = {
      readyUpdate: rows.filter((r) => r.status === "ready_update").length,
      unchanged: rows.filter((r) => r.status === "unchanged").length,
      readyNew: rows.filter((r) => r.status === "ready_new").length,
      missingBarcode: rows.filter((r) => r.status === "missing_barcode").length,
      duplicateInPaste: rows.filter((r) => r.status === "duplicate_in_paste").length,
      invalid: rows.filter((r) => r.status === "invalid").length,
    };

    return { rows, counts };
  }, [showSync, syncText, employees, syncOverrides]);

  const actionableSyncRows = useMemo(() => {
    if (!parsedSync) return [];
    return parsedSync.rows.filter(
      (r) => r.status === "ready_update" || (syncCreateNew && r.status === "ready_new")
    );
  }, [parsedSync, syncCreateNew]);

  async function handleApplySync() {
    if (actionableSyncRows.length === 0) return;
    setSyncError(null);
    setNotice(null);

    if (!navigator.onLine) {
      setSyncError("You are offline. Cannot sync staff names right now.");
      return;
    }

    setSyncing(true);
    let updatedCount = 0;
    let createdCount = 0;
    const savedList: Employee[] = [];
    const failures: string[] = [];

    try {
      const CHUNK_SIZE = 10;
      for (let i = 0; i < actionableSyncRows.length; i += CHUNK_SIZE) {
        const chunk = actionableSyncRows.slice(i, i + CHUNK_SIZE);
        const results = await Promise.all(
          chunk.map(async (row) => {
            if (!row.username) return null;
            const existing = row.existingEmployee;
            const { data, error: rpcError } = await supabase.rpc("upsert_employee", {
              p_username: row.username,
              p_home_chamber_id: existing ? existing.home_chamber_id : syncChamberId,
              p_display_name: row.displayName,
              p_active: existing ? existing.active : true,
              p_employee_id: existing ? existing.id : null,
            });
            if (rpcError) {
              failures.push(`${row.username}: ${rpcError.message}`);
              return null;
            }
            if (existing) updatedCount += 1;
            else createdCount += 1;
            return data as Employee;
          })
        );
        for (const item of results) {
          if (item) savedList.push(item);
        }
      }

      if (savedList.length > 0) {
        setEmployees((prev) => {
          const byId = new Map(prev.map((p) => [p.id, p]));
          for (const saved of savedList) {
            byId.set(saved.id, saved);
          }
          return Array.from(byId.values()).sort((a, b) => a.username.localeCompare(b.username));
        });
      }

      if (failures.length > 0) {
        setSyncError(`Some rows failed (${failures.length}): ${failures.slice(0, 3).join("; ")}`);
        return;
      }

      const parts: string[] = [];
      if (updatedCount > 0) parts.push(`${updatedCount} updated`);
      if (createdCount > 0) parts.push(`${createdCount} created`);
      setNotice(`Synced ${savedList.length} staff name(s) (${parts.join(", ")}).`);
      setShowSync(false);
    } catch {
      setSyncError("Failed to sync staff names. Check your connection and try again.");
    } finally {
      setSyncing(false);
    }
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openSyncModal}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ClipboardPaste className="h-4 w-4" />
            <span>Sync names from sheet</span>
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            <span>Add staff member</span>
          </button>
        </div>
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
                <SortableHeader label="Username" sortKey="username" sort={sort} onSort={handleSort} className="px-4" />
                <SortableHeader label="Display name" sortKey="display_name" sort={sort} onSort={handleSort} className="px-4" />
                <SortableHeader label="Home chamber" sortKey="chamber" sort={sort} onSort={handleSort} className="px-4" />
                <SortableHeader label="Status" sortKey="status" sort={sort} onSort={handleSort} className="px-4" />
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

      {/* Sync Names from Google Sheet Modal */}
      {showSync && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Sync names from Google Sheet</h2>
                <p className="text-xs text-slate-600">
                  Copy and paste the table (<span className="font-mono">Name | Barcode | Expected Start | Expected End</span>). Rows with <span className="font-mono">Roster Name</span> are flagged automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSync(false)}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {syncError && (
              <div
                role="alert"
                className="mb-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{syncError}</span>
              </div>
            )}

            <textarea
              rows={5}
              value={syncText}
              onChange={(e) => {
                setSyncText(e.target.value);
                setSyncOverrides({});
              }}
              placeholder={"Jane Picker\tTEST001\t6:00 pm\t6:00 am\nJohn Picker\tTEST002\t9:00 pm\t4:30 am\nAlex Picker\tRoster Name\t6:00 pm\t6:00 am"}
              className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={syncCreateNew}
                  onChange={(e) => setSyncCreateNew(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Also create profiles for new usernames</span>
              </label>

              {syncCreateNew && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-600">Default chamber:</span>
                  <select
                    value={syncChamberId}
                    onChange={(e) => setSyncChamberId(e.target.value)}
                    className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs focus:border-slate-900 focus:outline-none"
                  >
                    {initialChambers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {parsedSync && (
              <>
                <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
                  <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-emerald-800">
                    {parsedSync.counts.readyUpdate} to update
                  </span>
                  {syncCreateNew ? (
                    <span className="rounded-full bg-blue-100 px-2.5 py-1 text-blue-800">
                      {parsedSync.counts.readyNew} new to create
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-600">
                      {parsedSync.counts.readyNew} new (skipped)
                    </span>
                  )}
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-600">
                    {parsedSync.counts.unchanged} unchanged
                  </span>
                  {parsedSync.counts.missingBarcode > 0 && (
                    <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-800">
                      {parsedSync.counts.missingBarcode} Roster Name / no barcode
                    </span>
                  )}
                </div>

                <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 font-semibold uppercase text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Barcode / Username</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedSync.rows.map((row) => (
                        <tr key={row.lineNumber} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-medium text-slate-900">{row.displayName || "—"}</td>
                          <td className="px-3 py-2 font-mono text-slate-700">
                            {row.username ? (
                              row.username
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-amber-700">Roster Name</span>
                                {row.suggestedMatches.map((match) => (
                                  <button
                                    key={match.id}
                                    type="button"
                                    onClick={() =>
                                      setSyncOverrides((prev) => ({
                                        ...prev,
                                        [row.lineNumber]: match.username,
                                      }))
                                    }
                                    className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Use {match.username}?
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.status === "ready_update" && (
                              <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                {row.existingEmployee?.display_name
                                  ? `Update (was: ${row.existingEmployee.display_name})`
                                  : "Add name"}
                              </span>
                            )}
                            {row.status === "ready_new" && (
                              <span
                                className={`rounded px-2 py-0.5 font-semibold ${
                                  syncCreateNew
                                    ? "bg-blue-100 text-blue-800"
                                    : "bg-slate-100 text-slate-600"
                                }`}
                              >
                                {syncCreateNew ? "Create new" : "Not in directory"}
                              </span>
                            )}
                            {row.status === "unchanged" && (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                                Up to date
                              </span>
                            )}
                            {row.status === "missing_barcode" && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                                Skipped (no barcode)
                              </span>
                            )}
                            {(row.status === "duplicate_in_paste" || row.status === "invalid") && (
                              <span className="rounded bg-red-100 px-2 py-0.5 font-semibold text-red-800">
                                {row.reason ?? row.status}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSync(false)}
                className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={syncing || actionableSyncRows.length === 0}
                onClick={handleApplySync}
                className="min-h-[42px] rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {syncing
                  ? "Syncing…"
                  : `Apply ${actionableSyncRows.length} update${actionableSyncRows.length === 1 ? "" : "s"}`}
              </button>
            </div>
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
