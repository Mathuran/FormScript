import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import * as z from "zod";
import { cadModels } from "../../db/schema";
import { viewerBuild } from "../../lib/build-plan";
import { readDesign } from "../../lib/design";
import { JOLT_PATH } from "../../lib/physics/jolt";
import { parseParameters, updateParameter } from "../../lib/parameters";
import { VIEWER_URI, WORKSPACE_URI } from "../../lib/viewer";
import { storeExport } from "../exports";
import { geometryHash } from "../geometry-hash";
import { compileOnServer } from "../kernel";
import { workspace } from "../workspace";
import { createAuth, mcpResource } from "../../lib/auth";
import { EMBED_TOKEN_TTL_MS, claudeSandboxHost, embedTokenIdentifier } from "../../lib/embed";
import { shareUrl } from "../sharing";
import { listVersions, readFiles } from "../workspace/versions";
import { READ_ONLY } from "./annotations";
import { VIEWER_HTML } from "./viewer.gen";
import type { KernelResult } from "../../lib/kernel";
import type { ViewerModel, WorkspaceModel, WorkspaceSummary } from "../../lib/viewer";
import type { ModelRow } from "../sharing";
import type { Actor } from "../workspace";
import type { McpServer } from "@modelcontextprotocol/server";

function problemOf(result: KernelResult | undefined) {
  if (!result) return "This model has no versions yet.";
  if (result.ok) return null;
  if (result.reason === "source") {
    const first = result.diagnostics.find((diagnostic) => diagnostic.severity === "error");
    const where = first?.file ? `${first.file}${first.line ? `:${first.line}` : ""}: ` : "";
    return `Does not compile. ${where}${first?.message ?? ""}`.trim();
  }
  return result.message;
}

/** A model as the 3D viewer shows it. `files` are the ones `result` was compiled from. */
export async function viewerModel(
  model: ModelRow,
  actor: Actor,
  version: number,
  files: Record<string, string>,
  result: KernelResult | undefined,
): Promise<ViewerModel> {
  const stl = result?.ok ? await storeExport(result.stl, model.title, version) : null;
  const read = readDesign(files);
  const design = read.ok ? read.design : null;
  const isOwner = model.userId === actor.userId;
  const base = env.BETTER_AUTH_URL;
  return {
    id: model.id,
    title: model.title,
    version,
    readOnly: !isOwner,
    parameters: parseParameters(files[model.entryFile] ?? "", model.language),
    stlUrl: stl?.url ?? null,
    parts: result?.ok
      ? result.parts.map((part) => {
          const { color, material, quantity } = design?.parts?.[part.name] ?? {};
          return {
            ...part,
            ...(color ? { color } : {}),
            ...(material ? { material } : {}),
            ...(quantity ? { quantity } : {}),
          };
        })
      : [],
    joints: design?.joints ?? [],
    build: design ? viewerBuild(design, geometryHash(files, model.entryFile)) : null,
    physicsUrl: new URL(JOLT_PATH, base).href,
    problem: problemOf(result),
    studioUrl: isOwner
      ? new URL(`/studio/${model.id}`, base).href
      : model.shareSlug
        ? new URL(`/m/${model.shareSlug}`, base).href
        : null,
  };
}

/** How many of the user's models the workspace library lists. */
const LIBRARY_SIZE = 100;
const WORKSPACE_VERSIONS = 30;

/** A model as the workspace app shows it: the 3D view plus files, history and sharing. */
async function workspaceModel(model: ModelRow, actor: Actor): Promise<WorkspaceModel> {
  const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
    views: [],
    imageSize: 512,
    wait: true,
  });
  const files = await readFiles(env.DB, model.id);
  const view = await viewerModel(
    model,
    actor,
    compiled?.version ?? model.headVersion,
    files,
    compiled?.result,
  );
  const isOwner = model.userId === actor.userId;
  const versions = isOwner ? await listVersions(env.DB, model.id, WORKSPACE_VERSIONS) : [];
  return {
    ...view,
    language: model.language,
    entryFile: model.entryFile,
    files,
    visibility: model.visibility,
    shareUrl: model.shareSlug && model.visibility !== "private" ? shareUrl(model.shareSlug) : null,
    versions: versions.map((version) => ({
      number: version.number,
      author: version.author.label,
      message: version.message,
      createdAt: version.createdAt,
      check: version.check?.status ?? null,
    })),
  };
}

/**
 * The MCP App: an interactive 3D view with sliders that hosts such as Claude and ChatGPT show
 * inline. show_model opens it; preview_params is called by the view itself as sliders move.
 */
export function registerViewer(
  server: McpServer,
  actor: Actor,
  findVisible: (ref: string) => Promise<ModelRow | null>,
) {
  const origin = new URL(env.BETTER_AUTH_URL).origin;
  // The views download meshes from signed links on this server, and load its physics engine as a
  // script. Claude serves its fonts from assets.claude.ai, which the views load through
  // applyHostFonts.
  const csp = { connectDomains: [origin], resourceDomains: [origin, "https://assets.claude.ai"] };

  async function library(): Promise<Array<WorkspaceSummary>> {
    const rows = await drizzle(env.DB)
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
      .limit(LIBRARY_SIZE);
    return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.getTime() }));
  }

  registerAppResource(
    server,
    "FormScript 3D viewer",
    VIEWER_URI,
    { description: "An interactive 3D view of a model with its parameter sliders." },
    () => ({
      contents: [
        {
          uri: VIEWER_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: VIEWER_HTML,
          _meta: { ui: { csp, prefersBorder: true } },
        },
      ],
    }),
  );

  // The same page, opened as the workspace. Claude opens it beside the chat when it can.
  registerAppResource(
    server,
    "FormScript workspace",
    WORKSPACE_URI,
    { description: "The user's FormScript library, with a 3D editor for each model." },
    async () => ({
      contents: [
        {
          uri: WORKSPACE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: VIEWER_HTML,
          _meta: {
            ui: {
              // The workspace can frame the Studio from this site. Claude needs a fixed sandbox
              // host for that, which the Studio's frame-ancestors header names.
              csp: { ...csp, frameDomains: [origin] },
              domain: await claudeSandboxHost(mcpResource(env)),
              prefersBorder: true,
              preferredDisplayMode: "fullscreen",
            },
          },
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "studio_sign_in",
    {
      title: "Sign the embedded Studio in",
      description:
        "A one-time token, valid for a minute, that signs the Studio framed inside the workspace into the user's account.",
      inputSchema: z.object({ model_id: z.string() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: WORKSPACE_URI, visibility: ["app"] } },
    },
    async ({ model_id }) => {
      const model = await findVisible(model_id);
      if (model?.userId !== actor.userId) {
        return {
          isError: true,
          content: [{ type: "text", text: "The Studio opens only the user's own models." }],
        };
      }
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const token = btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const context = await createAuth(env).$context;
      await context.internalAdapter.createVerificationValue({
        identifier: await embedTokenIdentifier(token),
        value: actor.userId,
        expiresAt: new Date(Date.now() + EMBED_TOKEN_TTL_MS),
      });
      const url = new URL("/embed/studio", env.BETTER_AUTH_URL);
      url.searchParams.set("model", model.id);
      return {
        content: [{ type: "text", text: "Studio sign-in ready." }],
        structuredContent: { studio: { url: url.href, origin, token } },
      };
    },
  );

  registerAppTool(
    server,
    "open_workspace",
    {
      title: "FormScript workspace",
      description:
        "Opens the user's FormScript workspace: their model library, and a 3D editor where they can turn a model, move its sliders, edit its code, restore versions and share it. Pass model_id to open one model. Use it when the user wants to browse or work on their models themselves.",
      inputSchema: z.object({
        model_id: z
          .string()
          .optional()
          .describe(
            "A model to open: one of the user's ids, or a share link. Leave out for the library.",
          ),
      }),
      annotations: READ_ONLY,
      _meta: {
        ui: { resourceUri: WORKSPACE_URI },
        // Lists the workspace as an app people can open from Claude without asking for it.
        "openai/ui": { entrypoints: [{ type: "global" }] },
      },
    },
    async ({ model_id }) => {
      const models = await library();
      const found = model_id ? await findVisible(model_id) : null;
      if (model_id && !found) {
        return {
          isError: true,
          content: [{ type: "text", text: "No model you can see matches that." }],
        };
      }
      const open = found ? await workspaceModel(found, actor) : null;
      const summary = open
        ? `Opened ${open.title} v${open.version} in the FormScript workspace.`
        : `Opened the FormScript workspace with ${models.length} model${models.length === 1 ? "" : "s"}.`;
      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { workspace: { models, open } },
      };
    },
  );

  registerAppTool(
    server,
    "workspace_library",
    {
      title: "List models for the workspace",
      description: "The user's models, newest first, for the workspace app.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: WORKSPACE_URI, visibility: ["app"] } },
    },
    async () => {
      const models = await library();
      return {
        content: [{ type: "text", text: `${models.length} models.` }],
        structuredContent: { workspace: { models, open: null } },
      };
    },
  );

  registerAppTool(
    server,
    "workspace_head",
    {
      title: "Check a model for new versions",
      description:
        "The newest version of a model and who saved it, so the workspace can follow edits.",
      inputSchema: z.object({ model_id: z.string() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: WORKSPACE_URI, visibility: ["app"] } },
    },
    async ({ model_id }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return {
          isError: true,
          content: [{ type: "text", text: "No model you can see matches that." }],
        };
      }
      const isOwner = model.userId === actor.userId;
      const [head] = isOwner ? await listVersions(env.DB, model.id, 1) : [];
      return {
        content: [{ type: "text", text: `Version ${model.headVersion}.` }],
        structuredContent: {
          head: { version: model.headVersion, author: head?.author.label ?? null },
        },
      };
    },
  );

  registerAppTool(
    server,
    "workspace_model",
    {
      title: "Open a model in the workspace",
      description: "One model with its files, versions and sharing, for the workspace app.",
      inputSchema: z.object({ model_id: z.string() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: WORKSPACE_URI, visibility: ["app"] } },
    },
    async ({ model_id }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return {
          isError: true,
          content: [{ type: "text", text: "No model you can see matches that." }],
        };
      }
      const open = await workspaceModel(model, actor);
      return {
        content: [{ type: "text", text: `${open.title} v${open.version}.` }],
        structuredContent: { model: open },
      };
    },
  );

  registerAppTool(
    server,
    "show_model",
    {
      title: "Show a model in 3D",
      description:
        "Shows a model as an interactive 3D view with its parameter sliders, in hosts that support MCP Apps. The user can turn the model and try slider values; you are told what they try, and they can save values as a new version.",
      inputSchema: z.object({
        model_id: z
          .string()
          .describe(
            "One of the user's model ids, or a share link to anyone's unlisted or public model.",
          ),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: VIEWER_URI } },
    },
    async ({ model_id }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return {
          isError: true,
          content: [{ type: "text", text: "No model you can see matches that." }],
        };
      }
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: 512,
        wait: true,
      });
      const files = await readFiles(env.DB, model.id);
      const view = await viewerModel(
        model,
        actor,
        compiled?.version ?? model.headVersion,
        files,
        compiled?.result,
      );
      const summary = view.problem
        ? `Showing ${model.title} v${view.version}. ${view.problem}`
        : `Showing ${model.title} v${view.version} in the 3D viewer with ${view.parameters.length} sliders.`;
      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { model: view },
      };
    },
  );

  registerAppTool(
    server,
    "preview_params",
    {
      title: "Preview parameter values",
      description:
        "Compiles a model with different Customizer values without saving, for the 3D viewer.",
      inputSchema: z.object({
        model_id: z.string(),
        values: z.record(z.string(), z.number()),
      }),
      annotations: READ_ONLY,
      // Only the view calls this; the agent uses set_params to save values.
      _meta: { ui: { resourceUri: VIEWER_URI, visibility: ["app"] } },
    },
    async ({ model_id, values }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return {
          isError: true,
          content: [{ type: "text", text: "No model you can see matches that." }],
        };
      }
      const files = await readFiles(env.DB, model.id);
      let source = files[model.entryFile] ?? "";
      const known = new Set(
        parseParameters(source, model.language).map((parameter) => parameter.name),
      );
      for (const [name, value] of Object.entries(values)) {
        if (known.has(name)) source = updateParameter(source, model.language, name, value);
      }
      const previewed = { ...files, [model.entryFile]: source };
      const result = await compileOnServer(actor.userId, model.id, {
        language: model.language,
        files: previewed,
        entry: model.entryFile,
        views: [],
        imageSize: 512,
      });
      const view = await viewerModel(model, actor, model.headVersion, previewed, result);
      return {
        content: [{ type: "text", text: view.problem ?? "Preview ready." }],
        structuredContent: { model: view },
      };
    },
  );
}
