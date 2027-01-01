#!/usr/bin/env node
/**
 * formscript: work on FormScript models as local files. Pull a model into a folder, edit it with
 * any editor or coding agent, and push it back; every push is a new version that compiles on
 * the server and reports errors with file and line.
 */
import { createHash } from "node:crypto";
import { existsSync, watch } from "node:fs";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

const LINK_FILE = ".formscript.json";
const POLL_MS = 5_000;
const PUSH_DEBOUNCE_MS = 400;

const out = (line = "") => process.stdout.write(`${line}\n`);
const err = (line: string) => process.stderr.write(`${line}\n`);

class CliError extends Error {}

// ---------------------------------------------------------------------------------------------
// Configuration

/** True for any non-null object, so its properties can be read as `unknown`. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isString = (value: unknown): value is string => typeof value === "string";

const isNumber = (value: unknown): value is number => typeof value === "number";

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every(isString);

const isArrayOf = <T>(value: unknown, isItem: (item: unknown) => item is T): value is Array<T> =>
  Array.isArray(value) && value.every((item: unknown) => isItem(item));

interface Config {
  url: string;
  key: string;
}

const configPath = () =>
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "formscript", "config.json");

async function readConfig(): Promise<Partial<Config>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(configPath(), "utf8"));
    if (!isRecord(parsed)) return {};
    const { url, key } = parsed;
    return {
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof key === "string" ? { key } : {}),
    };
  } catch {
    return {};
  }
}

async function loadConfig(): Promise<Config> {
  const saved = await readConfig();
  const key = process.env.FORMSCRIPT_API_KEY ?? saved.key;
  const url = process.env.FORMSCRIPT_URL ?? saved.url;
  if (!key || !url) {
    throw new CliError("Not logged in. Run `formscript login --url <your FormScript address>`.");
  }
  return { url: url.replace(/\/+$/, ""), key };
}

// ---------------------------------------------------------------------------------------------
// HTTP API

// Each answer is checked for the fields the CLI reads and no more, so a newer server can add to it.

interface Diagnostic {
  severity: string;
  message: string;
  file?: string;
  line?: number;
}

interface Compile {
  ok: boolean;
  reason?: string;
  message?: string;
  errors?: Array<Diagnostic>;
  warnings?: Array<Diagnostic>;
  echo?: Array<string>;
  log?: string;
  compileMs?: number;
  stats?: {
    boundingBox: { size: { x: number; y: number; z: number } };
    volume: number;
    triangles: number;
    manifold: boolean;
  };
  views?: Array<{ view: string; png: string }>;
}

interface RemoteModel {
  id: string;
  title: string;
  readOnly: boolean;
  version: number;
  entryFile: string;
  files: Record<string, string>;
}

interface Account {
  name: string;
  email: string;
  key: string;
}

interface ListedModel {
  id: string;
  title: string;
  language: string;
  version: number;
  visibility: string;
}

/** A version the server saved or read, and how it compiled. */
interface CompiledVersion {
  version: number;
  compile: Compile | null;
}

const isDiagnostic = (value: unknown): value is Diagnostic =>
  isRecord(value) &&
  isString(value.severity) &&
  isString(value.message) &&
  (value.file === undefined || isString(value.file)) &&
  (value.line === undefined || isNumber(value.line));

function isStats(value: unknown): value is NonNullable<Compile["stats"]> {
  if (!isRecord(value) || !isRecord(value.boundingBox)) return false;
  const { size } = value.boundingBox;
  return (
    isRecord(size) &&
    isNumber(size.x) &&
    isNumber(size.y) &&
    isNumber(size.z) &&
    isNumber(value.volume) &&
    isNumber(value.triangles) &&
    typeof value.manifold === "boolean"
  );
}

const isView = (value: unknown): value is { view: string; png: string } =>
  isRecord(value) && isString(value.view) && isString(value.png);

const isCompile = (value: unknown): value is Compile =>
  isRecord(value) &&
  typeof value.ok === "boolean" &&
  (value.reason === undefined || isString(value.reason)) &&
  (value.message === undefined || isString(value.message)) &&
  (value.errors === undefined || isArrayOf(value.errors, isDiagnostic)) &&
  (value.warnings === undefined || isArrayOf(value.warnings, isDiagnostic)) &&
  (value.echo === undefined || isArrayOf(value.echo, isString)) &&
  (value.log === undefined || isString(value.log)) &&
  (value.compileMs === undefined || isNumber(value.compileMs)) &&
  (value.stats === undefined || isStats(value.stats)) &&
  (value.views === undefined || isArrayOf(value.views, isView));

const isCompiledVersion = (value: unknown): value is CompiledVersion =>
  isRecord(value) &&
  isNumber(value.version) &&
  (value.compile === null || isCompile(value.compile));

const hasId = (value: unknown): value is { id: string } => isRecord(value) && isString(value.id);

const isCreated = (value: unknown): value is CompiledVersion & { id: string } =>
  hasId(value) && isCompiledVersion(value);

const isAccount = (value: unknown): value is Account =>
  isRecord(value) && isString(value.name) && isString(value.email) && isString(value.key);

const isListedModel = (value: unknown): value is ListedModel =>
  isRecord(value) &&
  isString(value.id) &&
  isString(value.title) &&
  isString(value.language) &&
  isNumber(value.version) &&
  isString(value.visibility);

const isModelList = (value: unknown): value is { models: Array<ListedModel> } =>
  isRecord(value) && isArrayOf(value.models, isListedModel);

const isRemoteModel = (value: unknown): value is RemoteModel =>
  isRecord(value) &&
  isString(value.id) &&
  isString(value.title) &&
  typeof value.readOnly === "boolean" &&
  isNumber(value.version) &&
  isString(value.entryFile) &&
  isStringRecord(value.files);

class ApiError extends CliError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Calls the API. Throws the server's own message when it refuses. */
async function send(config: Config, method: string, path: string, body?: unknown) {
  let response: Response;
  try {
    response = await fetch(`${config.url}/api/v1/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${config.key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new CliError(`Could not reach ${config.url}.`);
  }
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      isRecord(data) && isString(data.error)
        ? data.error
        : `The server answered ${response.status}.`,
    );
  }
  return response;
}

/** Calls the API and checks the JSON it answers with. */
async function api<T>(
  config: Config,
  isAnswer: (value: unknown) => value is T,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await send(config, method, path, body);
  const answer: unknown = await response.json().catch(() => null);
  if (!isAnswer(answer)) {
    throw new CliError(
      `${config.url} sent an answer this CLI does not understand. Check the address, or update the CLI.`,
    );
  }
  return answer;
}

// ---------------------------------------------------------------------------------------------
// The link between a folder and a model

interface Link {
  modelId: string;
  title: string;
  version: number;
  entryFile: string;
  readOnly: boolean;
  /** SHA-256 of each file as last pulled or pushed, to tell local edits from remote ones. */
  hashes: Record<string, string>;
}

const hash = (source: string) => createHash("sha256").update(source).digest("hex");

function isLink(value: unknown): value is Link {
  if (!isRecord(value)) return false;
  const { modelId, title, version, entryFile, readOnly, hashes } = value;
  return (
    typeof modelId === "string" &&
    typeof title === "string" &&
    typeof version === "number" &&
    typeof entryFile === "string" &&
    typeof readOnly === "boolean" &&
    isStringRecord(hashes)
  );
}

async function readLink(dir: string): Promise<Link> {
  let link: unknown;
  try {
    link = JSON.parse(await readFile(join(dir, LINK_FILE), "utf8"));
  } catch {
    link = null;
  }
  if (!isLink(link)) {
    throw new CliError(`${dir} is not linked to a model. Run \`formscript pull <model>\` first.`);
  }
  return link;
}

const writeLink = (dir: string, link: Link) =>
  writeFile(join(dir, LINK_FILE), `${JSON.stringify(link, null, 2)}\n`);

/** Source files: OpenSCAD, Python (build123d) and JavaScript (JSCAD). */
const SOURCE_FILE = /\.(scad|py|js)$/;
/** Part colours, joints and other facts about a design, at the top of any model's folder. */
const DESIGN_FILE = "formscript.json";

/**
 * Every source file under the folder, by path with forward slashes. A linked folder passes its
 * model's entry file, so only files in that model's language count.
 */
async function readLocal(dir: string, entryFile?: string): Promise<Record<string, string>> {
  const extension = entryFile === undefined ? undefined : extname(entryFile);
  const files: Record<string, string> = {};
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const path = relative(dir, full).split(sep).join("/");
    if (path !== DESIGN_FILE) {
      if (!SOURCE_FILE.test(entry.name)) continue;
      if (extension !== undefined && extname(entry.name) !== extension) continue;
    }
    if (
      path
        .split("/")
        .some((part) => part.startsWith(".") || ["node_modules", "__pycache__"].includes(part))
    )
      continue;
    files[path] = await readFile(full, "utf8");
  }
  return files;
}

/** Local changes since the last sync: new or edited files, and null for deleted ones. */
function localChanges(link: Link, local: Record<string, string>) {
  const changes: Record<string, string | null> = {};
  for (const [path, source] of Object.entries(local)) {
    if (link.hashes[path] !== hash(source)) changes[path] = source;
  }
  for (const path of Object.keys(link.hashes)) if (!(path in local)) changes[path] = null;
  return changes;
}

async function writeFiles(dir: string, files: Record<string, string>, previous: Array<string>) {
  for (const path of previous) {
    if (!(path in files)) await rm(join(dir, path), { force: true });
  }
  for (const [path, source] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, source);
  }
}

const hashesOf = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([path, source]) => [path, hash(source)]));

// ---------------------------------------------------------------------------------------------
// Output

function printCompile(compile: Compile | null | undefined) {
  if (!compile) return;
  if (compile.ok && compile.stats) {
    const { x, y, z } = compile.stats.boundingBox.size;
    const round = (value: number) => Math.round(value * 100) / 100;
    out(
      `Compiles: ${round(x)} × ${round(y)} × ${round(z)} mm, ${round(compile.stats.volume / 1000)} cm³, ` +
        `${compile.stats.triangles} triangles${compile.stats.manifold ? "" : ", not watertight"} ` +
        `(${compile.compileMs ?? "?"} ms)`,
    );
    for (const warning of compile.warnings ?? [])
      out(`  ${location(warning)}warning: ${warning.message}`);
    for (const line of compile.echo ?? []) out(`  echo: ${line}`);
    return;
  }
  if (compile.reason === "source") {
    out("Does not compile:");
    for (const error of compile.errors ?? [])
      out(`  ${location(error)}${error.severity}: ${error.message}`);
    if ((compile.errors ?? []).length === 0 && compile.log) out(compile.log);
    return;
  }
  out(`Not compiled: ${compile.message ?? compile.reason ?? "unknown reason"}`);
}

const location = (diagnostic: Diagnostic) =>
  diagnostic.file ? `${diagnostic.file}${diagnostic.line ? `:${diagnostic.line}` : ""}: ` : "";

const slugify = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "model";

// ---------------------------------------------------------------------------------------------
// Commands

async function login(values: { key?: string | undefined; url?: string | undefined }) {
  const saved = await readConfig();
  const address = values.url ?? process.env.FORMSCRIPT_URL ?? saved.url;
  if (!address)
    throw new CliError(
      "Pass the address of your FormScript, such as --url https://formscript.example.com",
    );
  const url = address.replace(/\/+$/, "");
  let key = values.key;
  if (!key) {
    out(`Make a key at ${url}/settings, then paste it here.`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    key = (await prompt.question("API key: ")).trim();
    prompt.close();
  }
  const me = await api({ url, key }, isAccount, "GET", "me");
  await mkdir(dirname(configPath()), { recursive: true });
  await writeFile(configPath(), `${JSON.stringify({ url, key }, null, 2)}\n`, { mode: 0o600 });
  await chmod(configPath(), 0o600);
  out(`Logged in to ${url} as ${me.name} (${me.email}) with ${me.key}.`);
}

async function list() {
  const config = await loadConfig();
  const { models } = await api(config, isModelList, "GET", "models");
  if (models.length === 0) out("No models yet. Create one with `formscript create`.");
  for (const model of models) {
    const kernel = ["build123d", "jscad"].includes(model.language) ? model.language : "openscad";
    out(
      `${model.id}  v${model.version}  ${model.visibility.padEnd(8)}  ${kernel.padEnd(9)}  ${model.title}`,
    );
  }
}

async function pull(ref: string | undefined, dirArg: string | undefined, force: boolean) {
  const config = await loadConfig();
  let dir = dirArg ? resolve(dirArg) : null;
  let link: Link | null = null;
  if (!ref) {
    dir ??= process.cwd();
    link = await readLink(dir);
    ref = link.modelId;
  }
  const model = await api(config, isRemoteModel, "GET", `models/${encodeURIComponent(ref)}`);
  dir ??= resolve(slugify(model.title));
  if (!link && existsSync(join(dir, LINK_FILE))) link = await readLink(dir);
  if (link && link.modelId !== model.id) {
    throw new CliError(`${dir} is linked to another model (${link.title}).`);
  }
  if (link && !force) {
    const changes = Object.keys(localChanges(link, await readLocal(dir, link.entryFile)));
    if (changes.length > 0) {
      throw new CliError(
        `Local changes in ${changes.join(", ")} would be overwritten. Push them, or pull with --force.`,
      );
    }
  }
  await mkdir(dir, { recursive: true });
  await writeFiles(dir, model.files, link ? Object.keys(link.hashes) : []);
  await writeLink(dir, {
    modelId: model.id,
    title: model.title,
    version: model.version,
    entryFile: model.entryFile,
    readOnly: model.readOnly,
    hashes: hashesOf(model.files),
  });
  out(`Pulled ${model.title} v${model.version} into ${relative(process.cwd(), dir) || "."}`);
  if (model.readOnly) out("This model is someone else's. Run `formscript fork` to edit a copy.");
}

async function push(dirArg: string | undefined, message: string | undefined) {
  const config = await loadConfig();
  const dir = resolve(dirArg ?? ".");
  const link = await readLink(dir);
  if (link.readOnly)
    throw new CliError("This model is read-only. Run `formscript fork` to copy it.");
  const local = await readLocal(dir, link.entryFile);
  const changes = localChanges(link, local);
  if (Object.keys(changes).length === 0) {
    out(`Nothing to push; ${link.title} is at v${link.version}.`);
    return;
  }
  try {
    const result = await api(config, isCompiledVersion, "PUT", `models/${link.modelId}/files`, {
      changes,
      baseVersion: link.version,
      ...(message ? { message } : {}),
    });
    await writeLink(dir, { ...link, version: result.version, hashes: hashesOf(local) });
    out(`Pushed ${Object.keys(changes).join(", ")} as v${result.version}.`);
    printCompile(result.compile);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      throw new CliError(
        `${error.message} Run \`formscript pull --force\` after saving your edits elsewhere.`,
      );
    }
    throw error;
  }
}

/** A model reference: an argument, or the model the current folder is linked to. */
async function target(ref: string | undefined) {
  if (ref && !existsSync(join(resolve(ref), LINK_FILE))) return ref;
  return (await readLink(resolve(ref ?? "."))).modelId;
}

async function render(
  ref: string | undefined,
  values: { views?: string | undefined; size?: string | undefined; out?: string | undefined },
) {
  const config = await loadConfig();
  const id = await target(ref);
  const views = (values.views ?? "iso").split(",").map((view) => view.trim());
  const size = values.size ? Number(values.size) : 768;
  const result = await api(
    config,
    isCompiledVersion,
    "POST",
    `models/${encodeURIComponent(id)}/render`,
    { views, size },
  );
  printCompile(result.compile);
  const outDir = resolve(values.out ?? ".");
  await mkdir(outDir, { recursive: true });
  for (const view of result.compile?.views ?? []) {
    const file = join(outDir, `render-v${result.version}-${view.view}.png`);
    await writeFile(file, Buffer.from(view.png, "base64"));
    out(`Wrote ${relative(process.cwd(), file)}`);
  }
}

async function exportFile(
  ref: string | undefined,
  output: string | undefined,
  step: boolean,
  threeMf: boolean,
) {
  const config = await loadConfig();
  const id = await target(ref);
  // What was asked for, or what the output file's name says.
  const format =
    step || /\.(step|stp)$/i.test(output ?? "")
      ? "step"
      : threeMf || /\.3mf$/i.test(output ?? "")
        ? "3mf"
        : "stl";
  const response = await send(config, "GET", `models/${encodeURIComponent(id)}/${format}`);
  const bytes = await response.arrayBuffer();
  const file = resolve(output ?? `model.${format}`);
  await writeFile(file, Buffer.from(bytes));
  out(`Wrote ${relative(process.cwd(), file)} (${Math.round(bytes.byteLength / 1024)} KB)`);
}

async function create(
  title: string | undefined,
  dirArg: string | undefined,
  entry: string | undefined,
) {
  if (!title) throw new CliError('Give the model a title: formscript create "Bracket" [folder]');
  const config = await loadConfig();
  const dir = resolve(dirArg ?? ".");
  if (existsSync(join(dir, LINK_FILE))) throw new CliError(`${dir} is already linked to a model.`);
  const files = await readLocal(dir);
  const paths = Object.keys(files);
  if (!paths.some((path) => path !== DESIGN_FILE))
    throw new CliError(`No .scad, .py or .js files in ${dir}.`);
  // Anything with .scad files is OpenSCAD; otherwise Python files make a build123d model and
  // JavaScript files a JSCAD model.
  const language = paths.some((path) => path.endsWith(".scad"))
    ? "openscad"
    : paths.some((path) => path.endsWith(".py"))
      ? "build123d"
      : "jscad";
  const extension = { openscad: ".scad", build123d: ".py", jscad: ".js" }[language];
  const defaultEntry = `main${extension}`;
  const sources = paths.filter((path) => path.endsWith(extension));
  const entryFile = entry ?? (defaultEntry in files ? defaultEntry : (sources[0] ?? defaultEntry));
  const result = await api(config, isCreated, "POST", "models", {
    title,
    language,
    // Only the model's own language: a stray script beside .scad files is not part of it.
    files: Object.fromEntries(
      [...sources, ...(DESIGN_FILE in files ? [DESIGN_FILE] : [])].map((path) => [
        path,
        files[path],
      ]),
    ),
    entry: entryFile,
  });
  await writeLink(dir, {
    modelId: result.id,
    title,
    version: result.version,
    entryFile,
    readOnly: false,
    hashes: hashesOf(files),
  });
  out(`Created ${title} (${result.id}) from ${Object.keys(files).length} files.`);
  out(`Open it at ${config.url}/studio/${result.id}`);
  printCompile(result.compile);
}

async function fork(ref: string | undefined, dirArg: string | undefined) {
  const config = await loadConfig();
  const id = await target(ref);
  const created = await api(config, hasId, "POST", `models/${encodeURIComponent(id)}/fork`);
  out(`Forked into ${created.id}.`);
  await pull(created.id, dirArg, false);
}

/**
 * Keeps a folder and its model in step: local saves are pushed, and versions made elsewhere,
 * such as by an agent in the Studio, are pulled when there are no local edits.
 */
async function watchFolder(dirArg: string | undefined, message: string | undefined) {
  const config = await loadConfig();
  const dir = resolve(dirArg ?? ".");
  let link = await readLink(dir);
  out(`Watching ${relative(process.cwd(), dir) || "."} for ${link.title}. Ctrl+C to stop.`);
  let busy = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  const serially = (task: () => Promise<void>) => {
    busy = busy.then(task).catch((error: unknown) => {
      err(error instanceof Error ? error.message : String(error));
    });
    return busy;
  };

  const pushNow = () =>
    serially(async () => {
      if (link.readOnly) return;
      const local = await readLocal(dir, link.entryFile);
      if (Object.keys(localChanges(link, local)).length === 0) return;
      await push(dir, message);
      link = await readLink(dir);
    });

  watch(dir, { recursive: true }, (_event, file) => {
    if (!file || !(SOURCE_FILE.test(String(file)) || String(file) === DESIGN_FILE)) return;
    clearTimeout(timer);
    timer = setTimeout(() => void pushNow(), PUSH_DEBOUNCE_MS);
  });

  const poll = () =>
    serially(async () => {
      const remote = await api(config, isRemoteModel, "GET", `models/${link.modelId}`);
      if (remote.version <= link.version) return;
      const changes = localChanges(link, await readLocal(dir, link.entryFile));
      if (Object.keys(changes).length > 0) {
        err(
          `v${remote.version} was saved elsewhere, but you have local edits. Push or pull --force.`,
        );
        return;
      }
      await writeFiles(dir, remote.files, Object.keys(link.hashes));
      link = {
        ...link,
        version: remote.version,
        entryFile: remote.entryFile,
        hashes: hashesOf(remote.files),
      };
      await writeLink(dir, link);
      out(`Pulled v${remote.version} saved elsewhere.`);
    });
  setInterval(() => void poll(), POLL_MS);
  await poll();
  await new Promise<never>(() => undefined);
}

const HELP = `formscript: edit FormScript models as local files

Usage:
  formscript login --url https://… [--key fs_…]   Save an API key from account settings
  formscript models                                List your models
  formscript pull <model|share link> [folder]       Download a model into a folder
  formscript pull [--force]                        Update the linked folder
  formscript push [-m message] [folder]            Upload local edits as a new version
  formscript watch [folder]                        Push on save, pull versions made elsewhere
  formscript render [model|folder] [--views iso,front,top,right] [--size 768] [--out dir]
  formscript export [model|folder] [-o model.stl] [--3mf | --step]   Download STL, 3MF, or STEP for build123d
  formscript create <title> [folder] [--entry main.scad]   Make a model from local .scad, .py or .js files
  formscript fork <model|share link> [folder]      Copy a model into your account and pull it

Environment: FORMSCRIPT_API_KEY and FORMSCRIPT_URL override the saved login.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: "string" },
      url: { type: "string" },
      message: { type: "string", short: "m" },
      force: { type: "boolean", short: "f" },
      views: { type: "string" },
      size: { type: "string" },
      out: { type: "string", short: "o" },
      entry: { type: "string" },
      step: { type: "boolean" },
      "3mf": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, first, second] = positionals;
  if (values.help || !command) {
    out(HELP);
    return;
  }
  switch (command) {
    case "login":
      return login(values);
    case "models":
    case "list":
      return list();
    case "pull":
      return pull(first, second, values.force ?? false);
    case "push":
      return push(first, values.message);
    case "watch":
      return watchFolder(first, values.message);
    case "render":
      return render(first, values);
    case "export":
      return exportFile(first, values.out, values.step ?? false, values["3mf"] ?? false);
    case "create":
      return create(first, second, values.entry);
    case "fork":
      return fork(first, second);
    default:
      throw new CliError(`Unknown command "${command}". Run formscript --help.`);
  }
}

main().catch((error: unknown) => {
  err(error instanceof CliError ? error.message : String(error));
  process.exitCode = 1;
});
