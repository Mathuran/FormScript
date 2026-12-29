import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { env } from "cloudflare:workers";
import * as z from "zod";
import { buildPlanText, partsWithoutStep } from "../../lib/build-plan";
import { DESIGN_FILE, buildPlanInput, readDesign, unknownParts } from "../../lib/design";
import { VIEWER_URI } from "../../lib/viewer";
import { geometryHash } from "../geometry-hash";
import { workspace } from "../workspace";
import { getVersion } from "../workspace/versions";
import { IDEMPOTENT_WRITE, READ_ONLY } from "./annotations";
import { viewerModel } from "./viewer";
import type { Design } from "../../lib/design";
import type { ModelRow } from "../sharing";
import type { Actor } from "../workspace";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";

const text = (value: string): CallToolResult => ({ content: [{ type: "text", text: value }] });
const fail = (error: string): CallToolResult => ({ ...text(error), isError: true });

const NOT_VISIBLE = "No model you can see matches that. Use list_models to find one.";
const NO_VERSIONS = "This model has no versions yet.";

/** Adds `set_build_plan` and `show_build_plan`. */
export function registerBuildPlan(
  server: McpServer,
  actor: Actor,
  findVisible: (ref: string) => Promise<ModelRow | null>,
) {
  /** Compiles the newest version, and reads the files of that same version. */
  async function readHead(model: ModelRow) {
    const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
      views: [],
      imageSize: 512,
      wait: true,
    });
    const saved = compiled && (await getVersion(env.DB, model.id, compiled.version));
    return saved ? { ...compiled, files: saved.files, entry: saved.entryFile } : null;
  }

  server.registerTool(
    "set_build_plan",
    {
      title: "Write build steps",
      description: `Writes how to put a design together: the steps in order, and a shopping list. Replaces the whole plan and saves a new version. In each step, list the parts it adds, by the names inspect gives; the user sees them highlighted, with the parts of earlier steps in place and later ones hidden, so put every part in a step. Write for someone holding the printed parts: one action per step, naming the screws or glue it uses. Write the steps once the geometry is settled, and again if it changes. How many of each part to print is \`parts.<name>.quantity\` in ${DESIGN_FILE}. Use show_build_plan to show the result.`,
      annotations: IDEMPOTENT_WRITE,
      inputSchema: z.object({
        model_id: z.string().describe("The model's id, from list_models or create_model."),
        steps: buildPlanInput.steps.describe(
          "In building order. `direction` is the way the step's parts move into place, such as [0, 0, -1] for a lid lowered from above.",
        ),
        items: buildPlanInput.items.describe(
          "Things to buy, such as screws, magnets and glue, with exact sizes. Pass [] if there are none.",
        ),
        message: z.string().max(500).optional().describe("A short note for the model's history."),
      }),
    },
    async ({ model_id, steps, items, message }) => {
      const model = await findVisible(model_id);
      if (!model) return fail(NOT_VISIBLE);
      if (model.userId !== actor.userId) {
        return fail(
          "This is someone else's model. Use fork_model to copy it, then write the steps.",
        );
      }
      const head = await readHead(model);
      if (!head) return fail(NO_VERSIONS);
      const { result, version, files, entry } = head;
      if (!result.ok) {
        return fail(
          result.reason === "source"
            ? "The model does not compile, so the parts are not known. Use inspect to see the errors, and fix them first."
            : result.message,
        );
      }
      const read = readDesign(files);
      if (!read.ok) return fail(`${read.error}\nFix it with edit_file first.`);

      const names = result.parts.map(({ name }) => name);
      const missing = unknownParts({ version: 1, build: { steps } }, names);
      if (missing.length > 0) {
        const lines = missing.map(
          ({ path, name }) =>
            `- ${path.replace(/^build\./, "")}: there is no part named "${name}".`,
        );
        return fail(`Nothing was saved.\n${lines.join("\n")}\nParts: ${names.join(", ")}.`);
      }

      const design: Design = {
        ...read.design,
        build: { geometry: geometryHash(files, entry), steps, items },
      };
      const written = await workspace(model.id).write(model.id, actor, {
        changes: { [DESIGN_FILE]: `${JSON.stringify(design, null, 2)}\n` },
        // The names and the hash are for this version, so a newer one refuses the write.
        baseVersion: version,
        message: message ?? "Wrote the build steps",
      });
      if (!written.ok) return fail(written.error);
      const unused = partsWithoutStep(steps, names);
      return text(
        [
          written.changed
            ? `Saved version ${written.version.number}, with ${steps.length} build step(s) and ${items.length} item(s) to buy.`
            : `Nothing changed; the model is still at version ${written.version.number}.`,
          ...(unused.length > 0
            ? [`No step adds these parts, so the steps never show them: ${unused.join(", ")}.`]
            : []),
        ].join("\n"),
      );
    },
  );

  registerAppTool(
    server,
    "show_build_plan",
    {
      title: "Show how to build it",
      description:
        "Shows how to build a design: the parts to print with their files, the shopping list, and each step in 3D, in hosts that support MCP Apps. Also returns the whole plan as text, and says if the design has changed since the steps were written. Write the steps first with set_build_plan.",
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
      if (!model) return fail(NOT_VISIBLE);
      const head = await readHead(model);
      if (!head) return fail(NO_VERSIONS);
      const read = readDesign(head.files);
      if (!read.ok) return fail(read.error);
      const view = await viewerModel(model, actor, head.version, head.files, head.result);
      if (!view.build) {
        return fail(
          view.readOnly
            ? "This model has no build steps."
            : "This model has no build steps yet. Write them with set_build_plan.",
        );
      }
      const plan = buildPlanText(view, view.build, view.parts);
      return {
        ...text(view.problem ? `${view.problem}\n\n${plan}` : plan),
        structuredContent: { model: view, view: "build" },
      };
    },
  );
}
