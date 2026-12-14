import "server-only";

import { randomInt } from "node:crypto";
import {
  acquireAiSlot,
  getGeminiApiKeyHash,
  getGeminiApiKeys,
  getGroqApiKeys,
  releaseAiSlot,
  reserveAiSlot,
} from "@/lib/gemini-usage";
import { callAiModel } from "@/server/gemini/ai-call";
import { aiRequestBudgetMs, runAiJob, type AiJobKey, type AiJobSlot, type AiJobState } from "@/server/gemini/ai-job";
import {
  aiModels,
  aiSlotBlock,
  aiSlotId,
  aiSlotIsOutForTheDay,
  applyAiTokenFactor,
  emptyAiSlotUsage,
  readSavedAiTokenFactors,
  type AiModelId,
  type AiProvider,
} from "@/server/gemini/ai-models";
import { estimateGroqInputTokens } from "@/server/gemini/ai-reply";
import { markAiSlotCalled, readAiJobState, saveAiSlotPauses } from "@/server/gemini/ai-store";
import { estimateGeminiInputTokens } from "@/server/gemini/gemini-request";
import { requestGeminiTokenCount, type GeminiContent, type GeminiTokenCounts } from "@/server/gemini/gemini-keys";
import { getGeminiTokenCountMode } from "@/server/gemini/token-count-mode";

// Shared by Get JD and Apply's AI answers: runs one request through the key + model rules in
// ai-job.ts, using the real database and providers.

export type AiRequest<Result> = {
  contents: GeminiContent[];
  generationConfig: Record<string, unknown>;
  jsonHint?: string;
  /** Turns the model's text into the answer. Throwing means the reply was unusable. */
  parse: (text: string) => Result;
  /** When the whole request must be finished by. Defaults to the full time budget from now. */
  deadlineAt?: number;
  /** The models to try first, in this order (ai-job.ts); the usual order when not given. */
  modelOrder?: readonly AiModelId[];
  /** Restricts the request to these providers. Omit to keep the normal Gemini and Groq fallback. */
  providers?: readonly AiProvider[];
  /** What is asking ("apply_answers", "get_jd"), shown with the call's exact token use. */
  purpose?: string;
  /** The Apply attempt asking, so the Super Admin sees which job a call was for. */
  attemptId?: string | null;
};

/** usageEventId: the slot's usage row reserve counted, which gets the exact token use afterwards. */
type Claim = { leaseId: string; tokenCounts: GeminiTokenCounts; usageEventId: string };

function shuffled<Item>(items: Item[]): Item[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

const asKeys = (apiKeys: string[]): AiJobKey[] => apiKeys.map((apiKey) => ({ apiKey, keyHash: getGeminiApiKeyHash(apiKey) }));

export async function runAiRequest<Result>(request: AiRequest<Result>): Promise<Result> {
  const keys = { gemini: asKeys(getGeminiApiKeys()), groq: asKeys(getGroqApiKeys()) };
  const keyHashes = [...keys.gemini, ...keys.groq].map((key) => key.keyHash);
  const slotIds = aiModels.flatMap((model) => keys[model.provider].map((key) => aiSlotId(key.keyHash, model.id)));
  const promptText = request.contents.flatMap((content) => content.parts.map((part) => part.text)).join("\n\n");
  const tokenCountMode = await getGeminiTokenCountMode();
  // The Super Admin's per-model factors (2026-11-29) come with the first state read, which runAiJob
  // makes before it asks for any estimate. The limits are checked with the estimate times the factor;
  // the record keeps QTS's own estimate, so it can be compared with the exact count.
  let tokenFactors = readSavedAiTokenFactors(undefined);
  const ownEstimates = new Map<string, number>();

  return runAiJob<Claim, Result>({
    keys,
    deadlineAt: request.deadlineAt ?? Date.now() + aiRequestBudgetMs,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    shuffle: shuffled,
    readState: async () => {
      const { tokenFactors: savedFactors, ...state } = await readAiJobState(keyHashes, slotIds);
      tokenFactors = savedFactors;
      return state;
    },
    estimateTokens: (model) => {
      const estimate = model.provider === "groq"
        ? estimateGroqInputTokens(request.contents, request.jsonHint)
        : estimateGeminiInputTokens(promptText, request.generationConfig);
      ownEstimates.set(model.id, estimate);
      return applyAiTokenFactor(estimate, tokenFactors[model.id]);
    },
    claim: async (slot: AiJobSlot, tokens: number, state: AiJobState) => {
      const limits = state.limits[slot.model.id];
      const leaseId = await acquireAiSlot(slot.slotId, limits);
      if (!leaseId) return null;
      try {
        const tokenCounts: GeminiTokenCounts = {
          local: ownEstimates.get(slot.model.id) ?? tokens,
          gemini: tokenCountMode === "gemini" && slot.model.provider === "gemini"
            ? await requestGeminiTokenCount(slot.key.apiKey, slot.model.id, slot.slotId, request.contents, request.generationConfig)
            : null,
        };
        const usageEventId = await reserveAiSlot(slot.slotId, leaseId, tokenCounts.gemini ?? tokens, limits);
        if (usageEventId) {
          // A round is complete when every key that can still be called today has been called once
          // (2026-11-29): a key out for the day (its daily limit, a bad key, no access) can't take its
          // turn, and used to keep the round open forever, after which the other keys were picked at
          // random with no rounds at all.
          const nowMs = Date.now();
          const usable = keys[slot.model.provider].filter((key) => {
            if (key.keyHash === slot.key.keyHash) return true;
            const id = aiSlotId(key.keyHash, slot.model.id);
            const pause = state.pauses[id];
            return !aiSlotIsOutForTheDay(aiSlotBlock(limits, state.usage.get(id) ?? emptyAiSlotUsage, pause, tokens, nowMs), pause);
          }).map((key) => key.keyHash);
          await markAiSlotCalled(slot.model.id, slot.key.keyHash, usable);
          return { leaseId, tokenCounts, usageEventId };
        }
      } catch (error) {
        console.warn("Could not reserve an AI slot.", error instanceof Error ? error.name : "Unknown error");
      }
      await releaseAiSlot(slot.slotId, leaseId);
      return null;
    },
    release: (slot, claim) => releaseAiSlot(slot.slotId, claim.leaseId),
    call: (slot, claim, timeoutMs) => callAiModel(
      { provider: slot.model.provider, modelId: slot.model.id, apiKey: slot.key.apiKey, slotId: slot.slotId },
      {
        contents: request.contents,
        generationConfig: request.generationConfig,
        jsonHint: request.jsonHint,
        timeoutMs,
        tokenCounts: claim.tokenCounts,
        record: { purpose: request.purpose ?? null, attemptId: request.attemptId ?? null, usageEventId: claim.usageEventId },
      },
    ),
    savePauses: saveAiSlotPauses,
    parse: request.parse,
    ...(request.modelOrder ? { modelOrder: request.modelOrder } : {}),
    ...(request.providers ? { providers: request.providers } : {}),
  });
}
