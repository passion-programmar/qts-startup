import { asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PaginatedTable } from "@/app/components/paginated-table";
import { PageHeader } from "@/app/ui/page-header";
import {
  JobDeleteAction,
  JobEditAction,
  type ApplyStatusLine,
  type JobTrack,
} from "@/app/components/record-forms";
import { CustomKindBadge, CustomNote } from "@/app/components/custom-job-label";
import { OpenResumeLabel } from "@/app/components/open-folder";
import { LocalResumeFilesNotice } from "@/app/components/local-resume-files";
import { ExportUrlsButton } from "@/app/components/export-urls";
import { StopAllButtons } from "@/app/jobs/stop-all-buttons";
import { AnswerApplicationButtons, ApplyAgainButton } from "@/app/jobs/apply-buttons";
import { JobsCandidateFilter, JobsFilters } from "@/app/jobs/jobs-filters";
import { stageLooks } from "@/app/jobs/job-stage-look";
import { JobSelectionProvider, SelectAllJobsCheckbox, SelectedJobsBar, SelectJobCheckbox } from "@/app/jobs/job-selection";
import { profiles, users } from "@/db/schema";
import { db } from "@/lib/db";
import { romaniaClock } from "@/lib/romania-time";
import { requireUser } from "@/lib/session";
import { resumeFolderOf } from "@/server/apply/apply-values";
import { isPdfTemplate, pdfTemplateLabels } from "@/server/pdf/pdf-templates";
import { readJobsPage, type ApplyAttemptSummary } from "@/server/jobs/jobs-list";
import {
  defaultJobPageSize,
  jobSearchFields,
  jobsFilterParams,
  parseJobsQuery,
  type JobStage,
} from "@/server/jobs/jobs-list-query";

export const instant = false;

/** One line about a row's latest application, plus where its screenshot is when it has one. */
function applyStatusLines(attempt: ApplyAttemptSummary | null): ApplyStatusLine[] {
  if (!attempt) return [];
  const where = attempt.browser ? ` on ${attempt.browser}` : "";
  switch (attempt.status) {
    case "claimed":
      return [{ text: `Apply is filling the form${where}`, tone: "info", detail: null }];
    case "waiting_review":
      return [{ text: `Waiting for your review${where}`, tone: "warn", detail: null }];
    case "waiting_confirmation":
    case "submitting":
      return [{ text: `Submitted${where} — waiting for your answer`, tone: "warn", detail: null }];
    case "confirmed":
      return [{ text: "Applied: you confirmed it", tone: "info", detail: null }];
    case "not_confirmed":
      return [{ text: "Submitted — not confirmed", tone: "warn", detail: attempt.reason }];
    case "failed":
      return [{ text: "Not submitted (you answered No)", tone: "error", detail: null }];
    case "skipped":
      return [{ text: "Apply skipped", tone: "warn", detail: attempt.reason }];
    case "released":
      return attempt.reason ? [{ text: attempt.returns >= 2 ? "Apply stopped twice" : "Apply returned to the list", tone: attempt.returns >= 2 ? "error" : "info", detail: attempt.reason }] : [];
    case "cleared":
      return [{ text: "Offered to Apply again", tone: "info", detail: null }];
  }
}

/** Whether a job's latest application can be offered to Apply again. */
function canApplyAgain(attempt: ApplyAttemptSummary | null, jobStatus: string): boolean {
  if (!attempt || jobStatus === "applied") return false;
  return attempt.status === "failed" || attempt.status === "skipped" || (attempt.status === "released" && attempt.returns >= 2);
}

const stageStyles: Record<JobStage, { badge: string }> = {
  answer: { badge: "bg-amber-50 text-amber-800 ring-amber-200" },
  failed: { badge: "bg-rose-50 text-rose-700 ring-rose-200" },
  applying: { badge: "bg-sky-50 text-sky-800 ring-sky-200" },
  generating: { badge: "bg-violet-50 text-violet-800 ring-violet-200" },
  ready: { badge: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  not_started: { badge: "bg-slate-50 text-slate-600 ring-slate-200" },
};

type StatusInput = {
  stage: JobStage;
  status: string;
  failureReason: string | null;
  generationStatus: string;
  generationError: string | null;
  generationBrowserName: string | null;
  applyAttempt: ApplyAttemptSummary | null;
  description: string | null;
  candidateActive: boolean;
  experienceEligible: boolean;
};

/** The words in a row's Status label, and a second line with the reason when there is one. */
function statusLabel(row: StatusInput): { text: string; detail: string | null } {
  const attempt = row.applyAttempt;
  const where = attempt?.browser ? ` on ${attempt.browser}` : "";
  switch (row.stage) {
    case "answer":
      return attempt?.status === "waiting_review"
        ? { text: `Review the form${where}`, detail: null }
        : { text: "Submitted — did it go through?", detail: attempt?.browser ? `On ${attempt.browser}` : null };
    case "applying":
      return { text: `Applying${where}`, detail: null };
    case "generating":
      return row.generationStatus === "processing"
        ? { text: `Making résumé${row.generationBrowserName ? ` on ${row.generationBrowserName}` : ""}`, detail: null }
        : { text: "Queued for résumé", detail: null };
    case "failed": {
      if (row.status === "failed") return { text: "Failed", detail: row.failureReason };
      if (row.generationStatus === "failed") return { text: "Résumé failed", detail: row.generationError };
      const line = applyStatusLines(attempt)[0];
      return { text: line?.text ?? "Apply failed", detail: line?.detail ?? null };
    }
    case "ready":
      return { text: "Résumé ready", detail: attempt?.status === "released" && attempt.reason ? `Apply returned: ${attempt.reason}` : null };
    case "not_started":
      if (row.generationStatus === "cancelled") return { text: "Résumé cancelled", detail: null };
      // (2026-12-03, the Manager) Generation takes every ready job by itself, so a job without a résumé is
      // waiting for one, unless something stops it: then the label says what.
      if (!row.description?.trim()) return { text: "No job description", detail: null };
      if (!row.candidateActive) return { text: "Candidate blocked", detail: null };
      if (!row.experienceEligible) return { text: "Needs 3 work entries", detail: "Add them on the candidate's profile" };
      if (row.generationStatus === "ready") return { text: "Résumé stopped", detail: "Generation will take it again" };
      return { text: "Waiting for résumé", detail: null };
  }
}

function StatusBadge({ row, resumeFolder }: { row: StatusInput; resumeFolder: string | null }) {
  const style = stageStyles[row.stage];
  const label = statusLabel(row);
  // (2026-12-03) The same icon as the job's tab (job-stage-look) in place of the dot.
  const { icon: Icon, color } = stageLooks[row.stage];
  const badge = (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-semibold ring-1 ${style.badge}`}>
      <Icon aria-hidden="true" className={`size-3.5 shrink-0 ${color}`} strokeWidth={2} />
      {label.text}
    </span>
  );
  return (
    <div className="text-xs">
      {/* (2026-12-03, the Manager) No Résumé column. (2026-12-25) Clicking "Résumé ready" opens the résumé
          PDF in a new tab (it copied the path before). */}
      {resumeFolder ? <OpenResumeLabel folder={resumeFolder}>{badge}</OpenResumeLabel> : badge}
      {label.detail && <span className="mt-1 line-clamp-2 block text-[11px] text-slate-500" title={label.detail}>{label.detail}</span>}
    </div>
  );
}

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const currentUser = await requireUser();
  if (currentUser.role !== "manager") redirect("/");
  const query = parseJobsQuery(await searchParams);
  const today = romaniaClock().day;

  const [list, candidateRows] = await Promise.all([
    readJobsPage(currentUser.id, query, today),
    db.select({ id: profiles.userId, firstName: profiles.firstName, lastName: profiles.lastName, blockedAt: users.blockedAt })
      .from(profiles).innerJoin(users, eq(users.id, profiles.userId))
      .where(eq(users.parentUserId, currentUser.id))
      .orderBy(asc(profiles.firstName), asc(profiles.lastName)),
  ]);
  const nameOf = (candidate: { firstName: string | null; lastName: string | null }) =>
    [candidate.firstName, candidate.lastName].filter(Boolean).join(" ") || "Candidate";
  // Every candidate can be filtered on; blocked candidates are read-only, so no job can be moved to one.
  const filterCandidates = candidateRows.map((candidate) => ({ id: candidate.id, name: nameOf(candidate), blocked: candidate.blockedAt !== null }));
  const candidateOptions = candidateRows.filter((candidate) => candidate.blockedAt === null)
    .map((candidate) => ({ id: candidate.id, name: nameOf(candidate) }));
  const pageQuery = { ...query, page: list.page };
  const offset = (list.page - 1) * query.size;
  const filtered = query.tab !== "all" || query.candidate !== "all" || query.date !== "all" || query.q !== "";
  // A job still making its résumé cannot be deleted, so it cannot be ticked either.
  const generatingNow = (row: { generationStatus: string }) => row.generationStatus === "processing";
  const selectableIds = list.rows.filter((row) => !generatingNow(row)).map((row) => row.id);

  return (
      <main className="py-1">
        {/* (2026-12-03, the Manager) No header row: no "N saved" count (the All tab shows it), and the Stop
            buttons sit at the right end of the tab row. */}
        <PageHeader title="Jobs" />
        <JobsFilters counts={list.counts} end={<StopAllButtons />} query={pageQuery} />
        {/* Tick boxes and the Delete selected bar share one selection, limited to this page. */}
        <JobSelectionProvider selectableIds={selectableIds}>
        <PaginatedTable
          // (2026-12-25) Each row's text centred on the edit and delete buttons, not stuck at the top.
          alignMiddle
          columns={[
            { label: "Select", className: "w-[3%]", header: <SelectAllJobsCheckbox /> },
            { label: "No", className: "w-[4%]" },
            { label: "Name", className: "w-[11%]" },
            { label: "Job title", className: "w-[30%]" },
            { label: "Company", className: "w-[17%]" },
            { label: "Status", className: "w-[14%]" },
            // (2026-12-03, the Manager: no Résumé and no Prompt · Template column; clicking "Résumé ready"
            // opens the résumé PDF (2026-12-25), and the edit window still shows the prompt and template.)
            { label: "Date", className: "w-[9%]" },
            // (2026-12-25) Narrower and at the right edge, so no empty strip is left after the buttons.
            { label: "Actions", className: "w-[12%] text-right" },
          ]}
          emptyMessage={filtered ? "No jobs match these filters" : "No jobs saved yet"}
          toolbarStart={<JobsCandidateFilter candidates={filterCandidates} query={pageQuery} />}
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <SelectedJobsBar />
              <ExportUrlsButton />
            </div>
          }
          searchFields={[...jobSearchFields]}
          server={{
            path: "/jobs",
            params: jobsFilterParams(query),
            total: list.total,
            page: list.page,
            pageSize: query.size,
            defaultPageSize: defaultJobPageSize,
            field: query.field,
            query: query.q,
          }}
          rows={list.rows.map((row, index) => {
            const candidateName = nameOf(row);
            const date = row.date.replaceAll("-", "/");
            const editableJob = {
              id: row.id,
              candidateId: row.candidateId,
              title: row.title,
              company: row.company,
              description: row.description,
              location: row.location,
              employmentType: row.employmentType,
              workplaceType: row.workplaceType,
              salary: row.salary,
              url: row.url,
              date: row.date,
              status: row.status,
              failureReason: row.failureReason,
              generationStatus: row.generationStatus,
              generationError: row.generationError,
            };
            const track: JobTrack = {
              savedAt: row.createdAt.toISOString(),
              jobReason: row.jobReason,
              prompt: row.promptName ? `${row.promptName} · v${row.promptVersion}` : null,
              template: row.pdfTemplate ? (isPdfTemplate(row.pdfTemplate) ? pdfTemplateLabels[row.pdfTemplate] : row.pdfTemplate) : null,
              resumeLocalPath: row.resumeLocalPath,
              googleDrivePath: row.googleDrivePath,
              generationBrowserName: row.generationBrowserName,
              applyStatus: applyStatusLines(row.applyAttempt),
              applyRuns: Array.isArray(row.applyRuns) ? row.applyRuns : [],
            };
            return {
              id: row.id,
              cells: [
                <SelectJobCheckbox
                  disabledReason={generatingNow(row) ? "Making its résumé now: cancel Generation to delete it" : undefined}
                  jobId={row.id}
                  key="select"
                  title={`${row.title} — ${row.company}`}
                />,
                offset + index + 1,
                candidateName,
                <div key="job">
                  {/* A recruiter message has only a placeholder address, so its title is plain text. */}
                  {row.customKind === "recruiter"
                    ? <span className="font-medium text-slate-900" title="Recruiter message (no job URL)">{row.title}</span>
                    : (
                      <a
                        className="font-medium text-blue-700 underline-offset-2 hover:underline"
                        href={row.url}
                        rel="noopener noreferrer"
                        target="_blank"
                        title={row.url}
                      >
                        {row.title}
                      </a>
                    )}
                  <CustomKindBadge kind={row.customKind} />
                  <CustomNote note={row.customNote} />
                </div>,
                row.company,
                <StatusBadge key="status" resumeFolder={row.resumeLocalPath ? resumeFolderOf(row.resumeLocalPath) : null} row={row} />,
                <span className="text-xs" key="date">{date}</span>,
                // The full Apply story lives in the edit window; only what needs an answer stays here.
                <div className="flex flex-col items-end" key="actions">
                  <div className="flex flex-wrap items-start justify-end gap-2">
                    <JobEditAction candidates={candidateOptions} record={editableJob} track={track} />
                    <JobDeleteAction record={editableJob} />
                    {/* (2026-12-03, the Manager) No per-row Queue / Cancel / Retry: Generation takes every
                        eligible job by itself and retries failures; Stop all Generation stays at the top. */}
                  </div>
                  {/* A Custom job is applied to by hand, so Apply's buttons are not offered for it. */}
                  {!row.customKind && row.applyAttempt && ["waiting_confirmation", "submitting"].includes(row.applyAttempt.status) && (
                    <AnswerApplicationButtons attemptId={row.applyAttempt.id} title={`${row.title} — ${row.company}`} />
                  )}
                  {!row.customKind && canApplyAgain(row.applyAttempt, row.status) && <ApplyAgainButton jobId={row.id} />}
                </div>,
              ],
            };
          })}
        />
        </JobSelectionProvider>
        <LocalResumeFilesNotice />
      </main>
  );
}
