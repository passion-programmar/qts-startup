"use client";

import { CircleStop } from "lucide-react";
import { useActionState } from "react";
import { stopAllAction } from "@/app/jobs/actions";
import { ConfirmButton } from "@/app/components/confirm-button";
import { LoadingIcon } from "@/app/components/loading-icon";
import { initialRecordState } from "@/app/record-action-state";

// "Stop all" stops Generation or Apply in every Chrome of this Manager.
function StopAllButton({ mode, label }: { mode: "generation" | "apply"; label: string }) {
  const [state, action, pending] = useActionState(stopAllAction, initialRecordState);
  const message = state.error ?? state.success;
  return (
    // (2026-12-03, the Manager) Quiet until needed: grey text with a red stop icon, red on hover; the result
    // shows under the bar so the bar keeps its shape.
    <form action={action} className="relative flex items-center">
      <input name="mode" type="hidden" value={mode} />
      <ConfirmButton
        className="group inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold text-slate-600 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60"
        confirmLabel={label}
        description={mode === "generation"
          ? "Generation stops in every Chrome of yours; jobs being generated go back to the queue."
          : "Apply stops in every Chrome of yours; applications not yet submitted go back to the list. A Submit already sent is not undone."}
        disabled={pending}
        title={`${label} in every Chrome?`}
      >
        {pending ? <LoadingIcon className="size-4" /> : <CircleStop aria-hidden="true" className="size-4 shrink-0 text-rose-500" strokeWidth={2} />}
        {label}
      </ConfirmButton>
      {message && (
        <span className={`absolute right-0 top-full z-10 mt-2 w-max max-w-xs text-right text-[11px] ${state.error ? "text-rose-700" : "text-slate-500"}`} role="status">
          {message}
        </span>
      )}
    </form>
  );
}

export function StopAllButtons() {
  return (
    <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-1">
      <StopAllButton label="Stop all Generation" mode="generation" />
      <StopAllButton label="Stop all Apply" mode="apply" />
    </div>
  );
}
