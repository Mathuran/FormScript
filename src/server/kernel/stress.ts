import * as z from "zod";
import type { StressTest } from "../../lib/design";
import type { KernelRefusal, PartInfo } from "../../lib/kernel";

type Region = StressTest["load"]["region"];

/** What containers/kernel/run_stress.py reads as request.json. */
export interface StressSetup {
  hold: Array<Region>;
  load: StressTest["load"];
  material: { modulus: number; poisson: number; strength: number; layerStrength: number | null };
  layers: "x" | "y" | "z" | null;
}

export interface StressRequest {
  /** Binary STL of the one part to test. */
  stl: ArrayBuffer;
  setup: StressSetup;
}

const point = z.array(z.number()).length(3);
const reportSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    maxBendMm: z.number(),
    peakStressMpa: z.number(),
    peakAt: point,
    /** How many times the load the weakest point could take. */
    safetyFactor: z.number(),
    failsBy: z.enum(["material", "layers"]),
    weakestAt: point,
    layerPullMpa: z.number().nullable(),
    /** The part was divided into bricks at most this long. */
    cellMm: z.number(),
    unknowns: z.number(),
    thinnestWallMm: z.number().nullable(),
    wallIsCoarse: z.boolean(),
    gapsFused: z.boolean(),
    piecesLeftOut: z.number(),
    longestMm: z.number(),
    /** How the answer moved from a run with bigger bricks. Null if the part was too thin for one. */
    coarserRun: z
      .object({ cellMm: z.number(), peakChange: z.number(), bendChange: z.number() })
      .nullable(),
  }),
  z.object({ ok: z.literal(false), reason: z.string(), message: z.string() }),
]);
export type StressReport = Extract<z.infer<typeof reportSchema>, { ok: true }>;

export type StressResult =
  | {
      ok: true;
      report: StressReport;
      /** PNG of the bent part, coloured by stress. */
      picture: ArrayBuffer;
      /** One little-endian float32 per triangle of the part: the highest stress on it, in MPa. */
      triangleStress: ArrayBuffer;
    }
  /** The part or the setup cannot be tested as given. The message says what to change. */
  | { ok: false; reason: KernelRefusal | "setup"; message: string };

/** Reads result.json from run_stress.py. Null if it is not in the expected form. */
export function readStressReport(json: string) {
  try {
    const parsed = reportSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const HEADER_BYTES = 84;
const TRIANGLE_BYTES = 50;

/** The STL of one part, cut out of the model's merged STL. */
export function partStl(stl: ArrayBuffer, part: PartInfo): ArrayBuffer {
  const start = HEADER_BYTES + part.firstTriangle * TRIANGLE_BYTES;
  const body = new Uint8Array(stl, start, part.triangleCount * TRIANGLE_BYTES);
  const cut = new Uint8Array(HEADER_BYTES + body.byteLength);
  new DataView(cut.buffer).setUint32(80, part.triangleCount, true);
  cut.set(body, HEADER_BYTES);
  return cut.buffer;
}
