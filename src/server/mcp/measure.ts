import * as z from "zod";
import { allFeatures, measureBetween, readFeatures } from "../../lib/measure";
import { probe } from "../../lib/measure/probe";
import { readMesh } from "../../lib/mesh";
import { workspace } from "../workspace";
import { READ_ONLY } from "./annotations";
import type { FaceFeature, ModelFeatures, RoundFeature, Target } from "../../lib/measure";
import type { GeometryStats, KernelResult } from "../../lib/kernel";
import type { Vec3 } from "../../lib/selection";
import type { ModelRow } from "../sharing";
import type { Actor } from "../workspace";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const MAX_REQUESTS = 20;
/** Finding features in a denser mesh than this would take the Worker too long. */
const MAX_TRIANGLES = 250_000;

const DESCRIPTION = `Compiles the current version and measures it, in millimetres, so you can check dimensions instead of guessing from pictures.

With only model_id it returns the overall size, volume, surface area, centre of mass and separate bodies, plus the features it finds, each with an id: holes (H1: diameter, depth, through or blind, where the axis starts and ends), posts (P1: the outside of a full cylinder), arcs (A1: fillets and rounded corners) and flat faces (F1, largest first).

Pass \`between\` for distances between features or points, such as hole spacing or the gap between two walls. Pass \`thickness\` for the wall thicknesses and gaps along a straight line. Feature ids belong to one version: after an edit, call it again without \`between\` to get the new ids.`;

const vector = z.tuple([z.number(), z.number(), z.number()]);
const target = z
  .union([z.string(), vector])
  .describe('A feature id such as "H1" or "F2", or a point as [x, y, z].');

const round = (value: number, digits = 3) => {
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
  // Not -0, which would read as a direction.
  return rounded === 0 ? 0 : rounded;
};
const at = ([x, y, z_]: Vec3): Vec3 => [round(x), round(y), round(z_)];
const direction = ([x, y, z_]: Vec3): Vec3 => [round(x, 4), round(y, 4), round(z_, 4)];

const describeHole = (hole: RoundFeature) => ({
  id: hole.id,
  diameter: round(hole.diameter),
  largestPin: round(hole.acrossFlats),
  depth: round(hole.length),
  through: hole.through,
  ...(hole.stepped ? { narrowsToSmallerHole: true } : {}),
  axis: direction(hole.axis),
  from: at(hole.start),
  to: at(hole.end),
});

const describePost = (post: RoundFeature) => ({
  id: post.id,
  diameter: round(post.diameter),
  height: round(post.length),
  axis: direction(post.axis),
  from: at(post.start),
  to: at(post.end),
});

const describeArc = (arc: RoundFeature) => ({
  id: arc.id,
  radius: round(arc.diameter / 2),
  degrees: round(arc.angle, 1),
  curve: arc.concave ? "inside" : "outside",
  length: round(arc.length),
  axis: direction(arc.axis),
  from: at(arc.start),
  to: at(arc.end),
});

const describeFace = (face: FaceFeature) => ({
  id: face.id,
  area: round(face.area, 2),
  facing: direction(face.normal),
  centre: at(face.centre),
  min: at(face.min),
  max: at(face.max),
});

function describeAll(stats: GeometryStats, features: ModelFeatures, limit: number) {
  const { min, max, size } = stats.boundingBox;
  const point = ({ x, y, z: up }: typeof min) => at([x, y, up]);
  const list = <T, TShown>(items: Array<T>, show: (item: T) => TShown) => ({
    count: items.length,
    ...(items.length > limit ? { showing: limit } : {}),
    list: items.slice(0, limit).map(show),
  });
  return {
    size: point(size),
    min: point(min),
    max: point(max),
    volume: stats.volume,
    surfaceArea: round(features.surfaceArea, 2),
    centreOfMass: at(features.centreOfMass),
    watertight: stats.manifold,
    bodies: list(features.bodies, (body) => ({
      volume: round(Math.abs(body.volume)),
      ...(body.volume < 0 ? { closedCavity: true } : {}),
      min: at(body.min),
      max: at(body.max),
    })),
    holes: list(features.holes, describeHole),
    posts: list(features.posts, describePost),
    arcs: list(features.arcs, describeArc),
    faces: list(features.faces, describeFace),
  };
}

const text = (value: string) => ({ type: "text" as const, text: value });
const fail = (error: string): CallToolResult => ({ isError: true, content: [text(error)] });

/** One line per listed item, which is far shorter than indenting every number. */
function compact(value: Record<string, unknown>) {
  const lines = Object.entries(value).map(([key, item]) => {
    const body = JSON.stringify(item).replaceAll(
      /([[,])\{"(id|volume|from|along)"/g,
      '$1\n    {"$2"',
    );
    return `  ${JSON.stringify(key)}: ${body}`;
  });
  return text(`{\n${lines.join(",\n")}\n}`);
}

/**
 * Registers `measure`. `describeFailure` says why a compile failed the way the other tools do.
 */
export function registerMeasure(
  server: McpServer,
  actor: Actor,
  findVisible: (ref: string) => Promise<ModelRow | null>,
  describeFailure: (result: KernelResult) => CallToolResult["content"],
) {
  server.registerTool(
    "measure",
    {
      title: "Measure a model",
      description: DESCRIPTION,
      inputSchema: z.object({
        model_id: z
          .string()
          .describe("One of the user's model ids, or the share link of a visible model."),
        between: z
          .array(z.object({ from: target, to: target }))
          .min(1)
          .max(MAX_REQUESTS)
          .optional()
          .describe(
            "Distances to measure. Faces and axes count as endless: two holes give the spacing of their axes, two parallel faces the gap between them.",
          ),
        thickness: z
          .array(
            z.object({
              through: vector.describe("Any point on the line, as [x, y, z]."),
              direction: z
                .union([z.enum(["x", "y", "z"]), vector])
                .describe("An axis, or a direction as [x, y, z]."),
            }),
          )
          .min(1)
          .max(MAX_REQUESTS)
          .optional()
          .describe("Straight lines through the whole model to read wall thicknesses along."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`How many of each kind of feature to list. Defaults to ${DEFAULT_LIMIT}.`),
      }),
      annotations: READ_ONLY,
    },
    async ({ model_id, between, thickness, limit = DEFAULT_LIMIT }) => {
      const model = await findVisible(model_id);
      if (!model) {
        return fail("No model you can see matches that. Use list_models or search_gallery.");
      }
      const compiled = await workspace(model.id).compileHead(model.id, actor.userId, {
        views: [],
        imageSize: 384,
        wait: true,
      });
      if (!compiled) return fail("This model has no versions yet.");
      const { result, version } = compiled;
      if (!result.ok) return { isError: true, content: describeFailure(result) };
      const mesh = readMesh(result.stl);
      if (!mesh) return fail("The compiled mesh could not be read.");
      const triangles = mesh.triangles.length / 3;
      const needsFeatures =
        (!between && !thickness) ||
        between?.some(({ from, to }) => typeof from === "string" || typeof to === "string");
      if (needsFeatures && triangles > MAX_TRIANGLES) {
        return fail(
          `This model has ${triangles} triangles, too many to find features in. Lower $fn or its mesh detail, use inspect for the overall size, or measure between points.`,
        );
      }
      const features = needsFeatures ? readFeatures(mesh) : null;
      if (!between && !thickness && features) {
        return {
          content: [compact({ version, ...describeAll(result.stats, features, limit) })],
        };
      }

      const byId = new Map(
        (features ? allFeatures(features) : []).map((feature) => [feature.id, feature]),
      );
      const find = (ref: string | Vec3): Target | null =>
        typeof ref === "string"
          ? (byId.get(ref.trim().toUpperCase()) ?? null)
          : { kind: "point", point: ref };
      const distances = [];
      for (const pair of between ?? []) {
        const [from, to] = [find(pair.from), find(pair.to)];
        if (!from || !to) {
          return fail(
            `Version ${version} has no feature "${String(from ? pair.to : pair.from)}". Call measure without between to list the current ids.`,
          );
        }
        const measured = measureBetween(from, to);
        const name = (target_: Target) =>
          target_.kind === "point"
            ? { point: at(target_.point) }
            : target_.kind === "face"
              ? { id: target_.id, facing: direction(target_.normal) }
              : { id: target_.id, [target_.kind]: `diameter ${round(target_.diameter)}` };
        const offset = measured.to.map((value, axis) => value - (measured.from[axis] ?? 0));
        distances.push({
          from: name(from),
          to: name(to),
          distance: measured.distance === null ? null : round(measured.distance),
          measured: measured.description,
          ...(measured.edgeToEdge === undefined ? {} : { edgeToEdge: round(measured.edgeToEdge) }),
          ...(measured.angle === undefined ? {} : { degrees: round(measured.angle, 2) }),
          ...(measured.distance === null
            ? {}
            : { offset: at([offset[0] ?? 0, offset[1] ?? 0, offset[2] ?? 0]) }),
        });
      }
      const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } satisfies Record<string, Vec3>;
      const lines = (thickness ?? []).map((line) => {
        const along: Vec3 =
          typeof line.direction === "string" ? AXES[line.direction] : line.direction;
        const { spans, warning } = probe(mesh, line.through, along);
        return {
          along: line.direction,
          through: line.through,
          ...(warning
            ? { warning }
            : spans.length === 0
              ? { note: "This line misses the model." }
              : {}),
          spans: spans.map((span) => ({
            [span.kind]: round(span.length),
            start: at(span.from),
            end: at(span.to),
          })),
        };
      });
      return {
        content: [
          compact({
            version,
            ...(between ? { distances } : {}),
            ...(thickness ? { thickness: lines } : {}),
          }),
        ],
      };
    },
  );
}
