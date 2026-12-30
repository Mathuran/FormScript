import { Buffer } from "node:buffer";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { readDesign } from "../lib/design";
import { MAX_FILE_LENGTH } from "../lib/kernel";
import { getSession } from "../lib/session";
import { viewerParts } from "../lib/viewer";
import { compileOnServer } from "./kernel";
import { findReadable } from "./sharing";
import { getHead } from "./workspace/versions";
import type { ViewerPart } from "../lib/viewer";

export interface PreviewInput {
  /** A model id, or the share slug of someone's unlisted or public model. */
  ref: string;
  /** The entry file as it is on screen, such as with slider changes not yet saved. */
  code: string;
}

/** A server compile for the Studio and share page, for kernels the browser cannot run. */
export type PreviewResult =
  | { ok: true; stl: string; parts: Array<ViewerPart>; compileMs: number }
  | { ok: false; message: string; sourceAtFault: boolean; signIn?: boolean };

function validatePreview(input: unknown): PreviewInput {
  if (typeof input !== "object" || input === null) throw new Error("Expected a preview request.");
  const { ref, code } = input as Record<string, unknown>;
  if (typeof ref !== "string" || ref.length > 200) throw new Error("Expected a model.");
  if (typeof code !== "string" || code.length > MAX_FILE_LENGTH) {
    throw new Error(`Expected at most ${MAX_FILE_LENGTH} characters of code.`);
  }
  return { ref, code };
}

/**
 * Compiles a model the user can see with its entry file replaced, without saving anything. It
 * runs on the viewer's own kernel and counts against their limits, so it needs a session.
 */
export const previewModel = createServerFn({ method: "POST" })
  .validator(validatePreview)
  .handler(async ({ data }): Promise<PreviewResult> => {
    const userId = (await getSession())?.user.id ?? null;
    if (!userId) {
      return {
        ok: false,
        message: "Sign in to see this model in 3D. It compiles on the server.",
        sourceAtFault: false,
        signIn: true,
      };
    }
    const found = await findReadable(data.ref, userId);
    if (!found) return { ok: false, message: "That model is not available.", sourceAtFault: false };
    const { model } = found;
    const files = (await getHead(env.DB, model.id))?.files ?? {};
    const request = {
      language: model.language,
      files: { ...files, [model.entryFile]: data.code },
      entry: model.entryFile,
      views: [],
      imageSize: 512,
    };
    const result = await compileOnServer(userId, model.id, request);
    if (result.ok) {
      const design = readDesign(files);
      return {
        ok: true,
        stl: Buffer.from(result.stl).toString("base64"),
        parts: viewerParts(result.parts, design.ok ? design.design : null),
        compileMs: result.compileMs,
      };
    }
    if (result.reason === "source") {
      const lines = result.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) =>
          diagnostic.line === undefined
            ? diagnostic.message
            : `${diagnostic.file ?? model.entryFile}:${diagnostic.line}: ${diagnostic.message}`,
        );
      return {
        ok: false,
        message: lines.join("\n") || "The model did not compile.",
        sourceAtFault: true,
      };
    }
    return { ok: false, message: result.message, sourceAtFault: false };
  });
