import { and, asc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CustomKindBadge } from "@/app/components/custom-job-label";
import { CalendarPlus } from "lucide-react";
import { ExportUrlsButton } from "@/app/components/export-urls";
import { ResumeIconBar } from "@/app/components/open-folder";
import { PaginatedTable } from "@/app/components/paginated-table";
import { BidActions } from "@/app/components/record-forms";
import { Badge } from "@/app/ui/badge";
import { PageHeader } from "@/app/ui/page-header";
import { profiles, users } from "@/db/schema";
import { db } from "@/lib/db";
import { formatRomaniaDate, formatRomaniaDateTime, formatRomaniaTime } from "@/lib/romania-time";
import { requireUser } from "@/lib/session";
import { bidSearchFields, defaultBidPageSize, parseBidsQuery, readBidsPage } from "@/server/bids/bids-list";
import { interviewSteps, isInterviewResult, isInterviewStep, resultClasses, resultLabel, stepLabel, type InterviewResult, type InterviewStep } from "@/server/interviews/interview-values";

const trackDotClasses: Record<InterviewResult | "none", string> = {
  passed: "bg-emerald-500",
  waiting: "bg-amber-400",
  rejected: "bg-rose-500",
  no_show: "bg-rose-500",
  cancelled: "bg-orange-400",
  none: "bg-slate-200",
};

// "Interviewing" on a bid: one dot per step (Intro, Tech, Final, Offer) coloured by how its latest
// round went, then the latest round, e.g. "Tech · Waiting". Opens the Interviews By job view.
function InterviewTrack({ value }: { value: string }) {
  const rounds = value.split(",").map((part) => part.split(":")).filter((pair): pair is [InterviewStep, InterviewResult] => isInterviewStep(pair[0]) && isInterviewResult(pair[1]));
  const latest = rounds.at(-1);
  if (!latest) return null;
  const byStep = new Map(rounds);
  return (
    <Link className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset hover:opacity-80 ${resultClasses[latest[1]]}`} href="/interviews?mode=jobs" title={interviewSteps.map((step) => `${step.label}: ${byStep.has(step.key) ? resultLabel(byStep.get(step.key) ?? "waiting") : "–"}`).join(" · ")}>
      <span aria-hidden="true" className="flex gap-0.5">
        {interviewSteps.map((step) => <span className={`size-1.5 rounded-full ${trackDotClasses[byStep.get(step.key) ?? "none"]}`} key={step.key} />)}
      </span>
      {stepLabel(latest[0])} · {resultLabel(latest[1])}
    </Link>
  );
}

export const instant = false;

// Every application the Manager confirmed (Yes after Submit). Each bid is its own record: the job,
// documents, prompt, template, and answers as they were when it was made. Times are Romania time.
// One page is read at a time, searched on the server; a bid's answers load when its window opens.
export default async function BidsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const currentUser = await requireUser();
  if (currentUser.role !== "manager") redirect("/");
  const query = parseBidsQuery(await searchParams);

  const [list, candidateRows] = await Promise.all([
    readBidsPage(currentUser.id, query),
    // A bid can be moved only to an active candidate; blocked ones are read-only.
    db.select({ id: profiles.userId, firstName: profiles.firstName, lastName: profiles.lastName })
      .from(profiles).innerJoin(users, eq(users.id, profiles.userId))
      .where(and(eq(users.parentUserId, currentUser.id), isNull(users.blockedAt)))
      .orderBy(asc(profiles.firstName), asc(profiles.lastName)),
  ]);
  const candidateOptions = candidateRows.map((candidate) => ({ id: candidate.id, name: [candidate.firstName, candidate.lastName].filter(Boolean).join(" ") || "Candidate" }));
  const offset = (list.page - 1) * query.size;

  return (
    <main className="py-1">
      {/* (2026-12-03, the Manager) No "N applied" row: the table's footer says "of N entries". */}
      <PageHeader title="Bids" />
      {/* (2026-12-20) Fits a laptop window: narrower cell padding, names on one line, and the room
          freed from Source and Edit goes to Job title and Company, which were cut to a few letters. */}
      <PaginatedTable
        alignMiddle
        dense
        columns={[
          { label: "No", className: "w-[4%]" },
          { label: "Candidate", className: "w-[12%]" },
          // "Source", not "Source URL": the heading stays on one line.
          { label: "Source", className: "w-[8%]" },
          // (2026-12-03, the Manager: one line per row) Title, its interview chip or track, side by side.
          { label: "Job title", className: "w-[36%]" },
          { label: "Company", className: "w-[15%]" },
          // (2026-12-03: open / folder / copy path as one icon bar; no full paths.)
          { label: "Résumé", className: "w-[8%]" },
          // (2026-12-03, the Manager: when the bid was applied, with hour and minute, Romania time; was "Created".)
          { label: "Applied at", className: "w-[12%]" },
          // Named for its button, a pencil that opens the bid to edit (was "View").
          { label: "Edit", className: "w-[5%]" },
        ]}
        emptyMessage={query.q ? "No bids match your search" : "No applications confirmed yet"}
        toolbar={<ExportUrlsButton />}
        searchFields={[...bidSearchFields]}
        server={{
          path: "/bids",
          params: {},
          total: list.total,
          page: list.page,
          pageSize: query.size,
          defaultPageSize: defaultBidPageSize,
          field: query.field,
          query: query.q,
        }}
        rows={list.rows.map((row, index) => {
          const candidateName = [row.firstName, row.lastName].filter(Boolean).join(" ") || "Candidate";
          const created = formatRomaniaDate(row.createdAt);
          return {
            id: row.id,
            cells: [
              offset + index + 1,
              <div key="candidate">
                <span className="block whitespace-nowrap">{candidateName}</span>
                {row.candidateBlocked && <Badge className="mt-1" tone="danger">Blocked</Badge>}
              </div>,
              row.sourceSiteUrl ? (
                <a className="line-clamp-1 break-all text-xs text-blue-700 hover:underline" href={row.sourceSiteUrl} key="source" rel="noreferrer" target="_blank" title={row.sourceSiteUrl}>
                  {row.sourceSiteUrl.replace(/^https?:\/\/(www\.)?/, "")}
                </a>
              ) : "—",
              // One line: the title (cut with "…", whole on hover), then the interview track, or "+ Interview" when
              // there is none yet. line-clamp (not truncate) lets the column stay its width in this table.
              <div className="flex min-w-0 items-center gap-2" key="job">
                <div className="min-w-0 flex-1">
                  {row.url
                    ? <a className="line-clamp-1 break-all font-medium text-blue-700 hover:underline" href={row.url} rel="noreferrer" target="_blank" title={[row.title, row.customNote?.trim()].filter(Boolean).join("\n")}>{row.title}</a>
                    : <span className="line-clamp-1 break-all font-medium text-slate-900" title={[row.title, row.customNote?.trim(), row.customKind === "recruiter" ? "Recruiter message (no job URL)" : "No job URL (downloaded on the Resume page)"].filter(Boolean).join("\n")}>{row.title}</span>}
                </div>
                <CustomKindBadge kind={row.customKind} />
                {row.interviewRounds
                  ? <InterviewTrack value={row.interviewRounds} />
                  : (
                    <Link className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 px-1.5 text-[11px] font-semibold text-slate-500 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600" href={`/interviews?add=${row.id}`} title="Add an interview for this job">
                      <CalendarPlus aria-hidden="true" className="size-3.5" />
                      Interview
                    </Link>
                  )}
              </div>,
              <span className="line-clamp-1 break-all" key="company" title={row.company}>{row.company}</span>,
              <ResumeIconBar folder={row.resumeFolder} key="folder" />,
              <span className="whitespace-nowrap text-xs tabular-nums" key="applied" title="Romania time">{formatRomaniaDateTime(row.appliedAt)}</span>,
              <BidActions
                candidates={candidateOptions}
                key="actions"
                record={{
                  id: row.id,
                  candidateId: row.candidateId,
                  title: row.title,
                  company: row.company,
                  location: row.location,
                  url: row.url,
                  workType: row.workType,
                  salary: row.salary,
                  resumeFolder: row.resumeFolder,
                  googleDrivePath: row.googleDrivePath,
                  details: {
                    candidateName,
                    category: row.category,
                    sourceSiteUrl: row.sourceSiteUrl,
                    appliedAt: formatRomaniaTime(row.appliedAt),
                    createdAt: created,
                    resumeSavedOn: row.resumeSavedOn,
                    promptName: row.promptName,
                    templateName: row.templateName,
                  },
                }}
              />,
            ],
          };
        })}
      />
    </main>
  );
}
