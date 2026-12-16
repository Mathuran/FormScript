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
import { parseConsole, readStats } from "./openscad-output";
import type { KernelRequest, KernelResult, RenderedView, ViewName } from "../../lib/kernel";

/** The image name in wrangler.jsonc's `containers[].images`. */
const IMAGE = "kernel";
/** Compiles run as this user, created in containers/openscad/Dockerfile. Never as root. */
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

const refuse = (
  reason: Exclude<KernelResult, { ok: true } | { reason: "source" }>["reason"],
  message: string,
) => ({ ok: false, reason, message }) satisfies KernelResult;

class Timeout extends Error {}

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
      // Each object instance must set this itself; a running container does not keep it.
      if (ctx.container?.running) await ctx.container.setInactivityTimeout(IDLE_TIMEOUT_MS);
    });
  }

  /**
   * Compiles one model, rendering the requested views. `modelKey` identifies the model so that
   * only one compile of it runs at a time. Never throws for expected failures.
   */
  async compile(userId: string, modelKey: string, request: KernelRequest): Promise<KernelResult> {
    const container = this.ctx.container;
    if (!container) return refuse("unavailable", "Server compiles are not set up here.");
    const filesProblem = checkFiles(request.files, request.entry);
    if (filesProblem)
      return {
        ok: false,
        reason: "source",
        diagnostics: [{ severity: "error", message: filesProblem }],
        log: "",
        compileMs: 0,
      };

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
        return await this.#run(container, request);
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

  async #run(container: Container, request: KernelRequest): Promise<KernelResult> {
    const image = container.images[IMAGE];
    if (image === undefined) return refuse("unavailable", "The kernel image is not configured.");
    if (!container.running) {
      // standard-1 is 1/2 vCPU, 4 GiB memory and 8 GB disk; compute-budget.ts prices that size.
      // Network access is off: models cannot fetch anything, and include paths stay local.
      container.start({ image, instance: "standard-1", enableInternet: false });
    }
    await container.setInactivityTimeout(IDLE_TIMEOUT_MS);

    const deadline = AbortSignal.timeout(COMPILE_TIMEOUT_MS);
    const files = new Files(container);
    const job = `${WORK_ROOT}/${crypto.randomUUID()}`;
    try {
      return await this.#compileIn(container, files, job, request, deadline);
    } catch (error) {
      if (deadline.aborted || error instanceof Timeout) {
        return refuse(
          "timeout",
          `The compile took longer than ${COMPILE_TIMEOUT_MS / 1000} seconds.`,
        );
      }
      console.error("Kernel compile failed", error);
      return refuse("crashed", "The compiler failed unexpectedly. Try again.");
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

    const views: Array<RenderedView> = [];
    if (request.views.length > 0) {
      // Rendering the finished mesh is much faster than evaluating the source again.
      await files.writeFile(`${job}/view.scad`, 'import("out.stl");\n', asKernel);
      for (const view of request.views) {
        const size = `${request.imageSize},${request.imageSize}`;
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
    }

    return {
      ok: true,
      stl,
      stats,
      diagnostics: diagnostics.filter((diagnostic) => diagnostic.severity === "warning"),
      echoes,
      views,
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
