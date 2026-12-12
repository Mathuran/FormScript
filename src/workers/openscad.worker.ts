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
  | { id: string; ok: true; stlBuffer: ArrayBuffer; compileMs: number; stderr: string }
  /** `crashed` means OpenSCAD itself failed to load or aborted, so the worker should be replaced. */
  | { id: string; ok: false; stderr: string; crashed: boolean };

export type WorkerMessage = CompileStarted | CompileResult;

/** The parts used here of the Emscripten build in /public/openscad. */
interface OpenScadInstance {
  FS: {
    writeFile: (path: string, data: string) => void;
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

// Full URLs, because Vite's dev server refuses to import root-relative paths from /public,
// even with @vite-ignore.
const assetUrl = (file: string) => new URL(`/openscad/${file}`, self.location.origin).href;
const INPUT = "/input.scad";
const OUTPUT = "/output.stl";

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

  try {
    const { default: OpenSCAD } = (await import(
      /* @vite-ignore */ assetUrl("openscad.js")
    )) as OpenScadModule;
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
    instance.FS.writeFile(INPUT, scadCode);
    // This build selects Manifold with --backend; it rejects the older --enable=manifold.
    const exitCode = instance.callMain([INPUT, "-o", OUTPUT, "--backend=manifold"]);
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
    post({ id, ok: true, stlBuffer, compileMs, stderr: stderr.join("\n").trim() }, [stlBuffer]);
  } catch (error) {
    // C++ exceptions, such as a failed allocation, arrive as bare pointers with no message.
    const reason = error instanceof Error ? error.message : "it may have run out of memory.";
    fail(`OpenSCAD crashed: ${reason}`, true);
  }
}

self.addEventListener("message", (event: MessageEvent<CompileRequest>) => {
  void compile(event.data);
});
