import { createServerFn } from "@tanstack/react-start";
import { getSession } from "../lib/session";
import { isRecord } from "../lib/guards";
import { AI_LIMIT_USD, reserveSpend, settleSpend } from "./ai-budget";
import { MAX_ISSUES, MAX_ISSUE_LENGTH, MAX_PROMPT_LENGTH } from "./ai-cad";
import { readImage, readText, readVec3 } from "./ai-input";
import { requestCompletion } from "./openrouter";
import type { Vec3 } from "../lib/selection";

const MAX_OUTPUT_TOKENS = 2_000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_CODE_LENGTH = 60_000;
const MAX_EARLIER_PROMPTS = 10;
const MAX_VIEWS = 4;
const MAX_VIEW_NAME_LENGTH = 120;
const MAX_NOTE_LENGTH = 400;

export interface ModelView {
  /** Where the camera was, in words, such as "front, seen from -Y". */
  name: string;
  /** A JPEG data URL. */
  image: string;
}

export interface VisualCheckInput {
  /** The request that produced this model. */
  prompt: string;
  /** Requests that shaped the model before it, oldest first, so an edit is judged in context. */
  earlierPrompts: Array<string>;
  scadCode: string;
  /** The bounding box's size in millimetres. */
  size: Vec3;
  views: Array<ModelView>;
}

/** What the reviewer concluded. `note` is one sentence for the user. */
export type VisualVerdict =
  { matches: true; note: string } | { matches: false; note: string; issues: Array<string> };

export type VisualCheckResult = { ok: true; verdict: VisualVerdict } | { ok: false; error: string };

const SYSTEM_PROMPT = `You review 3D models made by an AI from a user's request. The model is OpenSCAD code that compiled, so the question is not whether it is valid but whether it is the object the user asked for.

You get the request, any earlier requests that shaped the model, the code, the measured size of the bounding box, and orthographic pictures from several sides. Units are millimetres and Z is up.

Report a problem only when you can see it or measure it, and it goes against what the user asked for or makes the object unusable:
- A requested feature is missing, or there is the wrong number of it (holes, slots, ribs, teeth, compartments).
- A stated dimension disagrees with the measured size by more than a few percent.
- Parts float apart, overlap where they should not, or a cut does not go through where it should.
- A feature is on the wrong face or side, or faces the wrong way.
- Parts meant to fit together, such as a lid and a box, plainly would not.

Do not report style choices, details the user did not ask for, or anything you cannot confirm from the pictures, size and code. A feature hidden in every picture is not missing if the code clearly makes it. When in doubt, the model matches.

Respond with JSON only: { matches: boolean, note: string, issues: string[] }
- matches: true when there is no problem worth fixing.
- note: one short sentence for the user. If it matches, say what you checked; otherwise sum up the problem. No code terms.
- issues: empty when it matches. Otherwise at most ${MAX_ISSUES}, each one sentence naming the feature, what is wrong and what it should be, precise enough for an engineer to fix the code.`;

const RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "visual_check",
    strict: true,
    schema: {
      type: "object",
      properties: {
        matches: { type: "boolean", description: "Whether the model is what was asked for." },
        note: { type: "string", description: "One sentence for the user." },
        issues: {
          type: "array",
          items: { type: "string" },
          description: "Problems to fix, one sentence each. Empty when it matches.",
        },
      },
      required: ["matches", "note", "issues"],
      additionalProperties: false,
    },
  },
} as const;

function readList<T>(input: unknown, field: string, max: number, read: (item: unknown) => T) {
  if (!Array.isArray(input) || input.length > max) {
    throw new Error(`Expected ${field} to be a list of at most ${max}.`);
  }
  const items: Array<unknown> = input;
  return items.map(read);
}

function readView(input: unknown): ModelView {
  if (!isRecord(input)) throw new Error("Expected a view.");
  return {
    name: readText(input, "name", MAX_VIEW_NAME_LENGTH),
    image: readImage(input, "image"),
  };
}

function validateInput(input: unknown): VisualCheckInput {
  if (!isRecord(input)) throw new Error("Expected a visual check request.");
  const prompt = readText(input, "prompt", MAX_PROMPT_LENGTH).trim();
  if (!prompt) throw new Error("Expected a prompt.");
  const views = readList(input.views, "views", MAX_VIEWS, readView);
  if (views.length === 0) throw new Error("Expected at least one view.");
  return {
    prompt,
    earlierPrompts: readList(input.earlierPrompts, "earlierPrompts", MAX_EARLIER_PROMPTS, (text) =>
      readText({ text }, "text", MAX_PROMPT_LENGTH),
    ),
    scadCode: readText(input, "scadCode", MAX_CODE_LENGTH),
    size: readVec3(input, "size"),
    views,
  };
}

function buildMessages({ prompt, earlierPrompts, scadCode, size, views }: VisualCheckInput) {
  const [x, y, z] = size.map((value) => Math.round(value * 100) / 100);
  const earlier = earlierPrompts.map((text) => `<earlier_request>\n${text}\n</earlier_request>`);
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        ...earlier.map((text) => ({ type: "text", text })),
        { type: "text", text: `<request>\n${prompt}\n</request>` },
        { type: "text", text: `<code>\n${scadCode}\n</code>` },
        { type: "text", text: `<measured_size>X ${x} mm, Y ${y} mm, Z ${z} mm</measured_size>` },
        ...views.flatMap(({ name, image }) => [
          { type: "text", text: `Picture: ${name}` },
          { type: "image_url", image_url: { url: image } },
        ]),
      ],
    },
  ];
}

/** Reads the verdict, keeping only what the Studio can show and the repair can use. */
function parseVerdict(content: string): VisualVerdict | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { matches, note, issues } = parsed;
  if (typeof matches !== "boolean" || typeof note !== "string" || !Array.isArray(issues)) {
    return null;
  }
  const list: Array<unknown> = issues;
  const cleaned = list
    .flatMap((issue) => (typeof issue === "string" && issue.trim() ? [issue.trim()] : []))
    .slice(0, MAX_ISSUES)
    .map((issue) => issue.slice(0, MAX_ISSUE_LENGTH));
  const shortNote = note.trim().slice(0, MAX_NOTE_LENGTH);
  // A mismatch with nothing to fix gives the repair nothing to work on, so it counts as a match.
  if (matches || cleaned.length === 0) return { matches: true, note: shortNote };
  return { matches: false, note: shortNote, issues: cleaned };
}

async function requestVerdict(
  input: VisualCheckInput,
): Promise<{ result: VisualCheckResult; costUsd: number | null }> {
  const { completion, costUsd } = await requestCompletion({
    messages: buildMessages(input),
    responseFormat: RESPONSE_FORMAT,
    maxTokens: MAX_OUTPUT_TOKENS,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  if (!completion.ok) return { result: completion, costUsd };
  const verdict = completion.content === null ? null : parseVerdict(completion.content);
  if (!verdict) {
    console.error("OpenRouter returned no usable verdict", {
      finishReason: completion.finishReason,
    });
    return { result: { ok: false, error: "The reviewer did not answer." }, costUsd };
  }
  return { result: { ok: true, verdict }, costUsd };
}

/**
 * Shows pictures of a compiled model to a vision model with the user's request, and asks whether
 * it is what they asked for. Counts against the same AI budget as generation.
 */
export const checkModelVisuallyFn = createServerFn({ method: "POST" })
  .validator(validateInput)
  .handler(async ({ data }): Promise<VisualCheckResult> => {
    const session = await getSession();
    if (!session) return { ok: false, error: "Your session has expired. Log in again." };
    if (!(await reserveSpend(session.user.id))) {
      return { ok: false, error: `You have reached your $${AI_LIMIT_USD} limit for AI requests.` };
    }
    const { result, costUsd } = await requestVerdict(data);
    if (costUsd !== null) await settleSpend(session.user.id, costUsd);
    return result;
  });
