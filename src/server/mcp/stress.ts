import { Buffer } from "node:buffer";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { env } from "cloudflare:workers";
import * as z from "zod";
import { readDesign, stressSetup } from "../../lib/design";
import { MATERIAL_PROPERTIES } from "../../lib/materials";
import { VIEWER_URI } from "../../lib/viewer";
import { storeExport } from "../exports";
import { stressOnServer } from "../kernel";
import { partStl } from "../kernel/stress";
import { workspace } from "../workspace";
import { getVersion } from "../workspace/versions";
import { READ_ONLY } from "./annotations";
import { viewerModel } from "./viewer";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { MaterialProperties } from "../../lib/materials";
import type { ViewerStress } from "../../lib/viewer";
import type { StressReport } from "../kernel/stress";
import type { ModelRow } from "../sharing";
import type { Actor } from "../workspace";

const LEAVES_OUT = [
  "joints, screws and glue between parts",
  "impacts, repeated loads, creep and heat",
  "tipping over or sliding",
  "infill: the part is treated as solid, and a sparse print is weaker",
  "the part's own weight",
];

/** From the shapes with known answers in containers/kernel/test_stress.py. */
const ACCURACY =
  "An estimate, not a guarantee. On simple shapes with known answers, bend was within 6% and peak stress within 10%, mostly reading low. Stress right beside held and loaded regions is not counted. Printed strength varies far more than that between printers and settings.";

const round = (value: number, digits = 3) => Number(value.toPrecision(digits));
const place = (at: ReadonlyArray<number>) => at.map((value) => Math.round(value * 10) / 10);
const percent = (share: number) => `${Math.round(Math.abs(share) * 100)}%`;

/** How far the numbers can be trusted, in words an agent can pass on. */
function warningsFor(report: StressReport, material: MaterialProperties) {
  const warnings: Array<string> = [];
  const { coarserRun: coarser } = report;
  if (!coarser) {
    warnings.push(
      "The walls were too thin to repeat the test with bigger cubes, so there is no check on how settled these numbers are.",
    );
  } else {
    if (coarser.peakChange > 0.1) {
      warnings.push(
        `Peak stress was still rising: it went up ${percent(coarser.peakChange)} when the cubes shrank from ${round(coarser.cellMm)} to ${round(report.cellMm)} mm. The real peak may be higher, most often at a sharp inside corner. A fillet there lowers it.`,
      );
    }
    if (Math.abs(coarser.bendChange) > 0.1) {
      warnings.push(
        `The bend changed by ${percent(coarser.bendChange)} between two cube sizes, so treat it as rough.`,
      );
    }
  }
  if (report.wallIsCoarse) {
    warnings.push(
      `Walls about ${round(report.thinnestWallMm ?? 0)} mm thick are fewer than 3 cubes across, so stress in them is rough.`,
    );
  }
  if (report.gapsFused) {
    warnings.push(
      "Some gaps are narrower than a cube and were treated as joined, so the part may be weaker than shown.",
    );
  }
  if (report.piecesLeftOut > 0) {
    warnings.push(
      `${report.piecesLeftOut} loose piece(s) that do not link the held and loaded regions were left out.`,
    );
  }
  if (report.maxBendMm > 0.1 * report.longestMm) {
    warnings.push(
      "The part bends by more than a tenth of its length, where this method stops being accurate.",
    );
  }
  if (report.safetyFactor < 1) {
    warnings.push(
      `The load is past what ${material.name} can take, so the real part would break or stay bent, and the bend shown is too small.`,
    );
  }
  return warnings;
}

function verdict(factor: number) {
  if (factor < 1) return "Likely to fail under this load.";
  if (factor < 2) return "Might hold, with little margin. Aim for a safety factor of 2 or more.";
  return "Likely to hold this load.";
}

const fail = (error: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: error }],
});

export function registerStressTest(
  server: McpServer,
  actor: Actor,
  findVisible: (ref: string) => Promise<ModelRow | null>,
) {
  registerAppTool(
    server,
    "stress_test",
    {
      title: "Stress test a part",
      description:
        'Estimates how far one part bends under a load, where stress peaks and how close it is to breaking, with a picture. Hosts that support MCP Apps also show the part in 3D, coloured by stress. Say where the part is held and where it is loaded, each as a side of the part ("-x", "+z") or a box in millimetres in the model\'s coordinates, plus the force in newtons (1 kg weighs about 10 N, so a 2 kg weight pushing down is [0, 0, -20]). A side means the material at that very end of the part, so use a box for a hole, a hook or part of a face. Or pass `test` to run a setup saved under stressTests in formscript.json. Always tell the user that the result is an estimate, with its warnings and what it leaves out.',
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: VIEWER_URI } },
      inputSchema: z.object({
        model_id: z
          .string()
          .describe("One of the user's model ids, or the share link of a model they can see."),
        part: z
          .string()
          .optional()
          .describe("The part's name, from inspect. Not needed if the model has one part."),
        test: z.string().optional().describe("The name of a saved test. Other fields override it."),
        material: stressSetup.material.describe(
          "Defaults to the part's material in formscript.json, or else PLA.",
        ),
        hold: stressSetup.hold.optional().describe("What is held still: one region or up to four."),
        load: stressSetup.load.optional(),
        layers: stressSetup.layers.describe(
          "For printed materials: the direction layers stack up in, as the part sits in the model. Defaults to z.",
        ),
      }),
    },
    async ({ model_id, test, ...input }) => {
      const model = await findVisible(model_id);
      if (!model) return fail("No model you can see matches that. Use list_models to find one.");
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: 512,
        wait: true,
      });
      if (!compiled) return fail("This model has no versions yet.");
      const { result, version } = compiled;
      if (!result.ok) {
        return fail(
          result.reason === "source"
            ? "The model does not compile, so there is nothing to test. Use inspect to see the errors."
            : result.message,
        );
      }

      const files = (await getVersion(env.DB, model.id, version))?.files ?? {};
      const read = readDesign(files);
      if (!read.ok) return fail(read.error);
      const { design } = read;
      const saved = design.stressTests?.find(({ name }) => name === test);
      if (test !== undefined && !saved) {
        const names = design.stressTests?.map(({ name }) => name).join(", ");
        return fail(`No saved test "${test}". Saved tests: ${names || "none"}.`);
      }

      const partNames = result.parts.map(({ name }) => name).join(", ");
      const partName = input.part ?? saved?.part;
      const part =
        partName === undefined && result.parts.length === 1
          ? result.parts[0]
          : result.parts.find(({ name }) => name === partName);
      if (!part) {
        return fail(
          partName === undefined
            ? `Say which part to test: ${partNames}.`
            : `No part "${partName}". Parts: ${partNames}.`,
        );
      }
      const hold = input.hold ?? saved?.hold;
      const load = input.load ?? saved?.load;
      if (!hold || !load) return fail("Pass both hold and load, or the name of a saved test.");

      const material =
        MATERIAL_PROPERTIES[
          input.material ?? saved?.material ?? design.parts?.[part.name]?.material ?? "pla"
        ];
      const layers = material.printed ? (input.layers ?? saved?.layers ?? "z") : null;
      const outcome = await stressOnServer(actor.userId, model.id, {
        stl: partStl(result.stl, part),
        setup: {
          hold: Array.isArray(hold) ? hold : [hold],
          load,
          material: {
            modulus: material.modulus,
            poisson: material.poisson,
            strength: material.strength,
            layerStrength: material.layerStrength ?? null,
          },
          layers,
        },
      });
      if (!outcome.ok) return fail(outcome.message);

      const { report } = outcome;
      const summary = {
        estimate: verdict(report.safetyFactor),
        version,
        part: part.name,
        safetyFactor: round(report.safetyFactor),
        maxBendMm: round(report.maxBendMm),
        peakStressMpa: round(report.peakStressMpa),
        peakStressAt: place(report.peakAt),
        weakestPoint: {
          at: place(report.weakestAt),
          failsBy: report.failsBy === "layers" ? "layers pulling apart" : "the material itself",
        },
        material: {
          name: material.name,
          strengthMpa: material.strength,
          ...(material.layerStrength === undefined
            ? {}
            : { strengthAcrossLayersMpa: material.layerStrength, layersStackAlong: layers }),
          stiffnessMpa: material.modulus,
          sources: material.sources,
        },
        resolution: {
          cubeMm: round(report.cellMm),
          thinnestWallMm: report.thinnestWallMm === null ? null : round(report.thinnestWallMm),
        },
        accuracy: ACCURACY,
        warnings: warningsFor(report, material),
        leavesOut: LEAVES_OUT,
      };
      const [view, values] = await Promise.all([
        viewerModel(model, actor, version, files, result),
        storeExport(outcome.triangleStress, `${model.title} ${part.name}`, version, "stress"),
      ]);
      const stress: ViewerStress = {
        part: part.name,
        valuesUrl: values.url,
        peakMpa: report.peakStressMpa,
      };
      return {
        structuredContent: { model: { ...view, stress } },
        content: [
          { type: "text", text: JSON.stringify(summary, null, 2) },
          {
            type: "image",
            data: Buffer.from(outcome.picture).toString("base64"),
            mimeType: "image/png",
          },
        ],
      };
    },
  );
}
