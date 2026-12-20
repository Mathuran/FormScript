import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { MAX_SELECTIONS, describeFacing } from "../lib/selection";
import { getSession } from "../lib/session";
import { AI_LIMIT_USD, reserveSpend, settleSpend } from "./ai-budget";
import type { Bounds, SelectionPayload, Vec3 } from "../lib/selection";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
// Must support structured outputs. If you change it, check RESERVATION_USD in ai-budget.ts.
// OpenRouter no longer serves anthropic/claude-sonnet-4.
const MODEL = "anthropic/claude-sonnet-5.5";
const MAX_OUTPUT_TOKENS = 16_000;
const REQUEST_TIMEOUT_MS = 120_000;

/** Also the prompt bar's input limit. */
export const MAX_PROMPT_LENGTH = 2_000;
const MAX_CODE_LENGTH = 60_000;
const MAX_STDERR_LENGTH = 20_000;
const MAX_VIEW_LENGTH = 100;
/** The browser sends JPEGs of at most 1024 pixels a side, which stay well below this. */
const MAX_IMAGE_LENGTH = 600_000;
const IMAGE_PREFIX = "data:image/jpeg;base64,";

export type GenerateScadInput =
  /** `currentCode` is the model on screen and `selections` the parts of it the user marked. */
  | {
      mode: "generate";
      prompt: string;
      currentCode: string;
      selections: Array<SelectionPayload>;
    }
  /** `prompt` is the request that led to `failingCode`, so a fix keeps what was asked for. */
  | { mode: "repair"; prompt: string; failingCode: string; stderr: string };

export interface GeneratedModel {
  title: string;
  summary: string;
  scadCode: string;
}

/** Expected failures are returned, not thrown, so `error` is always safe to show the user. */
export type GenerateScadResult = { ok: true; model: GeneratedModel } | { ok: false; error: string };

const SYSTEM_PROMPT = `You are an expert OpenSCAD engineer. You write parametric, 3D-printable models.

Rules for the OpenSCAD code:
- Output pure, valid OpenSCAD code only. No Markdown fences and no prose outside code comments.
- The BOSL2 library is installed, and no other. Use it where it beats hand-written geometry: threads, gears, screws, and rounded or chamfered edges. Start such a file with include <BOSL2/std.scad>, then add include <BOSL2/threading.scad>, <BOSL2/gears.scad> or <BOSL2/screws.scad> only when needed. Use only BOSL2 modules and arguments you are sure exist. BOSL2 shapes are centered by default, so pass anchor=BOT to rest one on z = 0. Plain OpenSCAD is fine for simple shapes.
- Never include, use or import anything else. No other files exist.
- Never use text(). No fonts are installed, so it silently produces nothing. If lettering is needed, build it from primitives.
- Never assign geometry to a variable. That is invalid OpenSCAD: variables hold only numbers, strings, booleans, vectors, ranges and functions. Use modules for reusable geometry.
- Declare every primary dimension at the top of the file as a top-level variable with a Customizer range annotation on the same line, in exactly this form:
  variable = value; // [min:step:max]
  Write value, min, step and max as plain number literals, with the value inside the range. Compute derived dimensions separately, without an annotation.
- Set $fn = 48; once, globally, for clean radial surfaces.
- Choose ranges that keep the geometry valid, and make cutting shapes overshoot the surfaces they cut so no zero-thickness faces remain.
- Units are millimetres and Z is up. The result must be one non-empty solid resting on z = 0.

Respond with JSON only, matching this schema: { title: string, summary: string, scadCode: string }
- title: a short name for the model, at most 60 characters.
- summary: one or two sentences for the user on what you made or changed. The user never sees the code, so describe the object and its adjustable dimensions, not variables or modules.
- scadCode: the complete file, never a fragment or a diff.`;

const GENERATE_INSTRUCTION = `The user's message includes the code of the model on their screen. If they ask for a change to it, edit that code: keep everything they did not ask to change, including variable names and current values. If they ask for a different object, ignore it and start fresh.`;

const SELECTION_INSTRUCTION = `The user has marked parts of the model on their screen, numbered as in the <selection> tags. Words such as "this", "here" and "the selected part" mean those parts.
- Each selection has a picture of the whole view and a close-up. The yellow outline is what the user drew, and faces that lie mostly inside it are tinted yellow.
- "marked area" is the visible surface inside the outline. "faces" covers the tinted faces in full. If no faces are tinted, the user means that spot on a larger surface.
- Coordinates are in millimetres in the same frame as the code. Use them to work out which statement makes the marked part, above all to tell identical features apart.
- The request is a change to the current code, never a new object. If the marked part is one of several made by a loop or a reused module, change only that one unless the request says otherwise.
- Start the summary by naming the part you took the selection to be, in everyday words.`;

const REPAIR_INSTRUCTION = `Fix the syntax or CSG errors indicated by this OpenSCAD compiler trace. Keep the design, variable names and values unless they cause the error, and say in the summary what the model is, not what you fixed.`;

const RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "openscad_model",
    strict: true,
    schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short name for the model." },
        summary: { type: "string", description: "What was made or changed, in 1-2 sentences." },
        scadCode: { type: "string", description: "The complete OpenSCAD source file." },
      },
      required: ["title", "summary", "scadCode"],
      additionalProperties: false,
    },
  },
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readText(input: Record<string, unknown>, field: string, maxLength: number) {
  const value = input[field];
  if (typeof value !== "string") throw new Error(`Expected ${field} to be text.`);
  if (value.length > maxLength) {
    throw new Error(`Expected ${field} to be at most ${maxLength} characters.`);
  }
  return value;
}

function readNumber(input: Record<string, unknown>, field: string) {
  const value = input[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expected ${field} to be a number.`);
  }
  return value;
}

function readVec3(input: Record<string, unknown>, field: string): Vec3 {
  const value = input[field];
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Expected ${field} to be three numbers.`);
  }
  const items: ReadonlyArray<unknown> = value;
  const [x, y, z] = items;
  const parts = { x, y, z };
  return [readNumber(parts, "x"), readNumber(parts, "y"), readNumber(parts, "z")];
}

function readBounds(input: unknown): Bounds {
  if (!isRecord(input)) throw new Error("Expected the bounds of a selection.");
  return {
    min: readVec3(input, "min"),
    max: readVec3(input, "max"),
    centre: readVec3(input, "centre"),
  };
}

function readImage(input: Record<string, unknown>, field: string) {
  const image = readText(input, field, MAX_IMAGE_LENGTH);
  if (!image.startsWith(IMAGE_PREFIX)) throw new Error(`Expected ${field} to be a JPEG.`);
  return image;
}

function readSelection(input: unknown): SelectionPayload {
  if (!isRecord(input)) throw new Error("Expected a selection.");
  const { faces } = input;
  return {
    id: readNumber(input, "id"),
    marked: readBounds(input.marked),
    faces: isRecord(faces)
      ? {
          ...readBounds(faces),
          normal: readVec3(faces, "normal"),
          areaMm2: readNumber(faces, "areaMm2"),
          triangleCount: readNumber(faces, "triangleCount"),
        }
      : null,
    view: readText(input, "view", MAX_VIEW_LENGTH),
    contextImage: readImage(input, "contextImage"),
    cropImage: readImage(input, "cropImage"),
  };
}

function readSelections(input: unknown): Array<SelectionPayload> {
  if (!Array.isArray(input) || input.length > MAX_SELECTIONS) {
    throw new Error(`Expected at most ${MAX_SELECTIONS} selections.`);
  }
  return input.map(readSelection);
}

function validateInput(input: unknown): GenerateScadInput {
  if (!isRecord(input)) throw new Error("Expected a generation request.");
  const prompt = readText(input, "prompt", MAX_PROMPT_LENGTH).trim();
  if (!prompt) throw new Error("Expected a prompt.");

  if (input.mode === "generate") {
    return {
      mode: "generate",
      prompt,
      currentCode: readText(input, "currentCode", Infinity),
      selections: readSelections(input.selections),
    };
  }
  if (input.mode === "repair") {
    const failingCode = readText(input, "failingCode", Infinity);
    return { mode: "repair", prompt, failingCode, stderr: readText(input, "stderr", Infinity) };
  }
  throw new Error("Expected mode to be generate or repair.");
}

const describeBounds = ({ min, max, centre }: Bounds) =>
  `from [${min.join(", ")}] to [${max.join(", ")}], centre [${centre.join(", ")}]`;

/** One marked part as message content: its measurements, then its two pictures. */
function describeSelection({ id, marked, faces, view, contextImage, cropImage }: SelectionPayload) {
  const lines = [`marked area: ${describeBounds(marked)}`];
  if (faces) {
    lines.push(
      `faces: ${describeBounds(faces)}`,
      `faces point in ${describeFacing(faces.normal)}; ${faces.areaMm2} mm2 in ${faces.triangleCount} triangles`,
    );
  } else {
    lines.push("faces: none, only a spot on a larger surface");
  }
  lines.push(`pictures: ${view}`);
  return [
    { type: "text", text: `<selection id="${id}">\n${lines.join("\n")}\n</selection>` },
    { type: "image_url", image_url: { url: contextImage } },
    { type: "image_url", image_url: { url: cropImage } },
  ];
}

function buildMessages(input: GenerateScadInput) {
  if (input.mode === "repair") {
    return [
      { role: "system", content: `${SYSTEM_PROMPT}\n\n${REPAIR_INSTRUCTION}` },
      {
        role: "user",
        content: [
          `<original_request>\n${input.prompt}\n</original_request>`,
          `<failing_code>\n${input.failingCode}\n</failing_code>`,
          // OpenSCAD stops at the error, so the end of a very long log is the useful part.
          `<compiler_stderr>\n${input.stderr.slice(-MAX_STDERR_LENGTH)}\n</compiler_stderr>`,
        ].join("\n\n"),
      },
    ];
  }
  const request = `<request>\n${input.prompt}\n</request>`;
  if (input.selections.length > 0) {
    return [
      {
        role: "system",
        content: `${SYSTEM_PROMPT}\n\n${GENERATE_INSTRUCTION}\n\n${SELECTION_INSTRUCTION}`,
      },
      {
        role: "user",
        content: [
          { type: "text", text: `<current_code>\n${input.currentCode}\n</current_code>` },
          ...input.selections.flatMap(describeSelection),
          { type: "text", text: request },
        ],
      },
    ];
  }
  return [
    { role: "system", content: `${SYSTEM_PROMPT}\n\n${GENERATE_INSTRUCTION}` },
    {
      role: "user",
      content: input.currentCode.trim()
        ? `<current_code>\n${input.currentCode}\n</current_code>\n\n${request}`
        : request,
    },
  ];
}

function describeFailure(status: number) {
  if (status === 401 || status === 403) return "AI generation is not set up correctly.";
  if (status === 402) return "AI generation is out of credits.";
  if (status === 429) return "The AI service is busy. Wait a moment and try again.";
  return "The AI service could not complete the request. Please try again.";
}

/** Reads the model out of an OpenRouter response, or explains why there isn't one. */
function readCompletion(status: number, body: unknown): GenerateScadResult {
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

  if (isRecord(choice) && choice.finish_reason === "length") {
    return { ok: false, error: "That model was too long to finish. Ask for something simpler." };
  }
  const message = isRecord(choice) ? choice.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  const model = typeof content === "string" ? parseModel(content) : null;
  if (!model) {
    const finishReason = isRecord(choice) ? choice.finish_reason : undefined;
    console.error("OpenRouter returned no usable model", { finishReason });
    return { ok: false, error: "The AI did not return a model. Try rewording your request." };
  }
  return { ok: true, model };
}

function parseModel(content: string): GeneratedModel | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { title, summary, scadCode } = parsed;
  if (typeof title !== "string" || typeof summary !== "string" || typeof scadCode !== "string") {
    return null;
  }
  return scadCode.trim() ? { title, summary, scadCode } : null;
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

/** `costUsd` is null when unknown, such as after a timeout, which the provider may still bill. */
async function requestModel(
  input: GenerateScadInput,
): Promise<{ result: GenerateScadResult; costUsd: number | null }> {
  try {
    const response = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages: buildMessages(input),
        response_format: RESPONSE_FORMAT,
        // Only use providers that enforce the JSON schema.
        provider: { require_parameters: true },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    return {
      result: readCompletion(response.status, body),
      costUsd: readCostUsd(response.status, body),
    };
  } catch (error) {
    console.error("OpenRouter request failed", error);
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const message = timedOut
      ? "The AI took too long to answer. Try a simpler request."
      : "Could not reach the AI service. Please try again.";
    return { result: { ok: false, error: message }, costUsd: null };
  }
}

/** Writes or edits an OpenSCAD model from a prompt, or repairs one that did not compile. */
export const generateScadFn = createServerFn({ method: "POST" })
  .validator(validateInput)
  .handler(async ({ data }): Promise<GenerateScadResult> => {
    const session = await getSession();
    // Not a redirect: leaving the studio would throw away the model on screen.
    if (!session) return { ok: false, error: "Your session has expired. Log in again." };

    const code = data.mode === "repair" ? data.failingCode : data.currentCode;
    if (code.length > MAX_CODE_LENGTH) {
      return { ok: false, error: "This model is too complex for AI editing." };
    }

    if (!(await reserveSpend(session.user.id))) {
      return { ok: false, error: `You have reached your $${AI_LIMIT_USD} limit for AI requests.` };
    }
    const { result, costUsd } = await requestModel(data);
    if (costUsd !== null) await settleSpend(session.user.id, costUsd);
    return result;
  });
