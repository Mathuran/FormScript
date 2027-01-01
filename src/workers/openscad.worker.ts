import { isRecord, isStringRecord } from "../lib/guards";

export interface CompileRequest {
  id: string;
  scadCode: string;
}

/** Sent once OpenSCAD is loaded and about to compile, so the watchdog can exclude download time. */
export interface CompileStarted {
  id: string;
  started: true;
}

export type CompileResult =
  | { id: string; ok: true; stlBuffer: ArrayBuffer; compileMs: number }
  /** `crashed` means OpenSCAD itself failed to load or aborted, so the worker should be replaced. */
  | { id: string; ok: false; stderr: string; crashed: boolean };

export type WorkerMessage = CompileStarted | CompileResult;

/** The parts used here of the Emscripten build in /public/openscad. */
interface OpenScadInstance {
  FS: {
    writeFile: (path: string, data: string) => void;
    mkdir: (path: string) => void;
    readFile: (path: string) => Uint8Array<ArrayBuffer>;
    analyzePath: (path: string) => { exists: boolean };
  };
  /** Returns the exit code, or throws if the program crashes. Modifies `args`. */
  callMain: (args: Array<string>) => number;
}

interface OpenScadModule {
  default: (options: {
    noInitialRun: boolean;
    locateFile: (file: string) => string;
    print: (line: string) => void;
    printErr: (line: string) => void;
  }) => Promise<OpenScadInstance>;
}

const isOpenScadModule = (value: unknown): value is OpenScadModule =>
  isRecord(value) && typeof value.default === "function";

// Full URLs, because Vite's dev server refuses to import root-relative paths from /public,
// even with @vite-ignore.
const assetUrl = (file: string) => new URL(`/openscad/${file}`, self.location.origin).href;
const INPUT = "/input.scad";
const OUTPUT = "/output.stl";

/**
 * Libraries a model can include, such as `include <BOSL2/std.scad>`. Each is fetched once, only
 * when a model first includes it, from a bundle built by scripts/openscad-libraries-plugin.ts.
 * The kernel container has the same copies. This build searches /libraries for includes.
 */
const LIBRARIES = ["BOSL2"] as const;
const LIBRARY_ROOT = "/libraries";
const libraryCache = new Map<string, Promise<Record<string, string>>>();

/** The libraries `scadCode` includes or uses. */
function librariesIn(scadCode: string) {
  return LIBRARIES.filter((library) =>
    new RegExp(`\\b(?:include|use)\\s*<\\s*${library}/`).test(scadCode),
  );
}

function loadLibrary(library: string) {
  let files = libraryCache.get(library);
  if (!files) {
    files = fetch(assetUrl(`libraries/${library}.json`)).then(async (response) => {
      if (!response.ok) {
        throw new Error(`the ${library} library could not be loaded (HTTP ${response.status}).`);
      }
      const bundle: unknown = await response.json();
      if (!isStringRecord(bundle)) throw new Error(`the ${library} library could not be read.`);
      return bundle;
    });
    // Forgotten on failure, so the next compile tries again.
    files.catch(() => libraryCache.delete(library));
    libraryCache.set(library, files);
  }
  return files;
}

// Printed on every run because the WASM build ships no translations.
const NOISE = "Could not initialize localization";

function post(message: WorkerMessage, transfer: Array<Transferable> = []) {
  self.postMessage(message, { transfer });
}

async function compile({ id, scadCode }: CompileRequest) {
  const stdout: Array<string> = [];
  const stderr: Array<string> = [];
  const fail = (reason: string, crashed: boolean) => {
    const log = stderr.length > 0 ? stderr : stdout;
    post({ id, ok: false, stderr: [...log, reason].join("\n").trim(), crashed });
  };

  let libraries: Array<{ name: string; files: Record<string, string> }>;
  try {
    libraries = await Promise.all(
      librariesIn(scadCode).map(async (name) => ({ name, files: await loadLibrary(name) })),
    );
  } catch (error) {
    // Not the source's fault, so it counts as a crash: the code is not sent off to be repaired.
    fail(error instanceof Error ? `Could not compile: ${error.message}` : "", true);
    return;
  }

  try {
    const loaded: unknown = await import(/* @vite-ignore */ assetUrl("openscad.js"));
    if (!isOpenScadModule(loaded)) throw new Error("its script has no default export to call.");
    const { default: OpenSCAD } = loaded;
    // A fresh instance per compile: callMain cannot safely run twice on the same one.
    const instance = await OpenSCAD({
      noInitialRun: true,
      locateFile: assetUrl,
      print: (line) => stdout.push(line),
      printErr: (line) => {
        if (!line.startsWith(NOISE)) stderr.push(line);
      },
    });

    post({ id, started: true });
    const startedAt = performance.now();
    if (libraries.length > 0) instance.FS.mkdir(LIBRARY_ROOT);
    for (const { name, files } of libraries) {
      instance.FS.mkdir(`${LIBRARY_ROOT}/${name}`);
      for (const [file, source] of Object.entries(files)) {
        instance.FS.writeFile(`${LIBRARY_ROOT}/${name}/${file}`, source);
      }
    }
    instance.FS.writeFile(INPUT, scadCode);
    // This build selects Manifold with --backend; it rejects the older --enable=manifold.
    const exitCode = instance.callMain([
      INPUT,
      "-o",
      OUTPUT,
      // Binary, like the server: exact 32-bit coordinates, and what readMesh in lib/mesh.ts reads.
      "--export-format=binstl",
      "--backend=manifold",
    ]);
    const compileMs = performance.now() - startedAt;

    const bytes =
      exitCode === 0 && instance.FS.analyzePath(OUTPUT).exists
        ? instance.FS.readFile(OUTPUT)
        : undefined;
    if (!bytes || bytes.byteLength === 0) {
      fail(stderr.length > 0 ? "" : "OpenSCAD produced no output.", false);
      return;
    }

    const stlBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    post({ id, ok: true, stlBuffer, compileMs }, [stlBuffer]);
  } catch (error) {
    // C++ exceptions, such as a failed allocation, arrive as bare pointers with no message.
    const reason = error instanceof Error ? error.message : "it may have run out of memory.";
    fail(`OpenSCAD crashed: ${reason}`, true);
  }
}

self.addEventListener("message", (event: MessageEvent<CompileRequest>) => {
  void compile(event.data);
});
