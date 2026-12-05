"use client";

import { useState, type ReactNode } from "react";
import { PaginatedTable } from "@/app/components/paginated-table";

export type CallTag = "error" | "gemini" | "groq";
type CallFilter = "all" | CallTag;

const FILTERS: { id: CallFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "error", label: "Errors" },
  { id: "gemini", label: "Gemini" },
  { id: "groq", label: "Groq" },
];

/** Today's calls with All / Errors / Gemini / Groq chips and a search bar (2026-12-05 one-line rows). */
export function CallsTable({
  columns,
  rows,
  emptyMessage,
  toolbar,
}: {
  columns: { label: string; className?: string }[];
  rows: { id: string; cells: ReactNode[]; search: Record<string, string>; tags: CallTag[] }[];
  emptyMessage: string;
  /** Shown right after the search box (the Refresh button). */
  toolbar?: ReactNode;
}) {
  const [filter, setFilter] = useState<CallFilter>("all");
  const shown = filter === "all" ? rows : rows.filter((row) => row.tags.includes(filter));
  const countOf = (id: CallFilter) => (id === "all" ? rows.length : rows.filter((row) => row.tags.includes(id)).length);

  return (
    <PaginatedTable
      alignMiddle
      columns={columns}
      emptyMessage={filter === "all" ? emptyMessage : "No calls match this filter."}
      rows={shown}
      searchFields={[
        { key: "key", label: "API key" },
        { key: "asked", label: "Asked by" },
        { key: "result", label: "Result" },
      ]}
      toolbar={toolbar}
      toolbarNextToSearch
      toolbarStart={
        <div aria-label="Show calls" className="flex flex-wrap gap-1" role="group">
          {FILTERS.map((option) => {
            const active = option.id === filter;
            return (
              <button
                aria-pressed={active}
                className={`h-8 rounded-full border px-3 text-xs font-medium transition-colors ${
                  active
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:text-indigo-600"
                }`}
                key={option.id}
                onClick={() => setFilter(option.id)}
                type="button"
              >
                {option.label} <span className="tabular-nums opacity-75">{countOf(option.id)}</span>
              </button>
            );
          })}
        </div>
      }
    />
  );
}
