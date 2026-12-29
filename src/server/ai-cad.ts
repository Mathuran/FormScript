import { createServerFn } from "@tanstack/react-start";
import { MAX_SELECTIONS, describeFacing } from "../lib/selection";
import { getSession } from "../lib/session";
import { isRecord } from "../lib/guards";
import { AI_LIMIT_USD, reserveSpend, settleSpend } from "./ai-budget";
import { readBounds, readImage, readNumber, readText, readVec3 } from "./ai-input";
import { requestCompletion } from "./openrouter";
import type { Bounds, SelectionPayload } from "../lib/selection";

const MAX_OUTPUT_TOKENS = 16_000;
const REQUEST_TIMEOUT_MS = 120_000;

/** Also the prompt bar's input limit. */
export const MAX_PROMPT_LENGTH = 2_000;
const MAX_CODE_LENGTH = 60_000;
const MAX_STDERR_LENGTH = 20_000;
const MAX_VIEW_LENGTH = 100;
/** Also what the visual check may report. */
export const MAX_ISSUES = 8;
export const MAX_ISSUE_LENGTH = 500;

export type GenerateScadInput =
  /** `currentCode` is the model on screen and `selections` the parts of it the user marked. */
  | {
      mode: "generate";
      prompt: string;
      currentCode: string;
      selections: Array<SelectionPayload>;
    }
  /** `prompt` is the request that led to `failingCode`, so a fix keeps what was asked for. */
  | { mode: "repair"; prompt: string; failingCode: string; stderr: string }
  /** `issues` are what the visual check saw wrong in pictures of `currentCode`'s model. */
  | { mode: "revise"; prompt: string; currentCode: string; issues: Array<string> };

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

const REVISE_INSTRUCTION = `The code compiles, but a reviewer looked at pictures of the result next to the request and found the problems listed in <visual_issues>. Change the code to fix them. Keep everything else as it is, including variable names and values the request did not ask to change. The summary describes the model, not the fix.`;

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

function readIssues(input: unknown): Array<string> {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ISSUES) {
    throw new Error(`Expected 1 to ${MAX_ISSUES} issues.`);
  }
  const issues: Array<unknown> = input;
  return issues.map((issue) => readText({ issue }, "issue", MAX_ISSUE_LENGTH).trim());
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
  if (input.mode === "revise") {
    return {
      mode: "revise",
      prompt,
      currentCode: readText(input, "currentCode", Infinity),
      issues: readIssues(input.issues),
    };
  }
  throw new Error("Expected mode to be generate, repair or revise.");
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
  if (input.mode === "revise") {
    return [
      { role: "system", content: `${SYSTEM_PROMPT}\n\n${REVISE_INSTRUCTION}` },
      {
        role: "user",
        content: [
          `<request>\n${input.prompt}\n</request>`,
          `<current_code>\n${input.currentCode}\n</current_code>`,
          `<visual_issues>\n${input.issues.map((issue) => `- ${issue}`).join("\n")}\n</visual_issues>`,
        ].join("\n\n"),
      },
    ];
  }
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

async function requestModel(
  input: GenerateScadInput,
): Promise<{ result: GenerateScadResult; costUsd: number | null }> {
  const { completion, costUsd } = await requestCompletion({
    messages: buildMessages(input),
    responseFormat: RESPONSE_FORMAT,
    maxTokens: MAX_OUTPUT_TOKENS,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  if (!completion.ok) return { result: completion, costUsd };
  if (completion.finishReason === "length") {
    const error = "That model was too long to finish. Ask for something simpler.";
    return { result: { ok: false, error }, costUsd };
  }
  const model = completion.content === null ? null : parseModel(completion.content);
  if (!model) {
    console.error("OpenRouter returned no usable model", {
      finishReason: completion.finishReason,
    });
    const error = "The AI did not return a model. Try rewording your request.";
    return { result: { ok: false, error }, costUsd };
  }
  return { result: { ok: true, model }, costUsd };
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
