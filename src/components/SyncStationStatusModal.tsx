"use client";

import { useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FileSpreadsheet, Upload, X } from "lucide-react";
import {
  classifyStationStatus,
  parseStationStatusSheet,
  type ParsedStationStatusRow,
} from "@/lib/station-status";
import type { Chamber } from "@/lib/types";

interface SyncStationStatusModalProps {
  chambers: Chamber[];
  activeChamberName: string;
  saving: boolean;
  error: string | null;
  onSync: (
    batches: { chamberId: string; chamberName: string; rows: ParsedStationStatusRow[] }[]
  ) => void;
  onClose: () => void;
}

const ACCEPTED_EXT_RE = /\.(csv|tsv|txt)$/i;

function isSupportedFile(file: File): boolean {
  if (ACCEPTED_EXT_RE.test(file.name)) return true;
  return (
    file.type === "text/csv" ||
    file.type === "text/tab-separated-values" ||
    file.type === "text/plain"
  );
}

function summarize(rows: ParsedStationStatusRow[]) {
  let ok = 0;
  let outOfOrder = 0;
  let disabled = 0;
  for (const r of rows) {
    const cat = classifyStationStatus(r.status);
    if (cat === "ok") ok++;
    else if (cat === "disabled") disabled++;
    else outOfOrder++;
  }
  return { total: rows.length, ok, outOfOrder, disabled };
}

export function SyncStationStatusModal({
  chambers,
  activeChamberName,
  saving,
  error,
  onSync,
  onClose,
}: SyncStationStatusModalProps) {
  const [pasteText, setPasteText] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fallbackChamber = activeChamberName.toLowerCase().includes("chill")
    ? "Chill"
    : activeChamberName.toLowerCase().includes("ambient")
      ? "Ambient"
      : null;

  const parsed = useMemo(() => {
    if (!pasteText.trim()) return null;
    return parseStationStatusSheet(pasteText, fallbackChamber);
  }, [pasteText, fallbackChamber]);

  const chillChamber = chambers.find((c) => c.name.toLowerCase().includes("chill"));
  const ambientChamber = chambers.find((c) => c.name.toLowerCase().includes("ambient"));

  const batches = useMemo(() => {
    if (!parsed) return [];
    const list: { chamberId: string; chamberName: string; rows: ParsedStationStatusRow[] }[] = [];
    if (parsed.chill.length > 0 && chillChamber) {
      list.push({ chamberId: chillChamber.id, chamberName: chillChamber.name, rows: parsed.chill });
    }
    if (parsed.ambient.length > 0 && ambientChamber) {
      list.push({
        chamberId: ambientChamber.id,
        chamberName: ambientChamber.name,
        rows: parsed.ambient,
      });
    }
    return list;
  }, [parsed, chillChamber, ambientChamber]);

  const totalParsed = batches.reduce((sum, b) => sum + b.rows.length, 0);

  async function loadFile(file: File) {
    if (!isSupportedFile(file)) {
      setFileError("Please drop or upload a .csv, .tsv, or .txt file.");
      return;
    }
    try {
      const text = await file.text();
      setFileError(null);
      setLoadedFileName(file.name);
      setPasteText(text);
    } catch {
      setFileError("Could not read that file. Please try again.");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current += 1;
          if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!isDragging && e.dataTransfer.types.includes("Files")) setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragging(false);
        }}
        onDrop={async (e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = 0;
          setIsDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) await loadFile(file);
        }}
        className={`relative w-full max-w-2xl rounded-2xl bg-white p-6 shadow-xl space-y-4 transition-all ${
          isDragging ? "ring-2 ring-emerald-500 ring-offset-2" : ""
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Sync Station Status</h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Upload the Google Sheet CSV export (updates both Chill &amp; Ambient at once) or paste
              rows like <span className="font-mono">AZ02B04 (Left) · OK</span>. Only{" "}
              <span className="font-semibold">OK</span> counts as working;{" "}
              <span className="font-semibold">Disabled</span> is hidden from the floor map.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) await loadFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Upload className="h-3.5 w-3.5 text-slate-500" />
            Upload CSV / TSV
          </button>
          {loadedFileName && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 border border-emerald-200">
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {loadedFileName}
            </span>
          )}
          <span className="text-[11px] text-slate-400">or drag &amp; drop a file here</span>
        </div>

        <textarea
          value={pasteText}
          onChange={(e) => {
            setPasteText(e.target.value);
            if (!e.target.value) setLoadedFileName(null);
          }}
          rows={7}
          placeholder={`AZ02B04 (Left)\tOK\t\nAZ02B06P\tOK\tMR\nAZ02B07\tDisabled\tDoesn't exist\nAZ02B11P\tGui Issue\t\nAZ02B12 (Left)\tGrid/Dash/Bot\t`}
          className="w-full rounded-xl border border-slate-300 bg-slate-50/60 p-3 font-mono text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/10"
        />

        {(fileError || error) && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{fileError ?? error}</span>
          </div>
        )}

        {parsed && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
            {batches.length === 0 ? (
              <p className="text-xs text-amber-800 font-medium">
                No valid station rows detected. Expecting codes like AZ02B04 or CZ01B01.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {batches.map((b) => {
                  const s = summarize(b.rows);
                  const isChill = b.chamberName.toLowerCase().includes("chill");
                  return (
                    <div
                      key={b.chamberId}
                      className={`rounded-lg border p-2.5 bg-white ${
                        isChill ? "border-sky-200" : "border-orange-200"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-xs font-bold ${
                            isChill ? "text-sky-800" : "text-orange-800"
                          }`}
                        >
                          {b.chamberName}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          {s.total} stations
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800">
                          {s.ok} OK
                        </span>
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-800">
                          {s.outOfOrder} Out of order
                        </span>
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-slate-700">
                          {s.disabled} Disabled
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || totalParsed === 0}
            onClick={() => onSync(batches)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {saving
              ? "Syncing..."
              : totalParsed > 0
                ? `Sync ${totalParsed} Stations`
                : "Sync Stations"}
          </button>
        </div>
      </div>
    </div>
  );
}
