"use client";

import { useActionState } from "react";
import { saveAiTokenFactorsAction, type PromptActionState } from "@/app/settings/actions";
import { aiModels, aiTokenFactorMax, aiTokenFactorMin, type AiModelId, type AiTokenFactors } from "@/server/gemini/ai-models";

const initialState: PromptActionState = { error: null, success: null };

/** Today's calls of one model that have both QTS's estimate and the exact prompt count. */
export type ModelEstimateCheck = {
  calls: number;
  /** Average of (estimate - exact) / exact over those calls, in percent. */
  averageDifferencePercent: number | null;
  /** Exact / estimate over all of them: the factor that would have made the estimates right. */
  suggestedFactor: number | null;
};

// The Super Admin sets each model's factor from the exact counts (2026-11-29). The estimate is
// multiplied by it before the key-room check, so no counting calls to the providers are needed.
export function TokenFactorsForm({
  factors,
  checks,
}: {
  factors: AiTokenFactors;
  checks: Partial<Record<AiModelId, ModelEstimateCheck>>;
}) {
  const [state, formAction, isPending] = useActionState(saveAiTokenFactorsAction, initialState);

  return (
    <form action={formAction} className="space-y-4">
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[40rem] text-left text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-3 py-2 font-semibold" scope="col">Model</th>
              <th className="px-3 py-2 font-semibold" scope="col">Calls with exact count today</th>
              <th className="px-3 py-2 font-semibold" scope="col">Local vs exact (average)</th>
              <th className="px-3 py-2 font-semibold" scope="col">Suggested factor</th>
              <th className="px-3 py-2 font-semibold" scope="col">Factor</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {aiModels.map((model) => {
              const check = checks[model.id];
              const difference = check?.averageDifferencePercent ?? null;
              return (
                <tr key={model.id}>
                  <th className="whitespace-nowrap px-3 py-2 text-sm font-semibold text-slate-800" scope="row">{model.label}</th>
                  <td className="px-3 py-2 tabular-nums">{(check?.calls ?? 0).toLocaleString()}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {difference === null ? (
                      <span className="text-slate-400">—</span>
                    ) : (
                      <span className={Math.abs(difference) <= 10 ? "text-emerald-700" : "text-amber-700"}>
                        {difference > 0 ? "+" : ""}{difference.toFixed(1)}%
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{check?.suggestedFactor == null ? "—" : check.suggestedFactor.toFixed(2)}</td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`${model.label}: local estimate factor`}
                      className="h-9 w-full min-w-24 rounded-lg border border-slate-200 bg-white px-3 text-sm tabular-nums outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100"
                      defaultValue={factors[model.id]}
                      max={aiTokenFactorMax}
                      min={aiTokenFactorMin}
                      name={`${model.id}:factor`}
                      required
                      step={0.01}
                      type="number"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">
        Local is QTS&apos;s own estimate before the factor; exact is the prompt count the provider sent back. A minus means QTS counted too few. The limits are checked with the estimate times the factor ({aiTokenFactorMin} to {aiTokenFactorMax}, 1 = as it is). The suggested factor would have made today&apos;s estimates exact.
      </p>
      {state.error || state.success ? (
        <p
          aria-live="polite"
          className={`rounded-lg border px-3 py-2 text-xs ${
            state.error
              ? "border-rose-200 bg-rose-50 text-rose-700"
              : "border-emerald-200 bg-emerald-50 text-emerald-700"
          }`}
          role={state.error ? "alert" : "status"}
        >
          {state.error ?? state.success}
        </p>
      ) : null}
      <button
        className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={isPending}
        type="submit"
      >
        {isPending ? "Saving factors..." : "Save factors"}
      </button>
    </form>
  );
}
