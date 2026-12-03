"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/session";
import { removeCustomJob, submitCustomJob } from "@/server/jobs/custom-jobs";

// (2026-12-03, the Manager) The Easy Apply page's buttons: the same Submitted and Give back as the QTS panel's
// pinned Easy Apply list.

export type HandApplyActionResult = { ok: boolean; error?: string; resumeFiles?: string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function manager() {
  const user = await getCurrentUser();
  return user?.role === "manager" ? user : null;
}

function refreshPages() {
  revalidatePath("/easy-apply");
  revalidatePath("/jobs");
  revalidatePath("/bids");
}

/** Submitted: the bid is saved and the job leaves the list (only once its résumé is ready). */
export async function submitHandApplyAction(jobId: string): Promise<HandApplyActionResult> {
  const user = await manager();
  if (!user) return { ok: false, error: "Sign in as a Manager." };
  if (typeof jobId !== "string" || !UUID.test(jobId)) return { ok: false, error: "This job was not found." };
  const result = await submitCustomJob(user.id, jobId);
  if (!result.ok) return { ok: false, error: result.reason };
  refreshPages();
  return { ok: true };
}

/** Give back: the job is removed (never while its résumé is being made); its PDFs go back for this PC to delete. */
export async function giveBackHandApplyAction(jobId: string): Promise<HandApplyActionResult> {
  const user = await manager();
  if (!user) return { ok: false, error: "Sign in as a Manager." };
  if (typeof jobId !== "string" || !UUID.test(jobId)) return { ok: false, error: "This job was not found." };
  const result = await removeCustomJob(user.id, jobId);
  if (!result.ok) return { ok: false, error: result.reason };
  refreshPages();
  return { ok: true, resumeFiles: result.resumeFiles };
}
