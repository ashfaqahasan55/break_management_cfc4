"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatLondonTime } from "@/lib/london-time";
import {
  EVENT_CATEGORY_META,
  downloadCsv,
  formatLondonDate,
  formatLondonDateKey,
  formatLondonDateTime,
  getEventMeta,
  summarizeEventChange,
  type EventCategory,
} from "@/lib/reports";
import {
  compareStrings,
  compareTimestamps,
  formatDateWithDay,
  toggleSort,
  type SortDirection,
  type SortState,
} from "@/lib/sort-utils";
import { SortableHeader } from "./SortableHeader";

type EventSortKey = "time" | "category" | "action" | "staff" | "manager";

export interface AuditEventRow {
  id: string;
  type: string;
  reason: string | null;
  created_at: string;
  request_id: string;
  old: unknown;
  new: unknown;
  manager_id: string | null;
  manager_name: string | null;
  staff_username: string | null;
  staff_display_name: string | null;
  chamber_name: string | null;
}

interface EnrichedEvent extends AuditEventRow {
  metaLabel: string;
  category: EventCategory;
  changes: string[];
  dateKey: string;
}

const LOG_PAGE_SIZE = 50;

export function AuditLogPanel({
  initialEvents,
  chamberNameById,
  actionLogRetentionDays,
}: {
  initialEvents: AuditEventRow[];
  chamberNameById: Record<string, string>;
  actionLogRetentionDays: number;
}) {
  const [logSearch, setLogSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<EventCategory | "all">("all");
  const [managerFilter, setManagerFilter] = useState<string>("all");
  const [dateFilter, setDateFilter] = useState<string>("all");
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [logVisibleCount, setLogVisibleCount] = useState(LOG_PAGE_SIZE);
  const [eventSort, setEventSort] = useState<SortState<EventSortKey>>({
    key: "time",
    dir: "desc",
  });

  const enrichedEvents = useMemo<EnrichedEvent[]>(() => {
    return initialEvents.map((e) => {
      const meta = getEventMeta(e.type);
      const changes = summarizeEventChange(e.type, e.old, e.new, chamberNameById);
      return {
        ...e,
        metaLabel: meta.label,
        category: meta.category,
        changes,
        dateKey: formatLondonDateKey(e.created_at),
      };
    });
  }, [initialEvents, chamberNameById]);

  const categoryCounts = useMemo(() => {
    const counts: Record<EventCategory, number> = {
      live: 0,
      roster: 0,
      planner: 0,
      system: 0,
    };
    for (const e of enrichedEvents) counts[e.category] += 1;
    return counts;
  }, [enrichedEvents]);

  const availableManagers = useMemo(() => {
    const set = new Set<string>();
    for (const e of enrichedEvents) {
      if (e.manager_name) set.add(e.manager_name);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [enrichedEvents]);

  const availableDates = useMemo(() => {
    const set = new Set<string>();
    for (const e of enrichedEvents) {
      if (e.dateKey) set.add(e.dateKey);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [enrichedEvents]);

  const todayKey = formatLondonDateKey(new Date().toISOString());

  const filteredEvents = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    const list = enrichedEvents.filter((e) => {
      if (categoryFilter !== "all" && e.category !== categoryFilter) return false;
      if (managerFilter === "__system__" && e.manager_name) return false;
      if (
        managerFilter !== "all" &&
        managerFilter !== "__system__" &&
        e.manager_name !== managerFilter
      ) {
        return false;
      }
      if (dateFilter !== "all" && e.dateKey !== dateFilter) return false;
      if (!q) return true;
      return (
        e.metaLabel.toLowerCase().includes(q) ||
        e.type.toLowerCase().includes(q) ||
        (e.reason ?? "").toLowerCase().includes(q) ||
        (e.staff_username ?? "").toLowerCase().includes(q) ||
        (e.staff_display_name ?? "").toLowerCase().includes(q) ||
        (e.manager_name ?? "").toLowerCase().includes(q) ||
        (e.chamber_name ?? "").toLowerCase().includes(q) ||
        e.changes.some((c) => c.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (eventSort.key) {
        case "time":
          cmp = compareTimestamps(a.created_at, b.created_at, eventSort.dir);
          break;
        case "category":
          cmp = compareStrings(
            EVENT_CATEGORY_META[a.category].shortLabel,
            EVENT_CATEGORY_META[b.category].shortLabel,
            eventSort.dir
          );
          break;
        case "action":
          cmp = compareStrings(a.metaLabel, b.metaLabel, eventSort.dir);
          break;
        case "staff":
          cmp = compareStrings(a.staff_username, b.staff_username, eventSort.dir);
          break;
        case "manager":
          cmp = compareStrings(a.manager_name, b.manager_name, eventSort.dir);
          break;
      }
      return cmp !== 0 ? cmp : compareTimestamps(a.created_at, b.created_at, "desc");
    });
  }, [enrichedEvents, logSearch, categoryFilter, managerFilter, dateFilter, eventSort]);

  const visibleEvents = useMemo(
    () => filteredEvents.slice(0, logVisibleCount),
    [filteredEvents, logVisibleCount]
  );

  const hasActiveFilters =
    logSearch.trim() !== "" ||
    categoryFilter !== "all" ||
    managerFilter !== "all" ||
    dateFilter !== "all";

  function clearFilters() {
    setLogSearch("");
    setCategoryFilter("all");
    setManagerFilter("all");
    setDateFilter("all");
    setLogVisibleCount(LOG_PAGE_SIZE);
  }

  function handleEventSort(key: EventSortKey, defaultDir: SortDirection = "asc") {
    setEventSort((prev) => toggleSort(prev, key, defaultDir));
  }

  function handleExportCsv() {
    downloadCsv(
      `audit-log-${todayKey || "export"}.csv`,
      [
        "Date & Time (London)",
        "Category",
        "Action",
        "Event Code",
        "Staff",
        "Chamber",
        "By",
        "Change Summary",
        "Reason",
      ],
      filteredEvents.map((e) => [
        formatLondonDateTime(e.created_at),
        EVENT_CATEGORY_META[e.category].label,
        e.metaLabel,
        e.type,
        e.staff_username
          ? e.staff_display_name
            ? `${e.staff_username} (${e.staff_display_name})`
            : e.staff_username
          : "Shift / System",
        e.chamber_name ?? "",
        e.manager_name ?? "System / Self",
        e.changes.join("; "),
        e.reason ?? "",
      ])
    );
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Admin Audit Log</h2>
            <p className="text-xs text-slate-500">
              Latest {enrichedEvents.length} recorded actions · {actionLogRetentionDays}-day
              retention window
            </p>
          </div>
        </div>
        <div className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-800 sm:self-auto">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>No per-person toilet data logged</span>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="border-b border-slate-200 p-4 space-y-3 bg-slate-50/40">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={logSearch}
              onChange={(e) => {
                setLogSearch(e.target.value);
                setLogVisibleCount(LOG_PAGE_SIZE);
              }}
              placeholder="Search staff, manager, action, reason, or change…"
              className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by date"
              value={dateFilter}
              onChange={(e) => {
                setDateFilter(e.target.value);
                setLogVisibleCount(LOG_PAGE_SIZE);
              }}
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
            >
              <option value="all">All dates</option>
              {availableDates.map((d) => (
                <option key={d} value={d}>
                  {formatDateWithDay(d)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by manager"
              value={managerFilter}
              onChange={(e) => {
                setManagerFilter(e.target.value);
                setLogVisibleCount(LOG_PAGE_SIZE);
              }}
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
            >
              <option value="all">All managers</option>
              <option value="__system__">System / Self check-in</option>
              {availableManagers.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredEvents.length === 0}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCategoryFilter("all");
                setLogVisibleCount(LOG_PAGE_SIZE);
              }}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                categoryFilter === "all"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              }`}
            >
              All ({enrichedEvents.length})
            </button>
            {(Object.keys(EVENT_CATEGORY_META) as EventCategory[]).map((cat) => {
              const meta = EVENT_CATEGORY_META[cat];
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(cat);
                    setLogVisibleCount(LOG_PAGE_SIZE);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${active ? "bg-white" : meta.dotClass}`}
                  />
                  {meta.shortLabel} ({categoryCounts[cat]})
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>
              Showing <strong className="text-slate-800">{visibleEvents.length}</strong> of{" "}
              <strong className="text-slate-800">{filteredEvents.length}</strong>
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:text-slate-900"
              >
                <X className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
            <tr>
              <th className="w-8 px-2 py-3" aria-label="Expand details" />
              <SortableHeader
                label="Date & Time"
                sortKey="time"
                sort={eventSort}
                onSort={handleEventSort}
                defaultDir="desc"
              />
              <SortableHeader
                label="Category"
                sortKey="category"
                sort={eventSort}
                onSort={handleEventSort}
              />
              <SortableHeader
                label="Action"
                sortKey="action"
                sort={eventSort}
                onSort={handleEventSort}
              />
              <SortableHeader
                label="Staff"
                sortKey="staff"
                sort={eventSort}
                onSort={handleEventSort}
              />
              <SortableHeader
                label="By"
                sortKey="manager"
                sort={eventSort}
                onSort={handleEventSort}
              />
              <th className="px-3 py-3 font-semibold">Details &amp; Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleEvents.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                  {hasActiveFilters
                    ? "No audit events match your current filters."
                    : "No audit events recorded yet."}
                </td>
              </tr>
            ) : (
              visibleEvents.map((e) => {
                const cat = EVENT_CATEGORY_META[e.category];
                const isExpanded = expandedEventId === e.id;
                const hasRawPayload = Boolean(e.old || e.new);
                return (
                  <AuditLogRow
                    key={e.id}
                    event={e}
                    cat={cat}
                    isExpanded={isExpanded}
                    hasRawPayload={hasRawPayload}
                    onToggle={() =>
                      setExpandedEventId((prev) => (prev === e.id ? null : e.id))
                    }
                  />
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {filteredEvents.length > visibleEvents.length && (
        <div className="border-t border-slate-200 bg-slate-50/50 px-4 py-3 text-center">
          <button
            type="button"
            onClick={() => setLogVisibleCount((n) => n + LOG_PAGE_SIZE)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Load {Math.min(LOG_PAGE_SIZE, filteredEvents.length - visibleEvents.length)} more
            entries
          </button>
        </div>
      )}
    </section>
  );
}

function AuditLogRow({
  event,
  cat,
  isExpanded,
  hasRawPayload,
  onToggle,
}: {
  event: EnrichedEvent;
  cat: { label: string; shortLabel: string; badgeClass: string; dotClass: string };
  isExpanded: boolean;
  hasRawPayload: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="hover:bg-slate-50/70 align-top">
        <td className="px-2 py-2.5 text-center">
          {hasRawPayload ? (
            <button
              type="button"
              onClick={onToggle}
              aria-label={isExpanded ? "Collapse details" : "Expand details"}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <span className="inline-block h-6 w-6" />
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-600">
          {formatLondonDate(event.created_at) === "—" ? (
            "—"
          ) : (
            <>
              <div className="font-semibold text-slate-800">
                {formatLondonTime(event.created_at)}
              </div>
              <div className="text-[11px] text-slate-500">
                {formatLondonDate(event.created_at)}
              </div>
            </>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${cat.badgeClass}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${cat.dotClass}`} />
            {cat.shortLabel}
          </span>
        </td>
        <td className="px-3 py-2.5">
          <div className="text-xs font-semibold text-slate-900">{event.metaLabel}</div>
          <div className="font-mono text-[10px] text-slate-400">{event.type}</div>
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs">
          {event.staff_username ? (
            <div>
              <div className="font-mono font-semibold text-slate-800">
                {event.staff_username}
              </div>
              {event.staff_display_name && (
                <div className="text-[11px] text-slate-500">{event.staff_display_name}</div>
              )}
              {event.chamber_name && (
                <div className="text-[10px] text-slate-400">{event.chamber_name}</div>
              )}
            </div>
          ) : (
            <span className="text-slate-400">Shift / System</span>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-700">
          {event.manager_name ?? <span className="text-slate-400">System / Self</span>}
        </td>
        <td className="px-3 py-2.5 text-xs text-slate-700">
          {event.changes.length > 0 && (
            <div className="space-y-0.5">
              {event.changes.map((line, i) => (
                <div key={i} className="font-medium text-slate-800">
                  {line}
                </div>
              ))}
            </div>
          )}
          {event.reason && <div className="mt-0.5 text-[11px] text-slate-500">{event.reason}</div>}
          {event.changes.length === 0 && !event.reason && (
            <span className="text-slate-400">—</span>
          )}
        </td>
      </tr>
      {isExpanded && hasRawPayload && (
        <tr className="bg-slate-50/90">
          <td colSpan={7} className="px-4 py-3">
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Before
                </div>
                <pre className="max-h-48 overflow-auto rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-700">
                  {event.old ? JSON.stringify(event.old, null, 2) : "—"}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  After
                </div>
                <pre className="max-h-48 overflow-auto rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-700">
                  {event.new ? JSON.stringify(event.new, null, 2) : "—"}
                </pre>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
