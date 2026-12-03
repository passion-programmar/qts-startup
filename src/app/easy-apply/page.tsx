import { redirect } from "next/navigation";
import { LocalResumeFilesNotice } from "@/app/components/local-resume-files";
import { PageHeader } from "@/app/ui/page-header";
import { requireUser } from "@/lib/session";
import { listHandApplyJobs } from "@/server/jobs/custom-jobs";
import { EasyApplyBoard } from "@/app/easy-apply/easy-apply-board";

export const instant = false;

// (2026-12-03, the Manager) The full-page list of the jobs applied to by hand: pasted Easy Apply jobs and every
// linkedin.com and djinni.co job not applied to yet, grouped by candidate, with each résumé's state and the
// same buttons as the QTS panel's pinned Easy Apply list. Opened from that list's ⤢ (or Custom's) button,
// with the panel's candidate chosen (?candidate=).
export default async function EasyApplyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  if (user.role !== "manager") redirect("/");
  const raw = (await searchParams).candidate;
  const candidate = typeof raw === "string" && /^[0-9a-f-]{36}$/i.test(raw) ? raw.toLowerCase() : "";
  const rows = await listHandApplyJobs(user.id);
  return (
    <main className="py-1">
      <PageHeader title="Easy Apply and djinni" />
      <EasyApplyBoard initialCandidate={candidate} rows={rows} />
      <LocalResumeFilesNotice />
    </main>
  );
}
