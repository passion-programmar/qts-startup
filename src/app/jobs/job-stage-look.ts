// (2026-12-03, the Manager: modern but professional) One icon family for where a job stands: the same
// circle, only the mark inside changes. Used by the Jobs tabs and the Status column, so both read the same.
//   ○ dashed = not started · ◌ dotted = in progress · ✓ = résumé done · → = going out · ! = needs you · ✕ = failed
import { CircleAlert, CircleArrowRight, CircleCheck, CircleDashed, CircleDotDashed, CircleX, Layers, type LucideIcon } from "lucide-react";
import type { JobStage, JobTab } from "@/server/jobs/jobs-list-query";

export type StageLook = { icon: LucideIcon; color: string };

export const stageLooks: Record<JobStage, StageLook> = {
  answer: { icon: CircleAlert, color: "text-amber-500" },
  generating: { icon: CircleDotDashed, color: "text-violet-500" },
  applying: { icon: CircleArrowRight, color: "text-sky-500" },
  ready: { icon: CircleCheck, color: "text-emerald-500" },
  failed: { icon: CircleX, color: "text-rose-500" },
  not_started: { icon: CircleDashed, color: "text-slate-400" },
};

export const tabLooks: Record<JobTab, StageLook> = {
  all: { icon: Layers, color: "text-indigo-500" },
  needs_action: stageLooks.answer,
  generating: stageLooks.generating,
  applying: stageLooks.applying,
  ready: stageLooks.ready,
  failed: stageLooks.failed,
  not_started: stageLooks.not_started,
};
