import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import {
  applyAttempts,
  geminiApiCallLogs,
  geminiKeyBusyLeases,
  jobs,
} from "@/db/schema";
import { db } from "@/lib/db";
import {
  getGeminiApiKeyHash,
  getGeminiApiKeys,
  getGroqApiKeys,
  removeOldGeminiApiCallLogs,
} from "@/lib/gemini-usage";
import { requireUser } from "@/lib/session";
import { LinkButton } from "@/app/ui/button";
import { PageHeader } from "@/app/ui/page-header";
import { PaginatedTable } from "@/app/components/paginated-table";
import { AiLimitsForm } from "./model-limits-form";
import { CallsTable, type CallTag } from "./calls-table";
import { ModelTestPanel } from "./model-test-panel";
import { TokenComparisonForm } from "./token-comparison-form";
import { TokenCountModeForm } from "./token-count-mode-form";
import { TokenFactorsForm, type ModelEstimateCheck } from "./token-factors-form";
import { ResponseDetailsButton } from "./response-details";
import { ZoneClock } from "@/app/components/zone-clock";
import { getGeminiTokenCountMode } from "@/server/gemini/token-count-mode";
import {
  aiModelLabel,
  aiModels,
  aiSlotId,
  describeAiSlot,
  emptyAiSlotUsage,
  parseAiSlotId,
  type AiModelId,
  type AiProvider,
} from "@/server/gemini/ai-models";
import { readAiReplyUsage } from "@/server/gemini/ai-reply";
import { readAiSettings, readAiSlotUsage, readAiTokenFactors } from "@/server/gemini/ai-store";
import { isModelTestAllowed } from "@/server/gemini/model-test";
import { modelTestKeyId, readModelTestState } from "@/server/gemini/model-test-store";

export const instant = false;

type GeminiUsageTab = "limits" | "responses" | "test";

const GEMINI_USAGE_TABS: { id: GeminiUsageTab; label: string; description: string }[] = [
  { id: "limits", label: "Usage limits & key status", description: "Per-key limits and each key's current usage." },
  { id: "responses", label: "Google responses & calibration", description: "Today's Gemini and Groq calls, exact tokens and calibration." },
  { id: "test", label: "Model test", description: "How many calls each key and model can make." },
];

export default async function GeminiUsagePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const currentUser = await requireUser();
  if (currentUser.role !== "super_admin") redirect("/");
  // Old Google response records (3+ Pacific days ago) are cleaned up only when a Super Admin visits,
  // after the page is sent: the list shows today's records only, so nothing on it waits for this.
  after(removeOldGeminiApiCallLogs);
  // Sub tabs are links (?tab=responses), so each tab is server-rendered and can be bookmarked.
  const requestedTab = (await searchParams).tab;
  const activeTab: GeminiUsageTab = requestedTab === "responses" || requestedTab === "test" ? requestedTab : "limits";

  const keys = getGeminiApiKeys();
  const groqKeys = getGroqApiKeys();
  const keyHashes = keys.map(getGeminiApiKeyHash);
  const groqKeyHashes = groqKeys.map(getGeminiApiKeyHash);
  const hashesOf = (provider: AiProvider) => (provider === "groq" ? groqKeyHashes : keyHashes);
  const slotIds = aiModels.flatMap((model) => hashesOf(model.provider).map((hash) => aiSlotId(hash, model.id)));
  const pacificDayStart = sql`
    date_trunc('day', now() at time zone 'America/Los_Angeles')
      at time zone 'America/Los_Angeles'
  `;
  // A call that has both QTS's own estimate and the exact prompt count (2026-11-29).
  const comparable = sql`${geminiApiCallLogs.localInputTokens} is not null and ${geminiApiCallLogs.sentTokens} > 0`;
  // Each tab loads only the data it shows, all of it at once (one wait).
  // Calls before the switch to key + model slots were filed under the key alone.
  const logKeys = [...keyHashes, ...groqKeyHashes, ...slotIds];
  const showCalls = logKeys.length > 0 && activeTab === "responses";
  const todaysCalls = and(
    inArray(geminiApiCallLogs.keyHash, logKeys),
    gte(geminiApiCallLogs.startedAt, pacificDayStart),
  );
  const [tokenCountMode, modelTest, [aiSettings, slotUsage], recentApiCalls, busyRows, tokenFactors, tokenTotalRows] = await Promise.all([
    activeTab === "responses" ? getGeminiTokenCountMode() : Promise.resolve("local" as const),
    activeTab === "test" ? readModelTestState() : Promise.resolve(null),
    activeTab === "limits"
      ? Promise.all([readAiSettings(), readAiSlotUsage(slotIds)])
      : Promise.resolve([null, new Map<string, typeof emptyAiSlotUsage>()] as const),
    logKeys.length && activeTab === "responses"
    ? db
        .select({
          id: geminiApiCallLogs.id,
          keyHash: geminiApiCallLogs.keyHash,
          operation: geminiApiCallLogs.operation,
          status: geminiApiCallLogs.status,
          httpStatus: geminiApiCallLogs.httpStatus,
          // Only the few fields the reason line reads (readCallReason), not the whole reply (up to 1 MB
          // each, 100 rows): the details window loads the full reply when it opens (2026-11-28). A reply
          // that is not JSON comes back as "-", which reads as "not JSON" as before.
          responseBody: sql<string | null>`case
            when ${geminiApiCallLogs.responseBody} is null then null
            when not pg_input_is_valid(${geminiApiCallLogs.responseBody}, 'jsonb') then '-'
            else (select jsonb_strip_nulls(jsonb_build_object(
              'error', b->'error',
              'totalTokens', b->'totalTokens',
              'choices', case when jsonb_typeof(b->'choices') = 'array' then jsonb_build_array(jsonb_build_object('finish_reason', b#>'{choices,0,finish_reason}')) end,
              'usage', case when b ? 'usage' then jsonb_build_object('prompt_tokens', b#>'{usage,prompt_tokens}', 'completion_tokens', b#>'{usage,completion_tokens}', 'total_tokens', b#>'{usage,total_tokens}') end,
              'promptFeedback', case when b ? 'promptFeedback' then jsonb_build_object('blockReason', b#>'{promptFeedback,blockReason}') end,
              'candidates', case when jsonb_typeof(b->'candidates') = 'array' then jsonb_build_array(jsonb_build_object('finishReason', b#>'{candidates,0,finishReason}')) end,
              'usageMetadata', case when b ? 'usageMetadata' then jsonb_build_object(
                'promptTokenCount', b#>'{usageMetadata,promptTokenCount}',
                'candidatesTokenCount', b#>'{usageMetadata,candidatesTokenCount}',
                'thoughtsTokenCount', b#>'{usageMetadata,thoughtsTokenCount}',
                'totalTokenCount', b#>'{usageMetadata,totalTokenCount}'
              ) end
            ))::text from (select ${geminiApiCallLogs.responseBody}::jsonb as b) as reply)
          end`,
          responseTruncated: geminiApiCallLogs.responseTruncated,
          errorMessage: geminiApiCallLogs.errorMessage,
          durationMs: geminiApiCallLogs.durationMs,
          localInputTokens: geminiApiCallLogs.localInputTokens,
          geminiInputTokens: geminiApiCallLogs.geminiInputTokens,
          // The exact usage from the reply and what asked for the call (2026-11-29).
          provider: geminiApiCallLogs.provider,
          modelId: geminiApiCallLogs.modelId,
          sentTokens: geminiApiCallLogs.sentTokens,
          receivedTokens: geminiApiCallLogs.receivedTokens,
          totalTokens: geminiApiCallLogs.totalTokens,
          purpose: geminiApiCallLogs.purpose,
          jobTitle: jobs.jobTitle,
          company: jobs.company,
          startedAt: geminiApiCallLogs.startedAt,
        })
        .from(geminiApiCallLogs)
        // An attempt may already be cleaned up; the call is still listed, without its job.
        .leftJoin(applyAttempts, eq(applyAttempts.id, geminiApiCallLogs.attemptId))
        .leftJoin(jobs, eq(jobs.id, applyAttempts.jobId))
        .where(todaysCalls)
        .orderBy(desc(geminiApiCallLogs.startedAt))
        .limit(100)
    : Promise.resolve([]),
    slotIds.length && activeTab === "limits"
    ? db
        .select({ slotId: geminiKeyBusyLeases.keyHash })
        .from(geminiKeyBusyLeases)
        .where(
          and(
            inArray(geminiKeyBusyLeases.keyHash, slotIds),
            gte(geminiKeyBusyLeases.expiresAt, sql`now()`),
          ),
        )
    : Promise.resolve([]),
    activeTab === "responses" ? readAiTokenFactors() : Promise.resolve(null),
    // Today's totals per slot in one grouped read (2026-11-29). Only calls made since migration 0109
    // carry exact counts; ratioSum adds up (local - exact) / exact for the per-model average.
    showCalls
    ? db
        .select({
          slotId: geminiApiCallLogs.keyHash,
          calls: sql<number>`count(*)::integer`.mapWith(Number),
          exactCalls: sql<number>`count(${geminiApiCallLogs.sentTokens})::integer`.mapWith(Number),
          sent: sql<number>`coalesce(sum(${geminiApiCallLogs.sentTokens}), 0)::bigint`.mapWith(Number),
          received: sql<number>`coalesce(sum(${geminiApiCallLogs.receivedTokens}), 0)::bigint`.mapWith(Number),
          total: sql<number>`coalesce(sum(${geminiApiCallLogs.totalTokens}), 0)::bigint`.mapWith(Number),
          comparedCalls: sql<number>`(count(*) filter (where ${comparable}))::integer`.mapWith(Number),
          ratioSum: sql<number>`coalesce(sum((${geminiApiCallLogs.localInputTokens} - ${geminiApiCallLogs.sentTokens})::float8 / ${geminiApiCallLogs.sentTokens}) filter (where ${comparable}), 0)`.mapWith(Number),
          comparedLocal: sql<number>`coalesce(sum(${geminiApiCallLogs.localInputTokens}) filter (where ${comparable}), 0)::bigint`.mapWith(Number),
          comparedSent: sql<number>`coalesce(sum(${geminiApiCallLogs.sentTokens}) filter (where ${comparable}), 0)::bigint`.mapWith(Number),
        })
        .from(geminiApiCallLogs)
        .where(and(todaysCalls, eq(geminiApiCallLogs.operation, "generate_content")))
        .groupBy(geminiApiCallLogs.keyHash)
    : Promise.resolve([]),
  ]);
  const keyNameByHash = new Map([
    ...keyHashes.map((hash, index) => [hash, `Key ${index + 1}`] as const),
    ...groqKeyHashes.map((hash, index) => [hash, `Groq ${index + 1}`] as const),
  ]);
  const busySlots = new Set(busyRows.map((row) => row.slotId));

  // Per key, per model and overall, from the per-slot rows (2026-11-29).
  type TokenTotals = { calls: number; exactCalls: number; sent: number; received: number; total: number };
  const emptyTotals = (): TokenTotals => ({ calls: 0, exactCalls: 0, sent: 0, received: 0, total: 0 });
  const addTotals = (into: TokenTotals, row: TokenTotals) => {
    into.calls += row.calls;
    into.exactCalls += row.exactCalls;
    into.sent += row.sent;
    into.received += row.received;
    into.total += row.total;
  };
  const totalsByKey = new Map<string, TokenTotals>();
  const overallTotals = emptyTotals();
  const estimateByModel = new Map<string, { calls: number; ratioSum: number; local: number; sent: number }>();
  for (const row of tokenTotalRows) {
    const slot = parseAiSlotId(row.slotId);
    const keyTotals = totalsByKey.get(slot.keyHash) ?? emptyTotals();
    addTotals(keyTotals, row);
    totalsByKey.set(slot.keyHash, keyTotals);
    addTotals(overallTotals, row);
    if (slot.modelId && row.comparedCalls > 0) {
      const check = estimateByModel.get(slot.modelId) ?? { calls: 0, ratioSum: 0, local: 0, sent: 0 };
      check.calls += row.comparedCalls;
      check.ratioSum += row.ratioSum;
      check.local += row.comparedLocal;
      check.sent += row.comparedSent;
      estimateByModel.set(slot.modelId, check);
    }
  }
  const estimateChecks: Partial<Record<AiModelId, ModelEstimateCheck>> = {};
  for (const model of aiModels) {
    const check = estimateByModel.get(model.id);
    if (!check) continue;
    estimateChecks[model.id] = {
      calls: check.calls,
      averageDifferencePercent: check.calls ? (check.ratioSum / check.calls) * 100 : null,
      suggestedFactor: check.local > 0 ? Math.round((check.sent / check.local) * 100) / 100 : null,
    };
  }
  const totalsRows = [
    ...[...keyHashes, ...groqKeyHashes]
      .filter((hash) => totalsByKey.has(hash))
      .map((hash) => ({ id: hash, label: keyNameByHash.get(hash) ?? "Key ?", prefix: hash.slice(0, 10), totals: totalsByKey.get(hash) ?? emptyTotals() })),
    ...(tokenTotalRows.length ? [{ id: "overall", label: "All keys", prefix: "", totals: overallTotals }] : []),
  ];
  const providerOfModel = (modelId: string | null): AiProvider | null =>
    aiModels.find((model) => model.id === modelId)?.provider ?? null;
  const statusAt = modelTest?.readAt ?? await currentTime();

  function keyStatusTable(title: string, provider: AiProvider) {
    if (!aiSettings) return null;
    const settings = aiSettings;
    const models = aiModels.filter((model) => model.provider === provider);
    const hashes = hashesOf(provider);
    if (!hashes.length) return null;
    return (
      <div className="min-w-0" key={provider}>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{title}</h3>
        {/* One-line rows (key name + hash, then "used" + status side by side) so a page of keys fits on screen. */}
        <PaginatedTable
          alignMiddle
          columns={[
            { label: "API key", className: "w-[30%]" },
            ...models.map((model) => ({ label: model.label })),
          ]}
          emptyMessage="No API keys configured"
          rows={hashes.map((hash) => ({
            id: hash,
            cells: [
              <div className="flex flex-wrap items-baseline gap-x-2" key="key">
                <span className="font-semibold">{keyNameByHash.get(hash)}</span>
                <span className="font-mono text-xs text-slate-500">{hash.slice(0, 10)}</span>
              </div>,
              ...models.map((model) => {
                const slotId = aiSlotId(hash, model.id);
                const view = describeAiSlot(
                  settings.limits[model.id],
                  slotUsage.get(slotId) ?? emptyAiSlotUsage,
                  settings.pauses[slotId],
                  busySlots.has(slotId),
                  statusAt,
                );
                return (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1" key={model.id}>
                    <span className="font-semibold tabular-nums text-slate-800">{view.used}</span>
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${slotToneClass[view.tone]}`}>
                      {view.status}
                    </span>
                  </div>
                );
              }),
            ],
          }))}
        />
      </div>
    );
  }

  return (
    <main className="py-1 text-slate-900">
      <div>
        {/* 2026-12-05: no Settings button; on the responses tab Refresh sits beside the calls search instead. */}
        <PageHeader
          actions={
            activeTab === "responses"
              ? undefined
              : <LinkButton href={`/settings/gemini-usage?tab=${activeTab}`} variant="secondary">Refresh</LinkButton>
          }
          title="Gemini usage"
        />

        {/* Stays under the fixed workspace header (60px below 640px, 64px above) while the page scrolls. */}
        <div className="sticky top-[60px] z-30 -mx-1 mb-4 flex flex-col gap-3 bg-surface/95 px-1 py-2 backdrop-blur sm:top-16 sm:flex-row sm:items-stretch">
        <ZoneClock className="sm:w-52" label="Pacific time" timeZone="America/Los_Angeles" />
        <nav aria-label="Gemini usage sections" className="flex min-w-0 flex-1 flex-wrap gap-1 rounded-card border border-line bg-card p-1 shadow-sm">
          {GEMINI_USAGE_TABS.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`min-w-0 flex-1 rounded-control px-4 py-2.5 text-left transition-colors sm:min-w-[14rem] ${
                  active
                    ? "bg-primary text-white shadow-sm"
                    : "text-fg-muted hover:bg-line-soft hover:text-fg"
                }`}
                href={`/settings/gemini-usage?tab=${tab.id}`}
                key={tab.id}
              >
                <span className="block text-sm font-semibold">{tab.label}</span>
                <span className={`mt-0.5 block text-xs ${active ? "text-white/75" : "text-fg-faint"}`}>
                  {tab.description}
                </span>
              </Link>
            );
          })}
        </nav>
        </div>

        {modelTest ? (
          <ModelTestPanel
            enabled={isModelTestAllowed(process.env)}
            initialRun={modelTest.run}
            initialSettings={modelTest.settings}
            keys={[
              ...keys.map((key, index) => ({ number: index + 1, keyId: modelTestKeyId(key), prefix: keyHashes[index].slice(0, 10), provider: "gemini" as const })),
              ...groqKeys.map((key, index) => ({ number: index + 1, keyId: modelTestKeyId(key), prefix: groqKeyHashes[index].slice(0, 10), provider: "groq" as const })),
            ]}
            serverNow={modelTest.readAt}
          />
        ) : activeTab === "limits" ? (
        <>
        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <h2 className="mb-4 text-sm font-semibold text-slate-800">Limits per model</h2>
          {aiSettings ? <AiLimitsForm limits={aiSettings.limits} /> : null}
        </section>

        <h2 className="mb-3 text-sm font-semibold text-slate-800">Status of each key and model today</h2>
        {keys.length === 0 && groqKeys.length === 0 ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">
            No Gemini or Groq API keys are configured on the server.
          </section>
        ) : (
          // Gemini on the left, Groq on the right (each keeps its own pager); one column on narrow screens.
          <div className="mb-6 grid items-start gap-4 xl:grid-cols-2">
            {keyStatusTable("Gemini keys", "gemini")}
            {keyStatusTable("Groq keys", "groq")}
          </div>
        )}
        </>
        ) : (
        <>
        {/* 2026-12-05: Tokens today on the left; counting mode and the local estimate on the right. */}
        <div className="mb-6 grid items-start gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-slate-800">Tokens today</h2>
            <p className="mt-1 text-xs text-slate-500">
              Exact counts since the Pacific day began (when the daily limits reset). Sent is the prompt; received is the reply with any thinking.
            </p>
          </div>
          <PaginatedTable
            alignMiddle
            columns={[
              { label: "API key", className: "w-[28%]" },
              { label: "Calls", className: "w-[12%]" },
              { label: "With exact count", className: "w-[15%]" },
              { label: "Sent", className: "w-[15%]" },
              { label: "Received", className: "w-[15%]" },
              { label: "Total", className: "w-[15%]" },
            ]}
            emptyMessage="No calls recorded today."
            rows={totalsRows.map((row) => ({
              id: row.id,
              cells: [
                <div className="flex flex-wrap items-baseline gap-x-2" key="key">
                  <span className={row.id === "overall" ? "font-bold text-slate-900" : "font-semibold"}>{row.label}</span>
                  {row.prefix ? <span className="font-mono text-xs text-slate-500">{row.prefix}</span> : null}
                </div>,
                <span className="tabular-nums" key="calls">{row.totals.calls.toLocaleString()}</span>,
                <span className="tabular-nums" key="exact">{row.totals.exactCalls.toLocaleString()}</span>,
                <span className="tabular-nums" key="sent">{row.totals.sent.toLocaleString()}</span>,
                <span className="tabular-nums" key="received">{row.totals.received.toLocaleString()}</span>,
                <strong className="font-semibold tabular-nums" key="total">{row.totals.total.toLocaleString()}</strong>,
              ],
            }))}
          />
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <TokenCountModeForm mode={tokenCountMode} />
          </section>
          {tokenFactors ? (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-slate-800">Local token estimate per model</h2>
              <TokenFactorsForm checks={estimateChecks} factors={tokenFactors} />
            </section>
          ) : null}
        </div>
        </div>
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-800">
              Gemini and Groq calls today
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Latest 100 requests today, in Pacific time. Open ⓘ for the date, local tokens, full reason and reply. Records from three or more days ago are removed when a Super Admin opens this page; prompts and API keys are not stored.
            </p>
          </div>
          {/* One line per call (2026-12-05): date, local tokens, operation and the full reason are in Details. */}
          <CallsTable
            toolbar={<LinkButton href="/settings/gemini-usage?tab=responses" size="sm" variant="secondary">Refresh</LinkButton>}
            columns={[
              { label: "No", className: "w-[3%]" },
              { label: "Time", className: "w-[7%]" },
              { label: "API key", className: "w-[12%]" },
              { label: "Asked by", className: "w-[20%]" },
              { label: "Result", className: "w-[24%]" },
              { label: "Sent", className: "w-[8%]" },
              { label: "Received", className: "w-[7%]" },
              { label: "Total", className: "w-[7%]" },
              { label: "Time taken", className: "w-[6%]" },
              { label: "Details", className: "w-[6%]" },
            ]}
            emptyMessage={keys.length ? "No Google API requests recorded today." : "Configure a Gemini API key to see responses."}
            rows={recentApiCalls.map((call, index) => {
              const startedDate = new Intl.DateTimeFormat("en-US", {
                dateStyle: "medium",
                timeZone: "America/Los_Angeles",
              }).format(call.startedAt);
              const startedTime = new Intl.DateTimeFormat("en-US", {
                timeStyle: "medium",
                timeZone: "America/Los_Angeles",
              }).format(call.startedAt);
              const slot = parseAiSlotId(call.keyHash);
              const keyLabel = [keyNameByHash.get(slot.keyHash) ?? "Key ?", ...(slot.modelId ? [aiModelLabel(slot.modelId)] : []), slot.keyHash.slice(0, 10)].join(" · ");
              const operationLabel = call.operation === "count_tokens" ? "CountTokens" : "GenerateContent";
              // Exact counts from the reply (2026-11-29). Calls from before then have none saved, so
              // they are read from the stored reply; CountTokens' own count is the last resort.
              const provider: AiProvider = call.provider === "groq" || call.provider === "gemini"
                ? call.provider
                : providerOfModel(call.modelId ?? slot.modelId) ?? (groqKeyHashes.includes(slot.keyHash) ? "groq" : "gemini");
              const replyUsage = call.operation === "generate_content" && call.sentTokens === null && call.responseBody
                ? readAiReplyUsage(provider, call.responseBody)
                : null;
              const exactSent = call.sentTokens ?? replyUsage?.sent ?? call.geminiInputTokens;
              const received = call.receivedTokens ?? replyUsage?.received ?? null;
              const total = call.totalTokens ?? replyUsage?.total ?? null;
              const askedBy = purposeLabel[call.purpose ?? ""] ?? (call.purpose ? call.purpose : "—");
              const jobLabel = call.jobTitle ? [call.jobTitle, call.company].filter(Boolean).join(" · ") : null;
              const durationLabel = call.durationMs === null ? "—" : `${call.durationMs.toLocaleString()} ms`;
              const reason = readCallReason(call);
              const statusLabel = call.status === "http_success"
                ? `HTTP ${call.httpStatus} · success`
                : call.status === "http_error"
                  ? `HTTP ${call.httpStatus} · provider error`
                  : call.status === "network_error"
                    ? "No HTTP response · network error"
                    : "Request pending";
              const ok = call.status === "http_success";
              const resultCode = call.httpStatus
                ? String(call.httpStatus)
                : call.status === "network_error" ? "No response" : "Pending";
              const keyShort = [keyNameByHash.get(slot.keyHash) ?? "Key ?", ...(provider === "gemini" && slot.modelId ? [aiModelLabel(slot.modelId)] : [])].join(" · ");
              const askedLine = jobLabel ? `${askedBy} · ${jobLabel}` : askedBy;
              const tags: CallTag[] = [provider, ...(ok ? [] : ["error" as const])];
              return {
                id: call.id,
                tags,
                search: { key: keyLabel, asked: `${askedLine} ${operationLabel}`, result: `${statusLabel} ${reason}` },
                cells: [
                  <span className="text-xs text-slate-500" key="number">{index + 1}</span>,
                  <strong className="whitespace-nowrap font-semibold tabular-nums text-slate-900" key="time" title={`${startedDate}, ${startedTime} (Pacific)`}>
                    {startedTime}
                  </strong>,
                  <span className="block truncate whitespace-nowrap font-mono text-xs" key="key" title={keyLabel}>{keyShort}</span>,
                  <div className="max-w-[22rem] truncate text-xs" key="asked" title={`${askedLine} · ${operationLabel}`}>
                    <span className="font-semibold text-slate-800">{askedBy}</span>
                    {jobLabel ? <span className="text-slate-500"> · {jobLabel}</span> : null}
                  </div>,
                  <div className="flex max-w-[26rem] min-w-0 items-center gap-2 text-xs" key="result" title={`${statusLabel} · ${reason}`}>
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
                    <span className={`shrink-0 font-semibold tabular-nums ${ok ? "text-emerald-700" : "text-rose-700"}`}>{resultCode}</span>
                    <span className="sr-only">{statusLabel}</span>
                    <span className="min-w-0 truncate text-slate-600">{reason}</span>
                  </div>,
                  <TokenCount
                    compareTo={call.localInputTokens}
                    key="exact-sent"
                    value={exactSent}
                  />,
                  <TokenCount key="received" value={received} />,
                  <TokenCount key="total" value={total} />,
                  <span className="whitespace-nowrap text-xs tabular-nums" key="duration" title={durationLabel}>
                    {call.durationMs === null ? "—" : `${(call.durationMs / 1000).toFixed(1)} s`}
                  </span>,
                  <ResponseDetailsButton
                    call={{
                      id: call.id,
                      summary: [
                        { label: "Time (Pacific)", value: `${startedDate}, ${startedTime}` },
                        { label: "API key", value: keyLabel },
                        { label: "Operation", value: operationLabel },
                        { label: "Asked by", value: jobLabel ? `${askedBy} · ${jobLabel}` : askedBy },
                        { label: "Result", value: statusLabel },
                        { label: "Duration", value: durationLabel },
                        { label: "Local tokens", value: call.localInputTokens?.toLocaleString() ?? "—" },
                        { label: "Gemini tokens", value: call.geminiInputTokens?.toLocaleString() ?? "—" },
                        { label: "Exact sent", value: exactSent?.toLocaleString() ?? "—" },
                        { label: "Received", value: received?.toLocaleString() ?? "—" },
                        { label: "Total", value: total?.toLocaleString() ?? "—" },
                      ],
                      reason,
                      responseTruncated: call.responseTruncated,
                      errorMessage: call.errorMessage,
                    }}
                    key="response"
                  />,
                ],
              };
            })}
          />
        </section>
        {/* Folded by default (2026-12-05); opening it shows the same calibration form. */}
        <details className="group mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-4 text-sm font-semibold text-slate-800 [&::-webkit-details-marker]:hidden">
            <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">▸</span>
            Token calibration test
          </summary>
          <div className="px-5 pb-5">
            {process.env.VERCEL === "1" &&
            process.env.VERCEL_ENV === "production" &&
            process.env.ENABLE_GEMINI_TOKEN_COMPARISON === "true" ? (
              <TokenComparisonForm />
            ) : (
              <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-600">
                <h2 className="text-sm font-semibold text-slate-800">Gemini token calibration</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Available on the production deployment when <code>ENABLE_GEMINI_TOKEN_COMPARISON=true</code> is set in Vercel.
                </p>
              </section>
            )}
          </div>
        </details>
        </>
        )}
      </div>
    </main>
  );
}

const slotToneClass = {
  ok: "bg-emerald-50 text-emerald-700",
  busy: "bg-amber-50 text-amber-700",
  out: "bg-slate-100 text-slate-600",
  problem: "bg-rose-50 text-rose-700",
} as const;

/** The status column's "now", outside the component so that it stays a pure render. */
async function currentTime(): Promise<number> {
  return Date.now();
}

/** What asked for a call, as saved on its record since 2026-11-29. */
const purposeLabel: Record<string, string> = {
  apply_answers: "Ask AI (Apply)",
  get_jd: "Get JD",
  model_test: "Model test",
  calibration: "Calibration",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const finishReasonText: Record<string, string> = {
  STOP: "Finished normally",
  MAX_TOKENS: "Cut off at the output token limit",
  SAFETY: "Blocked by safety filters",
  RECITATION: "Blocked for recitation",
  BLOCKLIST: "Blocked by a term blocklist",
  PROHIBITED_CONTENT: "Blocked as prohibited content",
  SPII: "Blocked for personal information",
  MALFORMED_FUNCTION_CALL: "Malformed function call",
  OTHER: "Stopped for another reason",
};

// One readable line saying why a call ended the way it did, so the JSON need not be opened.
function readCallReason(call: {
  status: string;
  operation: string;
  responseBody: string | null;
  responseTruncated: boolean;
  errorMessage: string | null;
}): string {
  if (call.status === "pending") return "Waiting for Google's reply.";
  if (call.status === "network_error") return call.errorMessage ?? "The request failed before Google replied.";
  let body: unknown;
  try {
    body = JSON.parse(call.responseBody ?? "");
  } catch {
    return call.responseTruncated
      ? "Response was over 1 MB and cut off; open the details."
      : "Response was not JSON; open the details.";
  }
  if (!isRecord(body)) return "Response was empty.";
  if (isRecord(body.error)) {
    const status = typeof body.error.status === "string" ? `${body.error.status}: ` : "";
    const message = typeof body.error.message === "string" ? body.error.message : "No error message.";
    return `${status}${message}`;
  }
  if (call.operation === "count_tokens") {
    return typeof body.totalTokens === "number"
      ? `Counted ${body.totalTokens.toLocaleString()} tokens`
      : "No token count in the response.";
  }
  if (Array.isArray(body.choices)) {
    const choice = body.choices[0];
    const finish = isRecord(choice) ? choice.finish_reason : undefined;
    const tokens = isRecord(body.usage) ? body.usage.completion_tokens : undefined;
    return `${finish === "stop" ? "Finished normally" : "Stopped"} (${String(finish)})${typeof tokens === "number" ? ` · ${tokens.toLocaleString()} output tokens` : ""}`;
  }
  const blockReason = isRecord(body.promptFeedback) ? body.promptFeedback.blockReason : undefined;
  if (typeof blockReason === "string") return `Prompt blocked (${blockReason})`;
  const candidate = Array.isArray(body.candidates) ? body.candidates[0] : undefined;
  const finishReason = isRecord(candidate) ? candidate.finishReason : undefined;
  if (typeof finishReason !== "string") return "No reply candidate returned.";
  const outputTokens = isRecord(body.usageMetadata) ? body.usageMetadata.candidatesTokenCount : undefined;
  return `${finishReasonText[finishReason] ?? "Stopped"} (${finishReason})${
    typeof outputTokens === "number" ? ` · ${outputTokens.toLocaleString()} output tokens` : ""
  }`;
}

// A token count, with the local estimate's difference from the exact count when both exist.
function TokenCount({ value, compareTo }: { value: number | null; compareTo?: number | null }) {
  if (value === null) return <span className="text-xs text-slate-400">—</span>;
  const difference = compareTo != null && value > 0 ? Math.round(((compareTo - value) / value) * 100) : null;
  return (
    <span className="whitespace-nowrap text-xs tabular-nums">
      {value.toLocaleString()}
      {difference !== null ? (
        <span
          className={`ml-1 text-[11px] ${Math.abs(difference) <= 25 ? "text-emerald-700" : "text-amber-700"}`}
          title="Local estimate compared with the exact count"
        >
          local {difference > 0 ? "+" : ""}{difference}%
        </span>
      ) : null}
    </span>
  );
}
