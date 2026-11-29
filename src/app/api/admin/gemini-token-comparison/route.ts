import { NextResponse } from "next/server";
import {
  estimateGeminiInputTokens,
  geminiModel,
} from "@/server/gemini/gemini-request";
import { estimateGeminiImageTokens } from "@/server/gemini/image-token-estimate";
import { geminiJobEvaluationGenerationConfig } from "@/server/gemini/job-evaluation-config";
import type { GeminiApiLimits } from "@/lib/gemini-usage";
import { aiModels, aiRequestTooLarge, aiSlotId, applyAiTokenFactor } from "@/server/gemini/ai-models";
import { buildGroqChatBody, estimateGroqInputTokens, readAiReplyUsage } from "@/server/gemini/ai-reply";

const maxPromptCharacters = 750_000;
// Vercel caps request bodies near 4.5 MB and base64 adds about a third, so images stay under 3 MB.
const maxImageBytes = 3 * 1024 * 1024;
const imageMimeTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);

type ComparisonImage = { mimeType: string; data: string; width: number | null; height: number | null };

function readComparisonImage(value: unknown): ComparisonImage | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || typeof value.mimeType !== "string" || typeof value.data !== "string") return "invalid";
  if (!imageMimeTypes.has(value.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return "invalid";
  if (Math.floor((value.data.length * 3) / 4) > maxImageBytes) return "invalid";
  const dimension = (side: unknown) =>
    typeof side === "number" && Number.isSafeInteger(side) && side > 0 && side <= 100_000 ? side : null;
  return { mimeType: value.mimeType, data: value.data, width: dimension(value.width), height: dimension(value.height) };
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isComparisonEnabled()) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const { getCurrentUser } = await import("@/lib/session");
  const currentUser = await getCurrentUser();
  if (!currentUser || currentUser.role !== "super_admin") {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const image = isRecord(body) ? readComparisonImage(body.image) : "invalid";
  if (image === "invalid") {
    return NextResponse.json(
      { error: "The image must be a PNG, JPEG, WebP, HEIC, or HEIF file of 3 MB or less." },
      { status: 400 },
    );
  }
  // A prompt, an image, or both: at least one is required.
  if (
    !isRecord(body) ||
    typeof (body.prompt ?? "") !== "string" ||
    String(body.prompt ?? "").length > maxPromptCharacters ||
    (String(body.prompt ?? "").trim().length === 0 && !image)
  ) {
    return NextResponse.json(
      { error: `Enter a prompt of up to ${maxPromptCharacters.toLocaleString()} characters, choose an image, or both.` },
      { status: 400 },
    );
  }

  if (body.provider === "groq") {
    if (image) {
      return NextResponse.json({ error: "Groq counts text only. Remove the image to compare with Groq." }, { status: 400 });
    }
    return compareWithGroq(String(body.prompt ?? ""));
  }

  const {
    acquireGeminiKey,
    getGeminiApiKeyHash,
    getGeminiApiKeys,
    getGeminiApiLimits,
    releaseGeminiKey,
  } = await import("@/lib/gemini-usage");
  const apiKeys = getGeminiApiKeys();
  if (apiKeys.length === 0) {
    return NextResponse.json(
      { error: "No Gemini API key is configured on Vercel." },
      { status: 503 },
    );
  }

  const prompt = String(body.prompt ?? "");
  const imageEstimate = image ? estimateGeminiImageTokens(image.width ?? 0, image.height ?? 0) : null;
  const localEstimate = estimateGeminiInputTokens(
    prompt,
    geminiJobEvaluationGenerationConfig,
  ) + (imageEstimate ?? 0);
  const limits = await getGeminiApiLimits();
  const selectedKey = await selectTrackedGeminiKey(apiKeys, limits, acquireGeminiKey);
  if (!selectedKey) {
    return NextResponse.json(
      { error: "All Gemini keys are busy or at their QTS usage limits." },
      { status: 503 },
    );
  }

  let googleCount: number;
  try {
    googleCount = await requestGoogleTokenCount(selectedKey.apiKey, prompt, image);
  } catch (error) {
    console.error(
      "Temporary Gemini token comparison failed.",
      error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json(
      { error: "Google token counting failed. Check the Vercel function log." },
      { status: 502 },
    );
  } finally {
    await releaseGeminiKey(selectedKey.apiKey, selectedKey.leaseId);
  }
  const difference = localEstimate - googleCount;
  const differencePercent =
    googleCount === 0 ? 0 : Number(((difference / googleCount) * 100).toFixed(2));

  return NextResponse.json({
    provider: "gemini",
    localEstimate,
    googleCount,
    difference,
    differencePercent,
    safe: localEstimate >= googleCount,
    imageEstimate,
    imageSize: image?.width && image.height ? `${image.width} × ${image.height}` : null,
    keyNumber: selectedKey.keyIndex + 1,
    keyHashPrefix: getGeminiApiKeyHash(selectedKey.apiKey).slice(0, 10),
  });
}

const groqCalibrationModel = aiModels.find((model) => model.provider === "groq");

/**
 * The same comparison for Groq (2026-11-29). Groq has no counting endpoint, so this sends one chat
 * request with the live system wording, allowed one reply token and no JSON mode (JSON mode would
 * refuse a one-token reply), and reads Groq's exact prompt count from its usage. The key is taken
 * the same way live requests take one: its slot's lease, then the reserve that checks the limits.
 * The call is recorded with purpose "calibration"; the prompt itself is not saved.
 */
async function compareWithGroq(prompt: string): Promise<NextResponse> {
  if (!groqCalibrationModel) return NextResponse.json({ error: "No Groq model is set up in QTS." }, { status: 503 });
  const modelId = groqCalibrationModel.id;
  const { acquireAiSlot, getGeminiApiKeyHash, getGroqApiKeys, releaseAiSlot, requestGeminiApi, reserveAiSlot } = await import("@/lib/gemini-usage");
  const { readAiSettings } = await import("@/server/gemini/ai-store");
  const { groqChatUrl } = await import("@/server/gemini/ai-call");
  const apiKeys = getGroqApiKeys();
  if (apiKeys.length === 0) {
    return NextResponse.json({ error: "No Groq API key is configured on Vercel." }, { status: 503 });
  }
  const contents = [{ role: "user" as const, parts: [{ text: prompt }] }];
  const localEstimate = estimateGroqInputTokens(contents);
  const { limits: allLimits, pauses, tokenFactors } = await readAiSettings();
  const limits = allLimits[modelId];
  const factor = tokenFactors[modelId];
  const adjustedEstimate = applyAiTokenFactor(localEstimate, factor);
  if (aiRequestTooLarge(limits, adjustedEstimate)) {
    return NextResponse.json({ error: "This prompt is over the Groq token limits set on the Usage limits tab." }, { status: 400 });
  }

  for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex += 1) {
    const apiKey = apiKeys[keyIndex];
    const keyHash = getGeminiApiKeyHash(apiKey);
    const slotId = aiSlotId(keyHash, modelId);
    const pause = pauses[slotId];
    if (pause && Date.parse(pause.until) > Date.now()) continue;
    const leaseId = await acquireAiSlot(slotId, limits);
    if (!leaseId) continue;
    try {
      const usageEventId = await reserveAiSlot(slotId, leaseId, adjustedEstimate, limits);
      if (!usageEventId) continue;
      const response = await requestGeminiApi(
        apiKey,
        "generate_content",
        groqChatUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            ...buildGroqChatBody(modelId, contents, 0),
            max_completion_tokens: 1,
            response_format: undefined,
          }),
          signal: AbortSignal.timeout(20_000),
          cache: "no-store",
        },
        { local: localEstimate },
        slotId,
        { provider: "groq", modelId, purpose: "calibration", usageEventId },
      );
      const usage = response.ok ? readAiReplyUsage("groq", response.body) : null;
      if (!usage) {
        return NextResponse.json(
          { error: response.ok ? "Groq's reply had no token count." : `Groq returned HTTP ${response.status}. Open the call on the list for details.` },
          { status: 502 },
        );
      }
      const exactCount = usage.sent;
      const difference = adjustedEstimate - exactCount;
      return NextResponse.json({
        provider: "groq",
        localEstimate,
        factor,
        adjustedEstimate,
        googleCount: exactCount,
        difference,
        differencePercent: exactCount === 0 ? 0 : Number(((difference / exactCount) * 100).toFixed(2)),
        suggestedFactor: localEstimate === 0 ? null : Number((exactCount / localEstimate).toFixed(2)),
        safe: adjustedEstimate >= exactCount,
        imageEstimate: null,
        imageSize: null,
        keyNumber: keyIndex + 1,
        keyHashPrefix: keyHash.slice(0, 10),
      });
    } catch (error) {
      console.error("Groq token comparison failed.", error instanceof Error ? error.name : "Unknown error");
      return NextResponse.json({ error: "Groq could not be reached. Check the Vercel function log." }, { status: 502 });
    } finally {
      await releaseAiSlot(slotId, leaseId);
    }
  }
  return NextResponse.json({ error: "All Groq keys are busy, paused or at their QTS usage limits." }, { status: 503 });
}

async function selectTrackedGeminiKey(
  apiKeys: string[],
  limits: GeminiApiLimits,
  acquireKey: (apiKey: string, limits: GeminiApiLimits) => Promise<string | null>,
): Promise<{
  apiKey: string;
  keyIndex: number;
  leaseId: string;
} | null> {
  for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex += 1) {
    const apiKey = apiKeys[keyIndex];
    const leaseId = await acquireKey(apiKey, limits);
    if (!leaseId) continue;
    return { apiKey, keyIndex, leaseId };
  }
  return null;
}

function isComparisonEnabled(): boolean {
  return (
    process.env.VERCEL === "1" &&
    process.env.VERCEL_ENV === "production" &&
    process.env.ENABLE_GEMINI_TOKEN_COMPARISON === "true"
  );
}

function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}

async function requestGoogleTokenCount(
  apiKey: string,
  prompt: string,
  image: ComparisonImage | null,
): Promise<number> {
  const { recordGeminiApiCall, requestGeminiApi } = await import("@/lib/gemini-usage");
  const parts = [
    ...(prompt.trim() ? [{ text: prompt }] : []),
    ...(image ? [{ inlineData: { mimeType: image.mimeType, data: image.data } }] : []),
  ];
  await recordGeminiApiCall(apiKey, "count_tokens");
  const response = await requestGeminiApi(
    apiKey,
    "count_tokens",
    `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:countTokens`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        generateContentRequest: {
          model: `models/${geminiModel}`,
          contents: [{ role: "user", parts }],
          generationConfig: geminiJobEvaluationGenerationConfig,
        },
      }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error(`Gemini CountTokens returned HTTP ${response.status}.`);
  }

  let data: unknown;
  try {
    data = JSON.parse(response.body) as unknown;
  } catch {
    throw new Error("Gemini CountTokens returned invalid JSON.");
  }
  if (
    !isRecord(data) ||
    typeof data.totalTokens !== "number" ||
    !Number.isSafeInteger(data.totalTokens) ||
    data.totalTokens < 0
  ) {
    throw new Error("Gemini CountTokens returned an invalid token count.");
  }
  return data.totalTokens;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
