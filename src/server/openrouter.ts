import { env } from "cloudflare:workers";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
// Must support structured outputs and pictures. If you change it, check RESERVATION_USD in
// ai-budget.ts. OpenRouter no longer serves anthropic/claude-sonnet-4.
export const OPENROUTER_MODEL = "anthropic/claude-sonnet-5.5";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** `error` is always safe to show the user. */
export type Completion =
  { ok: true; content: string | null; finishReason: unknown } | { ok: false; error: string };

interface CompletionRequest {
  messages: Array<unknown>;
  /** An OpenRouter `json_schema` response format. */
  responseFormat: unknown;
  maxTokens: number;
  timeoutMs: number;
}

function describeFailure(status: number) {
  if (status === 401 || status === 403) return "AI generation is not set up correctly.";
  if (status === 402) return "AI generation is out of credits.";
  if (status === 429) return "The AI service is busy. Wait a moment and try again.";
  return "The AI service could not complete the request. Please try again.";
}

/** Reads the answer out of an OpenRouter response, or explains why there isn't one. */
function readCompletion(status: number, body: unknown): Completion {
  const choices = isRecord(body) && Array.isArray(body.choices) ? body.choices : [];
  const choice: unknown = choices[0];
  // A failure during generation arrives with status 200, on the body or on the choice.
  const failure =
    (isRecord(body) ? body.error : undefined) ?? (isRecord(choice) ? choice.error : undefined);
  if (status !== 200 || isRecord(failure)) {
    const code = isRecord(failure) && typeof failure.code === "number" ? failure.code : status;
    const detail = isRecord(failure) ? failure.message : undefined;
    console.error("OpenRouter request failed", { status, code, detail });
    return { ok: false, error: describeFailure(code) };
  }
  const message = isRecord(choice) ? choice.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  return {
    ok: true,
    content: typeof content === "string" ? content : null,
    finishReason: isRecord(choice) ? choice.finish_reason : undefined,
  };
}

/** What the request cost, or null if OpenRouter did not say. */
function readCostUsd(status: number, body: unknown): number | null {
  const usage = isRecord(body) ? body.usage : undefined;
  if (!isRecord(usage) || typeof usage.cost !== "number") {
    // OpenRouter does not charge for requests it rejects.
    return status === 200 ? null : 0;
  }
  // With your own provider key on OpenRouter, `cost` is only its fee and the provider bills the rest.
  const details = usage.is_byok === true ? usage.cost_details : undefined;
  const upstream = isRecord(details) ? details.upstream_inference_cost : undefined;
  return usage.cost + (typeof upstream === "number" ? upstream : 0);
}

/**
 * Sends one chat completion with a strict JSON schema. Never throws. `costUsd` is null when
 * unknown, such as after a timeout, which the provider may still bill.
 */
export async function requestCompletion({
  messages,
  responseFormat,
  maxTokens,
  timeoutMs,
}: CompletionRequest): Promise<{ completion: Completion; costUsd: number | null }> {
  try {
    const response = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        max_tokens: maxTokens,
        messages,
        response_format: responseFormat,
        // Only use providers that enforce the JSON schema.
        provider: { require_parameters: true },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body: unknown = await response.json();
    return {
      completion: readCompletion(response.status, body),
      costUsd: readCostUsd(response.status, body),
    };
  } catch (error) {
    console.error("OpenRouter request failed", error);
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const message = timedOut
      ? "The AI took too long to answer. Try a simpler request."
      : "Could not reach the AI service. Please try again.";
    return { completion: { ok: false, error: message }, costUsd: null };
  }
}
