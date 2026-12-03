"use client";

// (2026-12-03, the Manager) The Easy Apply page's list: tabs by source (LinkedIn, djinni) and chips by résumé
// state, the candidate filter, one group per candidate (ready first), and per job the same buttons as the QTS
// panel's pinned list: open the job, the résumé's open / folder / copy path, copy the cover letter, Submitted
// (saves the bid) and Give back (removes the job and its PDFs). While a résumé is being made the list reads
// itself again every 20 s, only while the page is in view.
import { Check, CircleCheck, CircleDotDashed, CircleX, Layers, Mail, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteLocalResumeFiles } from "@/app/components/local-resume-files";
import { ResumeIconBar } from "@/app/components/open-folder";
import { PaginatedTable } from "@/app/components/paginated-table";
import { giveBackHandApplyAction, submitHandApplyAction } from "@/app/easy-apply/actions";
import type { HandApplyJob } from "@/server/jobs/custom-jobs";

type Source = "all" | "linkedin" | "djinni";
type StateFilter = "" | "ready" | "making" | "failed";

const SOURCES: { key: Source; label: string }[] = [
  { key: "all", label: "All" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "djinni", label: "djinni" },
];
const STATES = [
  { key: "ready", label: "Ready", icon: CircleCheck, color: "text-emerald-500" },
  { key: "making", label: "Making", icon: CircleDotDashed, color: "text-violet-500" },
  { key: "failed", label: "Failed", icon: CircleX, color: "text-rose-500" },
] as const;
// "Making" covers the résumé being written now and the one waiting for its turn.
const inState = (job: HandApplyJob, state: StateFilter) => !state || (state === "making" ? job.state === "making" || job.state === "waiting" : job.state === state);
const ORDER: Record<HandApplyJob["state"], number> = { ready: 0, making: 1, waiting: 2, failed: 3 };

const segment = "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition";

export function EasyApplyBoard({ rows, initialCandidate }: { rows: HandApplyJob[]; initialCandidate: string }) {
  const router = useRouter();
  const candidates = [...new Map(rows.map((job) => [job.candidateId, job.candidate])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const [candidate, setCandidate] = useState(candidates.some(([id]) => id === initialCandidate) ? initialCandidate : "");
  const [source, setSource] = useState<Source>("all");
  const [state, setState] = useState<StateFilter>("");

  // A résumé being made: read the list again every 20 s while this page is in view (no calls otherwise).
  const working = rows.some((job) => job.state === "making" || job.state === "waiting");
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 20_000);
    return () => clearInterval(timer);
  }, [working, router]);

  function chooseCandidate(value: string) {
    setCandidate(value);
    // Kept in the address, so a reload opens the same candidate (no new server read).
    const url = new URL(window.location.href);
    if (value) url.searchParams.set("candidate", value); else url.searchParams.delete("candidate");
    window.history.replaceState(null, "", url);
  }

  const forCandidate = rows.filter((job) => !candidate || job.candidateId === candidate);
  const forSource = forCandidate.filter((job) => source === "all" || job.source === source);
  const shown = forSource.filter((job) => inState(job, state))
    .sort((a, b) => a.candidate.localeCompare(b.candidate) || ORDER[a.state] - ORDER[b.state] || b.createdAt.localeCompare(a.createdAt));
  const readyBy = new Map<string, number>();
  for (const job of shown) if (job.state === "ready") readyBy.set(job.candidateId, (readyBy.get(job.candidateId) ?? 0) + 1);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <nav aria-label="Source" className="relative min-w-0 max-w-full overflow-x-auto [scrollbar-width:none]">
          <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-1">
            {SOURCES.map((entry) => {
              const count = entry.key === "all" ? forCandidate.length : forCandidate.filter((job) => job.source === entry.key).length;
              const active = source === entry.key;
              return (
                <button
                  aria-pressed={active}
                  className={`${segment} ${active ? "bg-indigo-600 text-white shadow-sm shadow-indigo-500/25" : count ? "text-slate-600 hover:bg-slate-100 hover:text-slate-900" : "text-slate-400 hover:bg-slate-100"}`}
                  key={entry.key}
                  onClick={() => setSource(entry.key)}
                  type="button"
                >
                  {entry.key === "all" ? <Layers aria-hidden="true" className={`size-4 ${active ? "text-white" : "text-indigo-500"}`} /> : <SourceChip source={entry.key} inverted={active} />}
                  {entry.label}
                  {count > 0 && <span className={`text-[11px] tabular-nums ${active ? "text-white/80" : "text-slate-400"}`}>{count}</span>}
                </button>
              );
            })}
          </div>
        </nav>
        <div aria-label="Résumé" className="inline-flex flex-wrap items-center gap-1.5" role="group">
          {STATES.map(({ key, label, icon: Icon, color }) => {
            const count = forSource.filter((job) => inState(job, key)).length;
            const active = state === key;
            return (
              <button
                aria-pressed={active}
                className={`${segment} border ${active ? "border-indigo-600 bg-indigo-600 text-white" : count ? "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900" : "border-slate-200 bg-white text-slate-400"}`}
                key={key}
                onClick={() => setState(active ? "" : key)}
                title={active ? "Show every résumé state" : `Only ${label.toLowerCase()} résumés`}
                type="button"
              >
                <Icon aria-hidden="true" className={`size-4 ${active ? "text-white" : `${color} ${count ? "" : "opacity-50"}`}`} />
                {label}
                {count > 0 && <span className={`text-[11px] tabular-nums ${active ? "text-white/80" : "text-slate-400"}`}>{count}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <PaginatedTable
        alignMiddle
        columns={[
          { label: "Job", className: "w-[46%]" },
          { label: "Résumé", className: "w-[18%]" },
          { label: "Actions", className: "w-[36%]" },
        ]}
        emptyMessage={rows.length ? "No job matches these filters" : "No Easy Apply or djinni job waiting"}
        pageSize={50}
        rows={shown.map((job) => ({
          id: job.id,
          group: `${job.candidate} · ${readyBy.get(job.candidateId) ?? 0} ready`,
          search: { title: job.title, company: job.company, candidate: job.candidate },
          cells: [
            <div className="min-w-0" key="job">
              <div className="flex min-w-0 items-center gap-2">
                {job.url
                  ? <a className="line-clamp-1 break-all font-medium text-blue-700 hover:underline" href={job.url} rel="noreferrer" target="_blank" title={`${job.title}\n${job.url}`}>{job.title}</a>
                  : <span className="line-clamp-1 break-all font-medium text-slate-900">{job.title}</span>}
                <SourceChip source={job.source} />
              </div>
              <div className="mt-0.5 line-clamp-1 text-xs text-slate-500" title={[job.company, job.note].filter(Boolean).join(" · ")}>
                {job.company}{job.pasted ? " · pasted" : ""}{job.note ? ` · ${job.note}` : ""}
              </div>
            </div>,
            <StatePill job={job} key="state" />,
            <HandApplyActions job={job} key="actions" />,
          ],
        }))}
        searchFields={[
          { key: "title", label: "Job title" },
          { key: "company", label: "Company" },
          { key: "candidate", label: "Candidate" },
        ]}
        toolbarStart={(
          <label className="min-w-0 flex-1 sm:flex-none">
            <span className="sr-only">Candidate</span>
            <select
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-100 sm:w-48"
              onChange={(event) => chooseCandidate(event.target.value)}
              value={candidate}
            >
              <option value="">All candidates</option>
              {candidates.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        )}
      />
    </div>
  );
}

/** LinkedIn or djinni, as a small coloured tag. */
function SourceChip({ source, inverted = false }: { source: "linkedin" | "djinni"; inverted?: boolean }) {
  const look = inverted ? "bg-white/20 text-white" : source === "djinni" ? "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200" : "bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-200";
  return <span className={`inline-flex h-[18px] shrink-0 items-center rounded px-1.5 text-[10px] font-bold ${look}`}>{source === "djinni" ? "dj" : "in"}</span>;
}

/** Where the résumé stands: Ready, Making (in which Chrome), Waiting, or Failed (the reason on hover). */
function StatePill({ job }: { job: HandApplyJob }) {
  const look = {
    ready: { icon: CircleCheck, text: "Ready", className: "bg-emerald-50 text-emerald-800 ring-emerald-200", iconColor: "text-emerald-500" },
    making: { icon: CircleDotDashed, text: `Making in ${job.makingIn}`, className: "bg-violet-50 text-violet-800 ring-violet-200", iconColor: "text-violet-500" },
    waiting: { icon: CircleDotDashed, text: "Waiting for résumé", className: "bg-slate-50 text-slate-600 ring-slate-200", iconColor: "text-slate-400" },
    failed: { icon: CircleX, text: "Failed", className: "bg-rose-50 text-rose-700 ring-rose-200", iconColor: "text-rose-500" },
  }[job.state];
  const Icon = look.icon;
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${look.className}`} title={job.error || undefined}>
      <Icon aria-hidden="true" className={`size-3.5 shrink-0 ${look.iconColor}`} />
      <span className="truncate">{look.text}</span>
    </span>
  );
}

/** The panel's buttons for one job: résumé icons, Letter, Submitted, Give back (asks once more). */
function HandApplyActions({ job }: { job: HandApplyJob }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [sure, setSure] = useState(false);
  const [copied, setCopied] = useState(false);
  const sureTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(sureTimer.current); clearTimeout(copyTimer.current); }, []);

  function submit() {
    setError("");
    startTransition(async () => {
      const result = await submitHandApplyAction(job.id);
      if (!result.ok) setError(result.error || "Could not save the bid. Try again.");
    });
  }
  function giveBack() {
    if (!sure) {
      setSure(true);
      clearTimeout(sureTimer.current);
      sureTimer.current = setTimeout(() => setSure(false), 4000);
      return;
    }
    clearTimeout(sureTimer.current);
    setSure(false);
    setError("");
    startTransition(async () => {
      const result = await giveBackHandApplyAction(job.id);
      if (!result.ok) { setError(result.error || "Could not give the job back. Try again."); return; }
      deleteLocalResumeFiles(result.resumeFiles);
    });
  }
  async function copyLetter() {
    try { await navigator.clipboard.writeText(job.coverLetter); setCopied(true); } catch { setError("Could not copy the cover letter."); return; }
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  }

  const small = "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition disabled:opacity-50";
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-1.5">
        {job.state === "ready" && job.resumeFolder && <ResumeIconBar folder={job.resumeFolder} />}
        {job.coverLetter && (
          <button className={`${small} border ${copied ? "border-emerald-300 text-emerald-700" : "border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900"}`} onClick={copyLetter} title="Copy the cover letter" type="button">
            {copied ? <Check aria-hidden="true" className="size-3.5" /> : <Mail aria-hidden="true" className="size-3.5" />}
            {copied ? "Copied" : "Letter"}
          </button>
        )}
        {job.state === "ready" && (
          <button className={`${small} bg-emerald-600 text-white hover:bg-emerald-700`} disabled={pending} onClick={submit} title="I applied: save the bid and take the job off this list" type="button">
            <Check aria-hidden="true" className="size-3.5" /> Submitted
          </button>
        )}
        <button
          aria-label={sure ? "Sure? Give this job back" : "Give this job back"}
          className={`${small} border ${sure ? "border-rose-500 bg-rose-600 text-white" : "border-rose-200 text-rose-700 hover:bg-rose-50"}`}
          disabled={pending || job.state === "making"}
          onClick={giveBack}
          title={job.state === "making" ? "Its résumé is being made right now" : "Remove this job and its résumé PDFs"}
          type="button"
        >
          <Undo2 aria-hidden="true" className="size-3.5" />
          {sure ? "Sure?" : "Give back"}
        </button>
      </div>
      {error && <p className="mt-1 text-[11px] text-rose-700" role="alert">{error}</p>}
    </div>
  );
}
