import * as z from "zod";
import { DESIGN_FILE, designSchema, readDesign } from "../../lib/design";
import { WRITE } from "./annotations";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { Design } from "../../lib/design";

const { parts, joints, stressTests, build } = designSchema.shape;

/** `edit_design`: changes formscript.json section by section, so an agent need not rewrite it. */
export function registerDesign(
  server: McpServer,
  /** Saves files of a model the caller owns, and describes the new version. */
  save: (
    modelId: string,
    change: (files: Record<string, string>) => Record<string, string> | string,
    message: string,
  ) => Promise<CallToolResult>,
) {
  server.registerTool(
    "edit_design",
    {
      title: "Edit design facts",
      description: `Records facts about a design that are not geometry, such as part colours, materials and joints, in the model's ${DESIGN_FILE}. Saves a new version and compiles it. Each section you pass replaces that section, except \`parts\`, where only the parts you name are replaced. Pass null to remove a section. Lengths are millimetres, angles degrees, and coordinates are the assembled pose.

Name parts in the code first, modelled where they sit in the assembly; inspect lists them. build123d: set each shape's label and call show(base, lid). JSCAD: return { base, lid } from main(). OpenSCAD: declare \`part = "all"; // [all, base, lid]\` in the entry file and draw only the chosen part, or every part for "all". At most 12 parts.`,
      annotations: WRITE,
      inputSchema: z.object({
        model_id: z.string().describe("The model's id, from list_models or create_model."),
        parts: parts.unwrap().nullable().optional().describe("Facts by part name."),
        joints: joints.unwrap().nullable().optional().describe("How parts move together."),
        stress_tests: stressTests.unwrap().nullable().optional(),
        build: build.unwrap().nullable().optional().describe("Assembly steps and items to buy."),
        message: z.string().max(500).optional().describe("A short note for the model's history."),
      }),
    },
    async (input) =>
      save(
        input.model_id,
        (files) => {
          const read = readDesign(files);
          if (!read.ok) return `${read.error}\nFix it with edit_file first.`;
          const next: Design = { ...read.design };
          if (input.parts === null) delete next.parts;
          else if (input.parts) next.parts = { ...next.parts, ...input.parts };
          if (input.joints === null) delete next.joints;
          else if (input.joints) next.joints = input.joints;
          if (input.stress_tests === null) delete next.stressTests;
          else if (input.stress_tests) next.stressTests = input.stress_tests;
          if (input.build === null) delete next.build;
          else if (input.build) next.build = input.build;
          return { [DESIGN_FILE]: `${JSON.stringify(next, null, 2)}\n` };
        },
        input.message ?? "Edited the design facts",
      ),
  );
}
