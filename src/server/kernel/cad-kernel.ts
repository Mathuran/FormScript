import { Files, SandboxFileError } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import { COMPILE_TIMEOUT_MS, checkFiles } from "../../lib/kernel";
import {
  IDLE_TIMEOUT_MS,
  compileCostMicroUsd,
  currentMonth,
  reserveCompute,
  settleCompute,
} from "./compute-budget";
import { KERNEL_VERSION } from "./cache";
import { analyzeStl, parseConsole, readStats } from "./openscad-output";
import { readPythonResult } from "./python-output";
import { readStressReport } from "./stress";
import type {
  Diagnostic,
  GeometryStats,
  KernelRefusal,
  KernelRequest,
  KernelResult,
  RenderedView,
  ViewName,
} from "../../lib/kernel";
import type { StressRequest, StressResult } from "./stress";

/** The image name in wrangler.jsonc's `containers[].images`. */
const IMAGE = "kernel";
/** Compiles run as this user, created in containers/kernel/Dockerfile. Never as root. */
const KERNEL_USER = "10001:10001";
const WORK_ROOT = "/work";

export const COMPILES_PER_HOUR = 120;
const MAX_CONCURRENT_COMPILES = 2;
const MAX_LOG_LENGTH = 20_000;

/** OpenSCAD's --camera rotation (x, y, z degrees) for each view. */
const CAMERA_ROTATION: Record<ViewName, string> = {
  iso: "55,0,25",
  front: "90,0,0",
  top: "0,0,0",
  right: "90,0,90",
};

interface Refusal {
  ok: false;
  reason: KernelRefusal;
  message: string;
}
const refuse = (reason: KernelRefusal, message: string): Refusal => ({
  ok: false,
  reason,
  message,
});

/** Where the kernel version of the running container is kept. */
const RUNNING_VERSION_KEY = "kernelVersion";

class Timeout extends Error {}

/** A model built into a mesh, before any pictures are rendered. */
type Built =
  | {
      ok: true;
      stl: ArrayBuffer;
      step?: ArrayBuffer;
      stats: GeometryStats;
      diagnostics: Array<Diagnostic>;
      echoes: Array<string>;
      compileMs: number;
    }
  | Exclude<KernelResult, { ok: true }>;

/**
 * One per user, named by user id, owning that user's kernel container. Running every compile for a
 * user through one object keeps their code apart from other users' and lets it count their
 * compiles exactly. The container sleeps after IDLE_TIMEOUT_MS without work.
 */
export class CadKernel extends DurableObject<Env> {
  /** Compiles running now, and the models they belong to. Held in memory: they end with the object. */
  #running = 0;
  readonly #runningModels = new Set<string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS compile_log (at INTEGER NOT NULL)");
      if (!ctx.container?.running) return;
      if (ctx.storage.kv.get(RUNNING_VERSION_KEY) !== KERNEL_VERSION) {
        // Started before a deploy that changed the kernel. Its results would be stored as the
        // new kernel's, so the next compile starts the new image instead.
        await ctx.container.destroy();
        return;
      }
      // Each object instance must set this itself; a running container does not keep it.
      await ctx.container.setInactivityTimeout(IDLE_TIMEOUT_MS);
    });
  }

  /**
   * Compiles one model, rendering the requested views. `modelKey` identifies the model so that
   * only one compile of it runs at a time. Never throws for expected failures.
   */
  async compile(userId: string, modelKey: string, request: KernelRequest): Promise<KernelResult> {
    const filesProblem = checkFiles(request.files, request.entry, request.language);
    if (filesProblem)
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: filesProblem }],
        log: "",
        compileMs: 0,
      };
    return this.#metered(userId, modelKey, "The compile", (container, files, job, signal) =>
      this.#compileIn(container, files, job, request, signal),
    );
  }

  /**
   * Estimates how one part bends and where it would break. It has the same limits, budget and
   * time limit as a compile. Never throws for expected failures.
   */
  async stress(userId: string, modelKey: string, request: StressRequest): Promise<StressResult> {
    return this.#metered(
      userId,
      modelKey,
      "The stress test",
      async (container, files, job, signal): Promise<StressResult> => {
        const asKernel = { user: KERNEL_USER, signal };
        await files.mkdir(job, { ...asKernel, recursive: true });
        await files.writeFile(`${job}/part.stl`, new Uint8Array(request.stl), asKernel);
        await files.writeFile(`${job}/request.json`, JSON.stringify(request.setup), asKernel);
        const run = await this.#exec(container, job, signal, [
          "/opt/build123d/bin/python",
          "-I",
          "/opt/formscript/run_stress.py",
        ]);
        if (run.exitCode >= 128) {
          return refuse(
            "crashed",
            `The stress test was stopped (exit code ${run.exitCode}), most likely out of memory. Try a simpler part.`,
          );
        }
        const json = await readOptional(files, `${job}/result.json`, asKernel);
        const report = json ? readStressReport(new TextDecoder().decode(json)) : null;
        if (!report) {
          console.error("Unreadable stress result", run.output.slice(-2_000));
          return refuse("crashed", "The stress test failed unexpectedly. Try again.");
        }
        if (!report.ok) return { ok: false, reason: "setup", message: report.message };
        const picture = await readOptional(files, `${job}/stress.png`, asKernel);
        const triangleStress = await readOptional(files, `${job}/stress.f32`, asKernel);
        if (!picture || !triangleStress) {
          return refuse("crashed", "The stress test returned no picture. Try again.");
        }
        return { ok: true, report, picture, triangleStress };
      },
    );
  }

  /** Renders pictures of a mesh compiled earlier. Counts against the same limits as a compile. */
  async render(
    userId: string,
    modelKey: string,
    stl: ArrayBuffer,
    views: Array<ViewName>,
    imageSize: number,
  ): Promise<{ ok: true; views: Array<RenderedView> } | Refusal> {
    return this.#metered(userId, modelKey, "The render", async (container, files, job, signal) => {
      const asKernel = { user: KERNEL_USER, signal };
      await files.mkdir(job, { ...asKernel, recursive: true });
      await files.writeFile(`${job}/out.stl`, new Uint8Array(stl), asKernel);
      return {
        ok: true as const,
        views: await this.#renderViews(container, files, job, views, imageSize, signal),
      };
    });
  }

  /**
   * Runs one job in the user's container, in a folder of its own, within the limits on how many
   * run at once, how many an hour, how long each takes and what a month may cost.
   */
  async #metered<T>(
    userId: string,
    modelKey: string,
    what: string,
    work: (container: Container, files: Files, job: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T | Refusal> {
    const container = this.ctx.container;
    if (!container) return refuse("unavailable", "Server compiles are not set up here.");
    // Claimed before the first await, so two calls cannot both see a free slot.
    if (this.#runningModels.has(modelKey)) {
      return refuse("busy", "This model is already compiling. Wait for that compile to finish.");
    }
    if (this.#running >= MAX_CONCURRENT_COMPILES) {
      return refuse("busy", `At most ${MAX_CONCURRENT_COMPILES} compiles can run at once.`);
    }
    if (!this.#takeRateSlot()) {
      return refuse(
        "rate_limited",
        `The limit is ${COMPILES_PER_HOUR} compiles an hour. Try again later.`,
      );
    }
    this.#running++;
    this.#runningModels.add(modelKey);
    try {
      const month = currentMonth();
      if (!(await reserveCompute(this.env.DB, userId, month))) {
        return refuse("budget_exhausted", "This month's server compile budget is used up.");
      }
      const startedAt = Date.now();
      const wokeContainer = !container.running;
      try {
        return await this.#run(container, what, work);
      } finally {
        const cost = compileCostMicroUsd(Date.now() - startedAt, wokeContainer);
        await settleCompute(this.env.DB, userId, month, cost);
      }
    } finally {
      this.#running--;
      this.#runningModels.delete(modelKey);
    }
  }

  /** Records a compile if the user has had fewer than COMPILES_PER_HOUR in the last hour. */
  #takeRateSlot() {
    const sql = this.ctx.storage.sql;
    const hourAgo = Date.now() - 60 * 60_000;
    sql.exec("DELETE FROM compile_log WHERE at <= ?", hourAgo);
    const [row] = sql
      .exec<{ count: number }>("SELECT count(*) AS count FROM compile_log")
      .toArray();
    if ((row?.count ?? 0) >= COMPILES_PER_HOUR) return false;
    sql.exec("INSERT INTO compile_log (at) VALUES (?)", Date.now());
    return true;
  }

  async #run<T>(
    container: Container,
    what: string,
    work: (container: Container, files: Files, job: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T | Refusal> {
    const image = container.images[IMAGE];
    if (image === undefined) return refuse("unavailable", "The kernel image is not configured.");
    if (!container.running) {
      // standard-1 is 1/2 vCPU, 4 GiB memory and 8 GB disk; compute-budget.ts prices that size.
      // Network access is off: models cannot fetch anything, and include paths stay local.
      container.start({ image, instance: "standard-1", enableInternet: false });
      this.ctx.storage.kv.put(RUNNING_VERSION_KEY, KERNEL_VERSION);
    }
    await container.setInactivityTimeout(IDLE_TIMEOUT_MS);

    const deadline = AbortSignal.timeout(COMPILE_TIMEOUT_MS);
    const files = new Files(container);
    const job = `${WORK_ROOT}/${crypto.randomUUID()}`;
    try {
      return await work(container, files, job, deadline);
    } catch (error) {
      if (deadline.aborted || error instanceof Timeout) {
        return refuse("timeout", `${what} took longer than ${COMPILE_TIMEOUT_MS / 1000} seconds.`);
      }
      console.error("Kernel job failed", what, error);
      return refuse("crashed", `${what} failed unexpectedly. Try again.`);
    } finally {
      // Not tied to the deadline, so a timed-out job is still cleaned up.
      await files
        .remove(job, { recursive: true, force: true, user: KERNEL_USER })
        .catch((error: unknown) => {
          console.error("Could not clean up a kernel job", error);
        });
    }
  }

  async #compileIn(
    container: Container,
    files: Files,
    job: string,
    request: KernelRequest,
    signal: AbortSignal,
  ): Promise<KernelResult> {
    const asKernel = { user: KERNEL_USER, signal };
    await files.mkdir(job, { ...asKernel, recursive: true });
    for (const [path, source] of Object.entries(request.files)) {
      const slash = path.lastIndexOf("/");
      if (slash > 0)
        await files.mkdir(`${job}/${path.slice(0, slash)}`, { ...asKernel, recursive: true });
      await files.writeFile(`${job}/${path}`, source, asKernel);
    }

    const built =
      request.language === "build123d"
        ? await this.#buildPython(container, files, job, request, signal)
        : request.language === "jscad"
          ? await this.#buildJscad(container, files, job, request, signal)
          : await this.#buildOpenScad(container, files, job, request, signal);
    if (!built.ok) return built;
    const { stl, stats, diagnostics, echoes, compileMs, step } = built;

    const views = await this.#renderViews(
      container,
      files,
      job,
      request.views,
      request.imageSize,
      signal,
    );

    return {
      ok: true,
      stl,
      ...(step ? { step } : {}),
      stats,
      parts: [{ name: "part-1", firstTriangle: 0, triangleCount: stats.triangles, stats }],
      diagnostics: diagnostics.filter((diagnostic) => diagnostic.severity === "warning"),
      echoes,
      views,
      compileMs,
    };
  }

  /** Pictures of the job's out.stl. Much faster than evaluating the source again. */
  async #renderViews(
    container: Container,
    files: Files,
    job: string,
    wanted: Array<ViewName>,
    imageSize: number,
    signal: AbortSignal,
  ): Promise<Array<RenderedView>> {
    const asKernel = { user: KERNEL_USER, signal };
    const views: Array<RenderedView> = [];
    if (wanted.length === 0) return views;
    await files.writeFile(`${job}/view.scad`, 'import("out.stl");\n', asKernel);
    for (const view of wanted) {
      const size = `${imageSize},${imageSize}`;
      const render = await this.#exec(container, job, signal, [
        "openscad",
        "view.scad",
        "-o",
        `${view}.png`,
        "--render",
        "--autocenter",
        "--viewall",
        "--projection=o",
        `--imgsize=${size}`,
        `--camera=0,0,0,${CAMERA_ROTATION[view]},0`,
        "--colorscheme=Tomorrow",
      ]);
      const png =
        render.exitCode === 0
          ? await readOptional(files, `${job}/${view}.png`, asKernel)
          : undefined;
      if (png) views.push({ view, png });
    }
    return views;
  }

  /** OpenSCAD with the Manifold backend, the same engine as the browser build. */
  async #buildOpenScad(
    container: Container,
    files: Files,
    job: string,
    request: KernelRequest,
    signal: AbortSignal,
  ): Promise<Built> {
    const asKernel = { user: KERNEL_USER, signal };
    const startedAt = Date.now();
    const run = await this.#exec(container, job, signal, [
      "openscad",
      request.entry,
      "-o",
      "out.stl",
      "--export-format=binstl",
      "--backend=manifold",
      "--summary=geometry",
      "--summary=bounding-box",
      "--summary-file=summary.json",
    ]);
    const compileMs = Date.now() - startedAt;
    const log = run.output.slice(-MAX_LOG_LENGTH);
    const { diagnostics, echoes } = parseConsole(run.output);
    const stl = await readOptional(files, `${job}/out.stl`, asKernel);

    // OpenSCAD exits with 0 after some errors, such as a failed assert, so errors count too.
    const hasErrors = diagnostics.some((diagnostic) => diagnostic.severity === "error");
    // 128 + a signal number, such as 137 when the kernel ran out of memory and was killed.
    if (run.exitCode >= 128 && !hasErrors) {
      return refuse(
        "crashed",
        `OpenSCAD was stopped (exit code ${run.exitCode}), most likely out of memory. Try a simpler model or a lower $fn.`,
      );
    }
    if (run.exitCode !== 0 || hasErrors || !stl || stl.byteLength <= 84) {
      if (!hasErrors) {
        diagnostics.push({ severity: "error", message: "The model produced no 3D geometry." });
      }
      return { ok: false, reason: "source", diagnostics, log, compileMs };
    }

    const summary = await readOptional(files, `${job}/summary.json`, asKernel);
    const stats = summary ? readStats(new TextDecoder().decode(summary), stl) : null;
    if (!stats) {
      // Errors such as a 2D result were caught above, so the summary format must have changed.
      console.error("Unreadable OpenSCAD summary", { bytes: summary?.byteLength });
      return refuse("crashed", "The compiler returned no geometry summary.");
    }

    return { ok: true, stl, stats, diagnostics, echoes, compileMs };
  }

  /** build123d in Python: an exact B-rep solid, meshed to STL and also written as STEP. */
  async #buildPython(
    container: Container,
    files: Files,
    job: string,
    request: KernelRequest,
    signal: AbortSignal,
  ): Promise<Built> {
    const asKernel = { user: KERNEL_USER, signal };
    const startedAt = Date.now();
    const run = await this.#exec(container, job, signal, [
      "/opt/build123d/bin/python",
      "-I",
      "-X",
      "utf8",
      "/opt/formscript/run_build123d.py",
      request.entry,
    ]);
    const compileMs = Date.now() - startedAt;
    const log = run.output.slice(-MAX_LOG_LENGTH);
    if (run.exitCode >= 128) {
      return refuse(
        "crashed",
        `Python was stopped (exit code ${run.exitCode}), most likely out of memory. Try a simpler model.`,
      );
    }
    const report = await readOptional(files, `${job}/result.json`, asKernel);
    const result = report ? readPythonResult(new TextDecoder().decode(report)) : null;
    if (!result) {
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: "The build stopped without a result." }],
        log,
        compileMs,
      };
    }
    if (!result.ok) {
      return { ok: false, reason: "source", diagnostics: result.diagnostics, log, compileMs };
    }
    const stl = await readOptional(files, `${job}/out.stl`, asKernel);
    const step = await readOptional(files, `${job}/out.step`, asKernel);
    if (!stl || stl.byteLength <= 84) {
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: "The model produced no 3D geometry." }],
        log,
        compileMs,
      };
    }
    const mesh = analyzeStl(stl);
    return {
      ok: true,
      stl,
      ...(step ? { step } : {}),
      stats: {
        boundingBox: result.bbox,
        volume: Math.round(result.volume * 1000) / 1000,
        triangles: mesh.triangles,
        manifold: mesh.manifold,
      },
      diagnostics: [],
      echoes: result.echoes,
      compileMs,
    };
  }

  /**
   * JSCAD in Node. The model runs under Node's permission model: it may read the library and its
   * own job folder and write only there, with no child processes or workers. The container has
   * no network either.
   */
  async #buildJscad(
    container: Container,
    files: Files,
    job: string,
    request: KernelRequest,
    signal: AbortSignal,
  ): Promise<Built> {
    const asKernel = { user: KERNEL_USER, signal };
    const startedAt = Date.now();
    const run = await this.#exec(container, job, signal, [
      "/usr/local/bin/node",
      "--max-old-space-size=2048",
      "--permission",
      "--allow-fs-read=/opt/formscript/",
      "--allow-fs-read=/opt/jscad/",
      `--allow-fs-read=${job}/`,
      `--allow-fs-write=${job}/`,
      "/opt/formscript/run_jscad.cjs",
      request.entry,
    ]);
    const compileMs = Date.now() - startedAt;
    const log = run.output.slice(-MAX_LOG_LENGTH);
    if (run.exitCode >= 128) {
      return refuse(
        "crashed",
        `Node was stopped (exit code ${run.exitCode}), most likely out of memory. Try a simpler model.`,
      );
    }
    // run_jscad.cjs writes the same result.json as the build123d runner.
    const report = await readOptional(files, `${job}/result.json`, asKernel);
    const result = report ? readPythonResult(new TextDecoder().decode(report)) : null;
    if (!result) {
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: "The build stopped without a result." }],
        log,
        compileMs,
      };
    }
    if (!result.ok) {
      return { ok: false, reason: "source", diagnostics: result.diagnostics, log, compileMs };
    }
    const stl = await readOptional(files, `${job}/out.stl`, asKernel);
    if (!stl || stl.byteLength <= 84) {
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: "The model produced no 3D geometry." }],
        log,
        compileMs,
      };
    }
    const mesh = analyzeStl(stl);
    return {
      ok: true,
      stl,
      stats: {
        boundingBox: result.bbox,
        volume: Math.round(result.volume * 1000) / 1000,
        triangles: mesh.triangles,
        manifold: mesh.manifold,
      },
      diagnostics: [],
      echoes: result.echoes,
      compileMs,
    };
  }

  /** Runs a command as the kernel user. Its stdout and stderr come back interleaved, as printed. */
  async #exec(container: Container, cwd: string, signal: AbortSignal, argv: Array<string>) {
    if (signal.aborted) throw new Timeout();
    const process = await container.exec(argv, {
      cwd,
      user: KERNEL_USER,
      signal,
      stderr: "combined",
    });
    const { exitCode, stdout } = await process.output();
    return { exitCode, output: new TextDecoder().decode(stdout) };
  }
}

/** A file's bytes, or undefined if it does not exist. */
async function readOptional(
  files: Files,
  path: string,
  options: { user: string; signal: AbortSignal },
) {
  try {
    const response = await files.readFile(path, options);
    return await response.arrayBuffer();
  } catch (error) {
    if (SandboxFileError.is(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}
