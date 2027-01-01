import { Buffer } from "node:buffer";
import { env } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels, user } from "../../db/schema";
import { API_KEY_PREFIX, createAuth } from "../../lib/auth";
import { isRecord } from "../../lib/guards";
import {
  LANGUAGE_INFO,
  MAX_FILE_LENGTH,
  MAX_IMAGE_SIZE,
  MIN_IMAGE_SIZE,
  VIEW_NAMES,
  isKernelLanguage,
  isViewName,
} from "../../lib/kernel";
import { parseParameters } from "../../lib/parameters";
import { stlToThreeMf } from "../../lib/three-mf";
import { findReadable, forkReadable } from "../sharing";
import { createModel, workspace } from "../workspace";
import { getHead, listVersions, readFiles } from "../workspace/versions";
import type { KernelResult, ViewName } from "../../lib/kernel";
import type { Actor } from "../workspace";

const MAX_TITLE_LENGTH = 100;
const MAX_BODY_BYTES = 2_000_000;

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notVisible = () => new ApiError(404, "No model you can see matches that id or share link.");

/** The key from `Authorization: Bearer fs_…` or `x-api-key`. */
function keyFrom(request: Request) {
  const header = request.headers.get("authorization");
  const bearer = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  return bearer ?? request.headers.get("x-api-key");
}

/** The account and key making the request. Every write is credited to the key's name. */
async function authenticate(request: Request): Promise<Actor> {
  const key = keyFrom(request);
  if (!key?.startsWith(API_KEY_PREFIX)) {
    throw new ApiError(
      401,
      "Pass an API key as `Authorization: Bearer fs_…`. Make one in account settings.",
    );
  }
  const result = await createAuth(env).api.verifyApiKey({ body: { key } });
  if (!result.valid || !result.key) {
    const code = result.error?.code;
    if (code === "RATE_LIMITED")
      throw new ApiError(429, "Too many requests with this key. Wait a minute.");
    throw new ApiError(401, "This API key is not valid. It may have been revoked.");
  }
  return {
    userId: result.key.referenceId,
    kind: "agent",
    label: `CLI key: ${result.key.name ?? "unnamed"}`,
  };
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new ApiError(413, "The request is too large.");
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ApiError(413, "The request is too large.");
  try {
    const parsed: unknown = JSON.parse(text || "{}");
    if (isRecord(parsed) && !Array.isArray(parsed)) return parsed;
  } catch {
    // Reported below.
  }
  throw new ApiError(400, "Send a JSON object.");
}

function fileEntries(value: unknown): Array<[path: string, source: unknown]> {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new ApiError(400, "Expected files as an object of path to source.");
  }
  return Object.entries(value);
}

function sourceText(path: string, source: unknown): string {
  if (typeof source === "string" && source.length <= MAX_FILE_LENGTH) return source;
  throw new ApiError(400, `"${path}" must be text of at most ${MAX_FILE_LENGTH} characters.`);
}

/** The files of a new model, by path. */
function newFiles(value: unknown) {
  const files: Record<string, string> = {};
  for (const [path, source] of fileEntries(value)) files[path] = sourceText(path, source);
  return files;
}

/** Edits to a model's files, by path. Null deletes the file. */
function fileChanges(value: unknown) {
  const changes: Record<string, string | null> = {};
  for (const [path, source] of fileEntries(value)) {
    changes[path] = source === null ? null : sourceText(path, source);
  }
  return changes;
}

/** A compile as the CLI prints it. Pictures come back as base64 PNG. */
function compileJson(result: KernelResult | undefined) {
  if (!result) return null;
  if (result.ok) {
    return {
      ok: true,
      stats: result.stats,
      parts: result.parts,
      warnings: result.diagnostics,
      echo: result.echoes,
      compileMs: result.compileMs,
      views: result.views.map((view) => ({
        view: view.view,
        png: Buffer.from(view.png).toString("base64"),
      })),
    };
  }
  if (result.reason === "source") {
    return {
      ok: false,
      reason: "source",
      errors: result.diagnostics,
      log: result.log.slice(-4_000),
    };
  }
  return { ok: false, reason: result.reason, message: result.message };
}

async function owned(modelId: string, actor: Actor) {
  const [model] = await drizzle(env.DB)
    .select()
    .from(cadModels)
    .where(and(eq(cadModels.id, modelId), eq(cadModels.userId, actor.userId)))
    .limit(1);
  if (!model) throw new ApiError(404, "No model with that id in this account.");
  return model;
}

async function visible(ref: string, actor: Actor) {
  const found = await findReadable(ref, actor.userId);
  if (!found) throw notVisible();
  return found;
}

function views(value: unknown): Array<ViewName> {
  if (value === undefined) return ["iso"];
  if (!Array.isArray(value) || value.length === 0 || value.length > 4 || !value.every(isViewName)) {
    throw new ApiError(400, `views must list 1 to 4 of ${VIEW_NAMES.join(", ")}.`);
  }
  return [...new Set(value)];
}

type Route = (actor: Actor, request: Request, params: Array<string>) => Promise<Response>;

const routes: Array<{ method: string; pattern: RegExp; run: Route }> = [
  {
    method: "GET",
    pattern: /^me$/,
    run: async (actor) => {
      const [account] = await drizzle(env.DB)
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, actor.userId))
        .limit(1);
      return Response.json({ ...account, key: actor.label });
    },
  },
  {
    method: "GET",
    pattern: /^models$/,
    run: async (actor) => {
      const models = await drizzle(env.DB)
        .select({
          id: cadModels.id,
          title: cadModels.title,
          language: cadModels.language,
          version: cadModels.headVersion,
          visibility: cadModels.visibility,
          updatedAt: cadModels.updatedAt,
        })
        .from(cadModels)
        .where(eq(cadModels.userId, actor.userId))
        .orderBy(desc(cadModels.updatedAt))
        .limit(200);
      return Response.json({ models });
    },
  },
  {
    method: "POST",
    pattern: /^models$/,
    run: async (actor, request) => {
      const input = await body(request);
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title || title.length > MAX_TITLE_LENGTH) {
        throw new ApiError(400, `title must be 1 to ${MAX_TITLE_LENGTH} characters.`);
      }
      const language = input.language ?? "openscad";
      if (!isKernelLanguage(language)) {
        throw new ApiError(400, "language must be openscad, build123d or jscad.");
      }
      const files = newFiles(input.files);
      const entry =
        typeof input.entry === "string" ? input.entry : LANGUAGE_INFO[language].defaultEntry;
      const created = await createModel(
        actor,
        { title, language, files, entry, message: `Created with ${actor.label}` },
        { checkInBackground: false },
      );
      if (!created.ok) throw new ApiError(400, created.error);
      const compiled = await workspace(created.id).compileHead(created.id, actor.userId, {
        views: [],
        imageSize: 512,
        wait: true,
      });
      return Response.json(
        { id: created.id, version: 1, compile: compileJson(compiled?.result) },
        { status: 201 },
      );
    },
  },
  {
    method: "GET",
    pattern: /^models\/([^/]+)$/,
    run: async (actor, _request, [ref = ""]) => {
      const { model, isOwner } = await visible(decodeURIComponent(ref), actor);
      const head = await getHead(env.DB, model.id);
      const files = head?.files ?? (await readFiles(env.DB, model.id));
      return Response.json({
        id: model.id,
        title: model.title,
        language: model.language,
        readOnly: !isOwner,
        visibility: isOwner ? model.visibility : undefined,
        license: model.license,
        version: head?.summary.number ?? model.headVersion,
        entryFile: model.entryFile,
        parameters: parseParameters(files[model.entryFile] ?? "", model.language),
        files,
      });
    },
  },
  {
    method: "PUT",
    pattern: /^models\/([0-9a-f-]{36})\/files$/,
    run: async (actor, request, [modelId = ""]) => {
      await owned(modelId, actor);
      const input = await body(request);
      const changes = fileChanges(input.changes);
      if (Object.keys(changes).length === 0) throw new ApiError(400, "changes is empty.");
      const message =
        typeof input.message === "string" && input.message.trim()
          ? input.message.trim().slice(0, 500)
          : `Pushed ${Object.keys(changes).join(", ")}`;
      const result = await workspace(modelId).write(
        modelId,
        actor,
        {
          changes,
          message,
          // The CLI sends the version it last pulled, so it never overwrites edits it has not seen.
          ...(typeof input.baseVersion === "number" ? { baseVersion: input.baseVersion } : {}),
          ...(typeof input.entry === "string" ? { entry: input.entry } : {}),
        },
        { views: [], imageSize: 512, wait: true },
      );
      if (!result.ok) {
        if (!result.conflict) throw new ApiError(400, result.error);
        const { number, author } = result.conflict;
        throw new ApiError(409, `${author.label} has saved version ${number} since. Pull first.`, {
          version: number,
        });
      }
      return Response.json({
        version: result.version.number,
        changed: result.changed,
        compile: compileJson(result.compile),
      });
    },
  },
  {
    method: "POST",
    pattern: /^models\/([^/]+)\/render$/,
    run: async (actor, request, [ref = ""]) => {
      const { model } = await visible(decodeURIComponent(ref), actor);
      const input = await body(request);
      const size =
        typeof input.size === "number" && Number.isInteger(input.size)
          ? Math.min(Math.max(input.size, MIN_IMAGE_SIZE), MAX_IMAGE_SIZE)
          : 768;
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: views(input.views),
        imageSize: size,
        wait: true,
      });
      if (!compiled) throw new ApiError(409, "This model has no versions yet.");
      return Response.json({ version: compiled.version, compile: compileJson(compiled.result) });
    },
  },
  {
    method: "GET",
    pattern: /^models\/([^/]+)\/(stl|3mf|step)$/,
    run: async (actor, _request, [ref = "", format = "stl"]) => {
      const { model } = await visible(decodeURIComponent(ref), actor);
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: 512,
        wait: true,
      });
      if (!compiled) throw new ApiError(409, "This model has no versions yet.");
      if (!compiled.result.ok) {
        throw new ApiError(422, "The model does not compile.", {
          compile: compileJson(compiled.result),
        });
      }
      if (format === "step") {
        if (!compiled.result.step) {
          throw new ApiError(
            400,
            "STEP export needs a build123d model. Other models export 3MF and STL.",
          );
        }
        return new Response(compiled.result.step, {
          headers: {
            "content-type": "model/step",
            "x-formscript-version": String(compiled.version),
          },
        });
      }
      if (format === "3mf") {
        return new Response(
          await stlToThreeMf(compiled.result.stl, model.title, compiled.result.parts),
          {
            headers: {
              "content-type": "model/3mf",
              "x-formscript-version": String(compiled.version),
            },
          },
        );
      }
      return new Response(compiled.result.stl, {
        headers: {
          "content-type": "model/stl",
          "x-formscript-version": String(compiled.version),
        },
      });
    },
  },
  {
    method: "GET",
    pattern: /^models\/([0-9a-f-]{36})\/versions$/,
    run: async (actor, request, [modelId = ""]) => {
      await owned(modelId, actor);
      const limit = Number(new URL(request.url).searchParams.get("limit") ?? 20);
      const versions = await listVersions(
        env.DB,
        modelId,
        Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20,
      );
      return Response.json({ versions });
    },
  },
  {
    method: "POST",
    pattern: /^models\/([^/]+)\/fork$/,
    run: async (actor, _request, [ref = ""]) => {
      const created = await forkReadable(actor, decodeURIComponent(ref), MAX_TITLE_LENGTH);
      if (!created.ok) throw new ApiError(404, created.error);
      return Response.json({ id: created.id }, { status: 201 });
    },
  },
];

/** The HTTP API under /api/v1, for the formscript CLI and scripts. */
export async function handleApiRequest(request: Request, path: string): Promise<Response> {
  try {
    const matches = routes
      .map((route) => ({ route, match: route.pattern.exec(path) }))
      .filter(({ match }) => match !== null);
    if (matches.length === 0) throw new ApiError(404, "No such endpoint.");
    const found = matches.find(({ route }) => route.method === request.method);
    if (!found?.match) {
      throw new ApiError(405, `Use ${matches.map(({ route }) => route.method).join(" or ")}.`);
    }
    const actor = await authenticate(request);
    return await found.route.run(actor, request, found.match.slice(1));
  } catch (error) {
    if (error instanceof ApiError) {
      return Response.json({ error: error.message, ...error.extra }, { status: error.status });
    }
    console.error("API request failed", error);
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
