"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { LoadingIcon } from "@/app/components/loading-icon";
import { tabLooks } from "@/app/jobs/job-stage-look";
import {
  jobTabs,
  jobsHref,
  type JobTab,
  type JobsQuery,
} from "@/server/jobs/jobs-list-query";

// Tabs by where each job stands, with their counts; the row's right end holds the page's buttons
// (2026-12-03, the Manager: Stop all Generation / Stop all Apply moved here; on a phone they wrap under the tabs).
// Everything is kept in the page address, so a filtered view can be reloaded or shared.
export function JobsFilters({
  query,
  counts,
  end,
}: {
  query: JobsQuery;
  counts: Record<JobTab, number>;
  end?: ReactNode;
}) {
  return (
    // (2026-12-03, the Manager) One bar instead of separate pills: each tab an icon of the job's state (job-stage-look),
    // its name, and its count; a tab with nothing in it is faded and shows no number; Needs action and Failed
    // show a red / amber count when something waits. On a phone the bar scrolls sideways instead of wrapping.
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      {/* relative: the screen-reader "0"s (absolute) stay inside the scrolling bar, not past the phone's edge. */}
      <nav aria-label="Job status" className="relative min-w-0 max-w-full overflow-x-auto [scrollbar-width:none]">
        <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-1">
          {jobTabs.map((tab) => {
            const active = tab.key === query.tab;
            const count = counts[tab.key];
            const empty = count === 0 && tab.key !== "all";
            const urgent = (tab.key === "needs_action" || tab.key === "failed") && count > 0;
            const { icon: Icon, color } = tabLooks[tab.key];
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition ${
                  active
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-500/25"
                    : empty
                      ? "text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
                href={jobsHref(query, { tab: tab.key })}
                key={tab.key}
                scroll={false}
              >
                <Icon aria-hidden="true" className={`size-4 shrink-0 ${active ? "text-white" : `${color} ${empty ? "opacity-50" : ""}`}`} strokeWidth={2} />
                {tab.label}
                {count > 0 ? (
                  <span
                    className={`min-w-5 text-center text-[11px] tabular-nums ${
                      active ? "text-white/80" : urgent ? `rounded-full px-1.5 font-bold text-white ${tab.key === "failed" ? "bg-rose-500" : "bg-amber-500"}` : "font-medium text-slate-400"
                    }`}
                  >
                    {count}
                  </span>
                ) : <span className="sr-only">0</span>}
              </Link>
            );
          })}
        </div>
      </nav>
      {end && <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:ml-0">{end}</div>}
    </div>
  );
}

/**
 * (2026-12-03, the Manager) The candidate filter, first in the table's search bar: [All candidates ▾][All fields ▾][Search…].
 * No visible label: "All candidates" says it (kept for screen readers).
 */
export function JobsCandidateFilter({
  query,
  candidates,
}: {
  query: JobsQuery;
  candidates: { id: string; name: string; blocked: boolean }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const open = (changes: Partial<JobsQuery>) =>
    startTransition(() => router.push(jobsHref(query, changes), { scroll: false }));
  // An old address with ?date= (the Date filter was removed 2026-12-03) still filters until "Clear filters".
  const filtered = query.candidate !== "all" || query.date !== "all";

  return (
    <div className="flex items-center gap-2">
      <label className="min-w-0 flex-1 sm:flex-none">
        <span className="sr-only">Candidate</span>
        <select
          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-100 sm:w-44"
          onChange={(event) => open({ candidate: event.target.value })}
          value={query.candidate}
        >
          <option value="all">All candidates</option>
          {/* A candidate not in the list (removed) still shows as chosen until the filter is cleared. */}
          {query.candidate !== "all" && !candidates.some((candidate) => candidate.id === query.candidate) && (
            <option value={query.candidate}>Unknown candidate</option>
          )}
          {candidates.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.name}{candidate.blocked ? " (blocked)" : ""}
            </option>
          ))}
        </select>
      </label>
      {filtered && (
        <button
          className="h-9 shrink-0 rounded-lg px-2 text-xs font-semibold text-slate-500 hover:text-indigo-600"
          onClick={() => open({ candidate: "all", date: "all" })}
          type="button"
        >
          Clear
        </button>
      )}
      {pending && <LoadingIcon className="size-4 shrink-0 text-indigo-500" />}
    </div>
  );
}
