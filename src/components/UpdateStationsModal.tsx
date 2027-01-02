"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import type { StationDiffRow, StationPasteResult } from "@/lib/station-paste-parser";

interface StationDiffPreview {
  parsed: StationPasteResult;
  diff: StationDiffRow[];
}

interface UpdateStationsModalProps {
  descriptionSuffix?: string;
  pasteText: string;
  onPasteTextChange: (text: string) => void;
  diffPreview: StationDiffPreview | null;
  saving: boolean;
  onApply: () => void;
  onClose: () => void;
}

const ACCEPTED_EXT_RE = /\.(csv|tsv|txt)$/i;

function isSupportedStationFile(file: File): boolean {
  if (ACCEPTED_EXT_RE.test(file.name)) return true;
  if (
    file.type === "text/csv" ||
    file.type === "text/tab-separated-values" ||
    file.type === "text/plain"
  ) {
    return true;
  }
  return false;
}

export function UpdateStationsModal({
  descriptionSuffix = ".",
  pasteText,
  onPasteTextChange,
  diffPreview,
  saving,
  onApply,
  onClose,
}: UpdateStationsModalProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const dragDepthRef = useRef(0);

  async function loadFile(file: File) {
    if (!isSupportedStationFile(file)) {
      setFileError("Please drop or upload a .csv, .tsv, or .txt file.");
      return;
    }
    try {
      const text = await file.text();
      setFileError(null);
      setLoadedFileName(file.name);
      onPasteTextChange(text);
    } catch {
      setFileError("Could not read that file. Please try again.");
    }
  }

  function handleDragEnter(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  }

  function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    if (!isDragging && e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  }

  function handleDragLeave(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await loadFile(file);
  }

  const movedCount = diffPreview ? diffPreview.diff.filter((d) => d.kind === "moved").length : 0;
  const initialCount = diffPreview
    ? diffPreview.diff.filter((d) => d.kind === "initial").length
    : 0;
  const unchangedCount = diffPreview
    ? diffPreview.diff.filter((d) => d.kind === "unchanged").length
    : 0;
  const hasUpdates = movedCount + initialCount > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative w-full max-w-2xl rounded-2xl bg-white p-6 shadow-xl space-y-4 transition-colors ${
          isDragging ? "ring-2 ring-indigo-500 ring-offset-2" : ""
        }`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900">Update Stations (CSV / Paste)</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-semibold text-slate-500 hover:text-slate-700"
          >
            Close
          </button>
        </div>

        <p className="text-xs text-slate-600">
          Drag &amp; drop or upload the exported <strong>CSV</strong> file (reads{" "}
          <strong>User name</strong> and <strong>Station</strong> automatically), or paste rows
          directly (2 or 3 columns). Blank rows are skipped, <code>P</code> / <code>(Left)</code>{" "}
          suffixes are restored automatically when known, and updates save to{" "}
          <code>new_station</code>
          {descriptionSuffix}
        </p>

        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-dashed px-3.5 py-2.5 transition-colors ${
            isDragging
              ? "border-indigo-500 bg-indigo-50"
              : "border-slate-300 bg-slate-50/70"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2 text-xs text-slate-600">
            <Upload
              className={`h-4 w-4 shrink-0 ${isDragging ? "text-indigo-600" : "text-slate-400"}`}
            />
            {isDragging ? (
              <span className="font-semibold text-indigo-700">Drop CSV / TSV file here</span>
            ) : loadedFileName ? (
              <span className="truncate">
                Loaded: <strong className="text-slate-900">{loadedFileName}</strong>
              </span>
            ) : (
              <span>Drop a .csv / .tsv file here, or choose one</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <label className="inline-flex min-h-[34px] cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 shadow-xs hover:bg-slate-50">
              Upload CSV / TSV
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                className="sr-only"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  await loadFile(file);
                  e.target.value = "";
                }}
              />
            </label>
            {(pasteText || loadedFileName) && (
              <button
                type="button"
                onClick={() => {
                  setLoadedFileName(null);
                  setFileError(null);
                  onPasteTextChange("");
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-700"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {fileError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
            {fileError}
          </div>
        )}

        <textarea
          rows={6}
          value={pasteText}
          onChange={(e) => {
            setLoadedFileName(null);
            setFileError(null);
            onPasteTextChange(e.target.value);
          }}
          placeholder={"Jane Picker\tST01\nTEST002\t\tST02 (Left)"}
          className="w-full rounded-xl border border-slate-300 p-3 font-mono text-xs"
        />

        {diffPreview && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">
              Moved: {movedCount} · Initial: {initialCount} · Unchanged: {unchangedCount} · Blank
              skipped: {diffPreview.parsed.skippedBlankStations.length}
              {diffPreview.parsed.skippedOtherArea > 0
                ? ` · Other area skipped: ${diffPreview.parsed.skippedOtherArea}`
                : ""}
            </div>
            {diffPreview.parsed.unmatchedNames.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
                <strong>Unmatched names ({diffPreview.parsed.unmatchedNames.length}):</strong>{" "}
                {diffPreview.parsed.unmatchedNames.join(", ")}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={saving || !hasUpdates}
                onClick={onApply}
                className="min-h-[42px] rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                Apply station updates
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
