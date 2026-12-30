import * as z from "zod";
import { partStl } from "../../lib/kernel";
import { readMesh } from "../../lib/mesh";
import {
  DEFAULT_MAX_OVERHANG,
  DEFAULT_MIN_WALL,
  checkPrintability,
  worstStatus,
} from "../../lib/printability";
import { DEFAULT_PRINTER, PRINTERS, PRINTER_IDS } from "../../lib/printers";
import { workspace } from "../workspace";
import { READ_ONLY } from "./annotations";
import type { ModelRow } from "../sharing";
import type { Actor } from "../workspace";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";

const side = z.number().positive().max(5_000);

const reply = (value: unknown, isError = false): CallToolResult => ({
  content: [
    { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) },
  ],
  ...(isError ? { isError } : {}),
});

/** Adds `check_printability`. `findVisible` returns a model the user may read, or null. */
export function registerPrintCheck(
  server: McpServer,
  actor: Actor,
  findVisible: (ref: string) => Promise<ModelRow | null>,
) {
  server.registerTool(
    "check_printability",
    {
      title: "Check printability",
      description:
        "Compiles the current version and checks it for filament (FDM) 3D printing in the orientation it is modelled in, with its lowest point on the bed. Named parts are checked one by one, as they print separately: watertight surface, bed fit, overhangs that need support, thin walls and bed contact. Each check is pass, warn or fail, with the coordinates of the problems so you can find them in the source.",
      annotations: READ_ONLY,
      inputSchema: z.object({
        model_id: z
          .string()
          .describe(
            "One of the user's model ids, or the share link (or slug) of anyone's unlisted or public model.",
          ),
        part: z
          .string()
          .optional()
          .describe("One part's name, from inspect. Leave out to check every part."),
        printer: z
          .enum(PRINTER_IDS)
          .optional()
          .describe(
            `The printer whose build volume to use. Defaults to ${DEFAULT_PRINTER} (256 mm cube). Ask the user if you do not know and the model is large.`,
          ),
        bed: z
          .object({ x: side, y: side, z: side })
          .optional()
          .describe(
            "The build volume in millimetres, for a printer not listed. Overrides printer.",
          ),
        max_overhang: z
          .number()
          .min(0)
          .max(90)
          .optional()
          .describe(
            `Degrees from vertical that print without support. Defaults to ${DEFAULT_MAX_OVERHANG}.`,
          ),
        min_wall: z
          .number()
          .min(0.1)
          .max(10)
          .optional()
          .describe(
            `Thinnest acceptable wall in millimetres, usually twice the nozzle width. Defaults to ${DEFAULT_MIN_WALL}.`,
          ),
      }),
    },
    async ({ model_id, part, printer = DEFAULT_PRINTER, bed, max_overhang, min_wall }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return reply("No model you can see matches that. Use list_models to find one.", true);
      }
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: 384,
        wait: true,
      });
      if (!compiled) return reply("This model has no versions yet.", true);
      const { result, version } = compiled;
      if (!result.ok) {
        return reply(
          result.reason === "source"
            ? { version, compiled: false, errors: result.diagnostics }
            : { version, compiled: false, reason: result.reason, message: result.message },
          true,
        );
      }
      const wanted = result.parts.filter(({ name }) => part === undefined || name === part);
      if (wanted.length === 0) {
        const names = result.parts.map(({ name }) => name).join(", ");
        return reply(`No part "${part}". Parts: ${names}.`, true);
      }
      const settings = {
        bed: bed ?? PRINTERS[printer].bed,
        maxOverhang: max_overhang ?? DEFAULT_MAX_OVERHANG,
        minWall: min_wall ?? DEFAULT_MIN_WALL,
      };
      const reports = wanted.flatMap((info) => {
        const mesh = readMesh(partStl(result.stl, info));
        if (!mesh) return [];
        const { status, checks } = checkPrintability(mesh, settings);
        return {
          part: info.name,
          status,
          checks: checks.map(({ id, status: outcome, summary, spots }) => ({
            id,
            status: outcome,
            summary,
            ...(spots.length > 0 ? { spots } : {}),
          })),
        };
      });
      const [first] = reports;
      if (!first) return reply("The compiled model has no geometry to check.", true);
      const about = {
        version,
        status: worstStatus(reports.map(({ status }) => status)),
        printer: bed ? "custom" : PRINTERS[printer].name,
        settings,
      };
      // Most models are one part, whose name says nothing.
      return reply(
        result.parts.length === 1
          ? { ...about, checks: first.checks }
          : { ...about, parts: reports },
      );
    },
  );
}
