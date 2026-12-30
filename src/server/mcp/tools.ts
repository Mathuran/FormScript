import { Buffer } from "node:buffer";
import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as z from "zod";
import { cadModels } from "../../db/schema";
import {
  KERNEL_LANGUAGES,
  LANGUAGE_INFO,
  MAX_FILE_LENGTH,
  MAX_IMAGE_SIZE,
  MIN_IMAGE_SIZE,
  VIEW_NAMES,
  partStl,
} from "../../lib/kernel";
import { VISIBILITIES } from "../../lib/sharing";
import { unifiedDiff } from "../../lib/line-diff";
import { parseParameters } from "../../lib/parameters";
import { stlToThreeMf } from "../../lib/three-mf";
import { storeExport } from "../exports";

import { MAX_TITLE_LENGTH } from "../models";
import { findReadable, forkReadable, searchGallery, setVisibility, shareUrl } from "../sharing";
import { createModel, revert, workspace } from "../workspace";
import { getHead, getVersion, listVersions, readFiles } from "../workspace/versions";
import { IDEMPOTENT_WRITE, PUBLISH, READ_ONLY, WRITE } from "./annotations";
import { registerBuildPlan } from "./build-plan";
import { registerDesign } from "./design";
import { registerMeasure } from "./measure";
import { registerPrintCheck } from "./print";
import { registerStressTest } from "./stress";
import { registerViewer } from "./viewer";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { KernelResult, ViewName } from "../../lib/kernel";
import type { Actor, FileChange, WriteRequest, WriteResult } from "../workspace";

/** A small picture comes back with every edit, so the agent sees what it changed. */
const EDIT_PREVIEW_SIZE = 384;
const DEFAULT_RENDER_SIZE = 768;
/** How often edit_design starts again when someone else saves at the same moment. */
const MAX_DESIGN_ATTEMPTS = 4;

const INSTRUCTIONS = `FormScript is a parametric CAD workspace. Models are code that compiles on the server, in one of two kernels: OpenSCAD (the default, .scad files) or build123d (Python, .py files, an OpenCascade B-rep kernel that can also export STEP). Units are millimetres and Z is up.

Workflow: list_models or create_model, read_file, then edit_file. Every edit makes a new version, compiles it, and returns errors with line numbers, geometry stats and a preview picture, so you rarely need to ask for feedback separately. Use render for close-ups from other angles, set_params to change Customizer values without touching code, and history, diff_versions and revert to compare or undo. The owner can watch your edits live in the FormScript Studio.

Other people's unlisted and public models are read-only: read_file, render, inspect and export work on them by share link, and fork_model copies one into the user's account to edit. search_gallery finds public models; share_model sets who can see one of the user's models. In hosts that show MCP Apps, show_model opens an interactive 3D view with sliders; prefer it to render when the user wants to look at or tune a model. open_workspace opens the user's whole FormScript workspace (library, sliders, code, versions and sharing) for them to work in themselves; when they have a model open there, you are told which one. While it is open it offers tools of its own (get_workspace_view, open_model_in_workspace, show_workspace_panel, try_slider_values) that change what the user sees, and edits you save with edit_file or set_params appear in it within seconds.

Declare primary dimensions as top-level variables with Customizer ranges, such as \`width = 40; // [10:1:100]\` in OpenSCAD or \`width = 40  # [10:1:100]\` in Python, so people can adjust them with sliders. In OpenSCAD the BOSL2 library is installed (include <BOSL2/std.scad>) and no other, and text() has no fonts.

When the user wants to 3D print a model, run check_printability before exporting, fix what it finds in the source where you can, and export with format "3mf".

For build123d, pass language "build123d" to create_model. The entry file is main.py; start it with \`from build123d import *\` and either call show(part) or assign the final shape to \`result\`. print() output comes back as echoes. Use build123d when the user needs fillets, chamfers, lofts or a STEP file for other CAD tools; export with format "step".`;

const modelId = z.string().describe("The model's id, from list_models or create_model.");
const anyModel = z
  .string()
  .describe(
    "One of the user's model ids, or the share link (or slug) of anyone's unlisted or public model, such as from search_gallery.",
  );
const message = z
  .string()
  .max(500)
  .optional()
  .describe("A short note on what this change does, shown in the model's history.");

type Content = CallToolResult["content"];

const text = (value: string) => ({ type: "text" as const, text: value });
const json = (value: unknown) => text(JSON.stringify(value, null, 2));
const fail = (error: string): CallToolResult => ({ isError: true, content: [text(error)] });
const png = (bytes: ArrayBuffer) => ({
  type: "image" as const,
  data: Buffer.from(bytes).toString("base64"),
  mimeType: "image/png",
});

const NOT_FOUND = "No model with that id in this account. Use list_models to find one.";
const NOT_VISIBLE =
  "No model you can see matches that. Use list_models for the user's models, or search_gallery for public ones.";

/** Line numbers make compiler errors and edits easy to match up. */
function numbered(source: string) {
  const lines = source.split("\n");
  const width = String(lines.length).length;
  return lines.map((line, index) => `${String(index + 1).padStart(width)}  ${line}`).join("\n");
}

/** The compile outcome as an agent needs it: errors first, then stats and pictures. */
function describeCompile(result: KernelResult | undefined): Content {
  if (!result) return [text("No compile ran.")];
  if (!result.ok && result.reason === "source") {
    return [json({ compiled: false, errors: result.diagnostics, log: result.log.slice(-4_000) })];
  }
  if (!result.ok)
    return [json({ compiled: false, reason: result.reason, message: result.message })];
  return [
    json({
      compiled: true,
      stats: result.stats,
      parts: result.parts.map(({ name, stats }) => ({ name, ...stats })),
      warnings: result.diagnostics,
      echo: result.echoes,
      compileMs: result.compileMs,
    }),
    ...result.views.map((view) => png(view.png)),
  ];
}

function describeWrite(result: WriteResult): CallToolResult {
  if (!result.ok) return fail(result.error);
  const { version } = result;
  const head = text(
    result.changed
      ? `Saved version ${version.number}.`
      : `Nothing changed; the model is still at version ${version.number}.`,
  );
  return { content: [head, ...describeCompile(result.compile)] };
}

/** One registered tool server per request, acting for the signed-in user through one client. */
export function createFormScriptServer(actor: Actor) {
  const db = drizzle(env.DB);
  const server = new McpServer(
    {
      name: "formscript",
      title: "FormScript",
      version: "1.0.0",
      websiteUrl: new URL("/docs", env.BETTER_AUTH_URL).href,
      icons: [
        {
          src: new URL("/icon-512.png", env.BETTER_AUTH_URL).href,
          mimeType: "image/png",
          sizes: ["512x512"],
        },
      ],
    },
    { instructions: INSTRUCTIONS },
  );

  async function findModel(id: string) {
    const [model] = await db
      .select()
      .from(cadModels)
      .where(and(eq(cadModels.id, id), eq(cadModels.userId, actor.userId)))
      .limit(1);
    return model ?? null;
  }

  /** The user's model, or anyone's unlisted or public one. Read-only tools use this. */
  async function findVisible(ref: string) {
    return (await findReadable(ref, actor.userId))?.model ?? null;
  }

  const write = (id: string, request: WriteRequest) =>
    workspace(id).write(id, actor, request, {
      views: ["iso"],
      imageSize: EDIT_PREVIEW_SIZE,
      wait: true,
    });

  server.registerTool(
    "list_models",
    {
      title: "List models",
      description: "Lists the user's models, most recently changed first.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      const models = await db
        .select({
          id: cadModels.id,
          title: cadModels.title,
          language: cadModels.language,
          version: cadModels.headVersion,
          entryFile: cadModels.entryFile,
          updatedAt: cadModels.updatedAt,
        })
        .from(cadModels)
        .where(eq(cadModels.userId, actor.userId))
        .orderBy(desc(cadModels.updatedAt))
        .limit(100);
      return { content: [json(models)] };
    },
  );

  server.registerTool(
    "create_model",
    {
      title: "Create a model",
      description:
        "Creates a model and compiles it. Pass `source` for a one-file model, or `files` and `entry` for several files. The language is OpenSCAD unless you pass build123d.",
      annotations: WRITE,
      inputSchema: z.object({
        title: z.string().min(1).max(MAX_TITLE_LENGTH),
        language: z
          .enum(KERNEL_LANGUAGES)
          .optional()
          .describe("openscad (the default) or build123d (Python)."),
        source: z
          .string()
          .max(MAX_FILE_LENGTH)
          .optional()
          .describe("The source of the entry file: main.scad, or main.py for build123d."),
        files: z
          .record(z.string(), z.string().max(MAX_FILE_LENGTH))
          .optional()
          .describe("Paths such as main.scad or lib/gear.scad, mapped to their source."),
        entry: z
          .string()
          .optional()
          .describe("The file to compile. Defaults to main.scad, or main.py for build123d."),
      }),
    },
    async ({ title, language = "openscad", source, files, entry }) => {
      const defaultEntry = LANGUAGE_INFO[language].defaultEntry;
      const allFiles = files ?? { [defaultEntry]: source ?? "" };
      const created = await createModel(
        actor,
        {
          title: title.trim(),
          language,
          files: allFiles,
          entry: entry ?? defaultEntry,
          message: `Created by ${actor.label}`,
        },
        { checkInBackground: false },
      );
      if (!created.ok) return fail(created.error);
      const compiled = await workspace(created.id).compileHead(created.id, actor.userId, {
        views: ["iso"],
        imageSize: EDIT_PREVIEW_SIZE,
        wait: true,
      });
      return {
        content: [
          text(`Created model ${created.id} at version 1.`),
          ...describeCompile(compiled?.result),
        ],
      };
    },
  );

  server.registerTool(
    "fork_model",
    {
      title: "Fork a model",
      description:
        "Copies a model, with all its files, into the user's account as a new private model that you can edit. Works on the user's models and on anyone's unlisted or public model.",
      annotations: WRITE,
      inputSchema: z.object({ model_id: anyModel }),
    },
    async ({ model_id }) => {
      const created = await forkReadable(actor, model_id, MAX_TITLE_LENGTH);
      return created.ok ? { content: [text(`Created model ${created.id}.`)] } : fail(created.error);
    },
  );

  server.registerTool(
    "share_model",
    {
      title: "Share a model",
      description:
        "Sets who can see one of the user's models: private (only the user), unlisted (anyone with the link) or public (also listed in the gallery). Returns the share link. Ask the user before making a model public.",
      annotations: PUBLISH,
      inputSchema: z.object({ model_id: modelId, visibility: z.enum(VISIBILITIES) }),
    },
    async ({ model_id, visibility }) => {
      const result = await setVisibility(model_id, actor.userId, visibility);
      if (!result.ok) return fail(result.error);
      return { content: [json({ visibility: result.visibility, shareUrl: result.shareUrl })] };
    },
  );

  server.registerTool(
    "search_gallery",
    {
      title: "Search the gallery",
      description:
        "Finds public models by words in their title or description, newest first. Pass a result's shareUrl to read_file, render or fork_model.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Leave out to list the newest models."),
        page: z.number().int().min(0).max(100).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ query, page }) => {
      const { models, hasMore } = await searchGallery(query ?? "", page ?? 0);
      return {
        content: [
          json({
            models: models.map(({ slug, title, description, author, version, forks }) => ({
              shareUrl: shareUrl(slug),
              title,
              description,
              author,
              version,
              forks,
            })),
            hasMore,
          }),
        ],
      };
    },
  );

  server.registerTool(
    "read_file",
    {
      title: "Read a file",
      description:
        "Returns a file's source with line numbers, the model's file list, and the Customizer parameters of the entry file.",
      inputSchema: z.object({
        model_id: anyModel,
        path: z.string().optional().describe("Defaults to the entry file."),
      }),
      annotations: READ_ONLY,
    },
    async ({ model_id, path }) => {
      const model = await findVisible(model_id);
      if (!model) return fail(NOT_VISIBLE);
      const files = await readFiles(env.DB, model.id);
      const file = path ?? model.entryFile;
      const source = files[file];
      if (source === undefined)
        return fail(`No file "${file}". Files: ${Object.keys(files).join(", ")}`);
      return {
        content: [
          json({
            id: model.id,
            title: model.title,
            ...(model.userId === actor.userId ? {} : { readOnly: true }),
            version: model.headVersion,
            entryFile: model.entryFile,
            files: Object.keys(files),
            language: model.language,
            parameters: parseParameters(files[model.entryFile] ?? "", model.language),
          }),
          text(`${file}:\n${numbered(source)}`),
        ],
      };
    },
  );

  server.registerTool(
    "edit_file",
    {
      title: "Edit a file",
      description:
        "Changes one file and saves a new version, then compiles it and returns errors, stats and an iso preview. Pass `old_string` and `new_string` to replace text that occurs exactly once, `content` to write the whole file (or create it), or `delete: true` to remove it. Replacing a whole file or deleting one also needs `base_version`, and is refused if someone has saved a newer version.",
      annotations: WRITE,
      inputSchema: z.object({
        model_id: modelId,
        path: z.string().describe("Such as main.scad or lib/gear.scad."),
        old_string: z.string().optional(),
        new_string: z.string().optional(),
        content: z.string().max(MAX_FILE_LENGTH).optional(),
        delete: z.boolean().optional(),
        base_version: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "The model's version when you last read or wrote this whole file. Needed to replace an existing file with content, or to delete one.",
          ),
        make_entry: z.boolean().optional().describe("Make this file the one that compiles."),
        message,
      }),
    },
    async (input) => {
      const model = await findModel(input.model_id);
      if (!model) return fail(NOT_FOUND);
      let change: FileChange;
      if (input.delete) change = null;
      else if (input.content !== undefined) change = input.content;
      else if (input.old_string !== undefined && input.new_string !== undefined) {
        change = { replace: input.old_string, with: input.new_string };
      } else {
        return fail("Pass old_string and new_string, content, or delete.");
      }
      return describeWrite(
        await write(input.model_id, {
          changes: { [input.path]: change },
          message:
            input.message ?? (change === null ? `Deleted ${input.path}` : `Edited ${input.path}`),
          ...(input.make_entry ? { entry: input.path } : {}),
          ...(input.base_version === undefined ? {} : { baseVersion: input.base_version }),
        }),
      );
    },
  );

  server.registerTool(
    "set_params",
    {
      title: "Set parameters",
      description:
        'Changes Customizer values in the entry file, such as {"width": 60}, without touching other code. Saves a new version and compiles it.',
      annotations: IDEMPOTENT_WRITE,
      inputSchema: z.object({
        model_id: modelId,
        values: z.record(z.string(), z.number()),
        message,
      }),
    },
    async ({ model_id, values, message: note }) => {
      if (!(await findModel(model_id))) return fail(NOT_FOUND);
      const summary = Object.entries(values)
        .map(([name, value]) => `${name} = ${value}`)
        .join(", ");
      return describeWrite(
        await write(model_id, { changes: {}, params: values, message: note ?? `Set ${summary}` }),
      );
    },
  );

  server.registerTool(
    "render",
    {
      title: "Render views",
      description:
        "Compiles the current version and returns PNG pictures from the requested angles.",
      inputSchema: z.object({
        model_id: anyModel,
        views: z.array(z.enum(VIEW_NAMES)).min(1).max(4).optional().describe("Defaults to iso."),
        size: z.number().int().min(MIN_IMAGE_SIZE).max(MAX_IMAGE_SIZE).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ model_id, views, size }) => {
      const model = await findVisible(model_id);
      if (!model) return fail(NOT_VISIBLE);
      const wanted: Array<ViewName> = views ?? ["iso"];
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [...new Set(wanted)],
        imageSize: size ?? DEFAULT_RENDER_SIZE,
        wait: true,
      });
      if (!compiled) return fail("This model has no versions yet.");
      return {
        content: [text(`Version ${compiled.version}:`), ...describeCompile(compiled.result)],
      };
    },
  );

  server.registerTool(
    "inspect",
    {
      title: "Inspect geometry",
      description:
        "Compiles the current version and returns its bounding box, volume, triangle count, manifold check and parameters, and the same measurements for each named part, without pictures.",
      inputSchema: z.object({ model_id: anyModel }),
      annotations: READ_ONLY,
    },
    async ({ model_id }) => {
      const model = await findVisible(model_id);
      if (!model) return fail(NOT_VISIBLE);
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: EDIT_PREVIEW_SIZE,
        wait: true,
      });
      if (!compiled) return fail("This model has no versions yet.");
      return {
        content: [
          json({
            version: compiled.version,
            language: model.language,
            parameters: parseParameters(model.scadCode, model.language),
          }),
          ...describeCompile(compiled.result),
        ],
      };
    },
  );

  registerMeasure(server, actor, findVisible, describeCompile);

  server.registerTool(
    "history",
    {
      title: "Version history",
      description:
        "Lists a model's versions, newest first, with author, message and whether each compiled.",
      inputSchema: z.object({
        model_id: modelId,
        limit: z.number().int().min(1).max(100).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ model_id, limit }) => {
      if (!(await findModel(model_id))) return fail(NOT_FOUND);
      const versions = await listVersions(env.DB, model_id, limit ?? 20);
      return {
        content: [
          json(
            versions.map((version) => ({
              version: version.number,
              author: version.author.label,
              message: version.message,
              at: new Date(version.createdAt).toISOString(),
              compiled: version.check?.status ?? "unknown",
            })),
          ),
        ],
      };
    },
  );

  server.registerTool(
    "diff_versions",
    {
      title: "Compare versions",
      description:
        "A unified diff of every file between two versions. `to` defaults to the newest.",
      inputSchema: z.object({
        model_id: modelId,
        from: z.number().int().min(1),
        to: z.number().int().min(1).optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ model_id, from, to }) => {
      if (!(await findModel(model_id))) return fail(NOT_FOUND);
      const older = await getVersion(env.DB, model_id, from);
      const newer =
        to === undefined ? await getHead(env.DB, model_id) : await getVersion(env.DB, model_id, to);
      if (!older || !newer)
        return fail("One of those versions does not exist. Use history to list them.");
      const newerFiles = "files" in newer ? newer.files : {};
      const paths = [...new Set([...Object.keys(older.files), ...Object.keys(newerFiles)])].sort();
      const diff = paths
        .map((path) => unifiedDiff(path, older.files[path], newerFiles[path]))
        .join("");
      return { content: [text(diff || "No differences.")] };
    },
  );

  server.registerTool(
    "revert",
    {
      title: "Restore a version",
      description:
        "Makes an older version current again by saving its files as a new version, so nothing is lost.",
      annotations: WRITE,
      inputSchema: z.object({ model_id: modelId, version: z.number().int().min(1) }),
    },
    async ({ model_id, version }) => {
      if (!(await findModel(model_id))) return fail(NOT_FOUND);
      return describeWrite(
        await revert(model_id, actor, version, {
          views: ["iso"],
          imageSize: EDIT_PREVIEW_SIZE,
          wait: true,
        }),
      );
    },
  );

  server.registerTool(
    "export",
    {
      title: "Export a file",
      description:
        "Compiles the current version and returns a download link, valid for an hour: 3MF or binary STL for 3D printing, or STEP for build123d models. A 3MF of a model with several named parts lays them out side by side for printing, each as its own object. Pass `part` for one named part as 3MF or STL; a STEP file always holds every part, by name.",
      annotations: READ_ONLY,
      inputSchema: z.object({
        model_id: anyModel,
        format: z
          .enum(["stl", "3mf", "step"])
          .optional()
          .describe(
            "stl (the default), 3mf or step. Prefer 3mf for slicers: it carries units and is smaller. STEP needs a build123d model.",
          ),
        part: z
          .string()
          .optional()
          .describe("One part's name, from inspect. Leave out for the whole model."),
      }),
    },
    async ({ model_id, format = "stl", part }) => {
      const model = await findVisible(model_id);
      if (!model) return fail(NOT_VISIBLE);
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: EDIT_PREVIEW_SIZE,
        wait: true,
      });
      if (!compiled) return fail("This model has no versions yet.");
      if (!compiled.result.ok) return { isError: true, content: describeCompile(compiled.result) };
      if (format === "step") {
        if (part !== undefined)
          return fail("STEP files hold every part, by name. Leave out part, or export 3MF or STL.");
        const step = compiled.result.step;
        if (!step)
          return fail("STEP export needs a build123d model. Other models export 3MF and STL.");
        const link = await storeExport(step, model.title, compiled.version, "step");
        return { content: [json({ version: compiled.version, format, ...link })] };
      }
      const { parts } = compiled.result;
      const found = parts.find(({ name }) => name === part);
      if (part !== undefined && !found) {
        return fail(`No part "${part}". Parts: ${parts.map(({ name }) => name).join(", ")}.`);
      }
      const stl = found ? partStl(compiled.result.stl, found) : compiled.result.stl;
      const title = found ? `${model.title} ${found.name}` : model.title;
      const details = { version: compiled.version, ...(found ? { part: found.name } : {}) };
      if (format === "3mf") {
        const link = await storeExport(
          await stlToThreeMf(stl, title, found ? [] : parts),
          title,
          compiled.version,
          "3mf",
        );
        return { content: [json({ ...details, format, ...link })] };
      }
      const link = await storeExport(stl, title, compiled.version);
      return { content: [json({ ...details, ...link })] };
    },
  );

  registerDesign(server, async (id, change, note) => {
    for (let attempt = 1; ; attempt++) {
      // The version is read before the files, so a save in between is refused, never lost.
      const model = await findModel(id);
      if (!model) return fail(NOT_FOUND);
      const changes = change(await readFiles(env.DB, id));
      if (typeof changes === "string") return fail(changes);
      const result = await write(id, { changes, message: note, baseVersion: model.headVersion });
      const conflicted = !result.ok && result.conflict !== undefined;
      if (!conflicted || attempt === MAX_DESIGN_ATTEMPTS) return describeWrite(result);
    }
  });
  registerPrintCheck(server, actor, findVisible);
  registerStressTest(server, actor, findVisible);
  registerBuildPlan(server, actor, findVisible);
  registerViewer(server, actor, findVisible);

  return server;
}
