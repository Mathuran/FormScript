import { DurableObject } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels, modelFiles, modelVersions } from "../../db/schema";
import { checkModelFiles, designWarnings } from "../../lib/design";
import { MAX_IMAGE_SIZE } from "../../lib/kernel";
import { parseParameters, updateParameter } from "../../lib/parameters";
import { compileOnServer } from "../kernel";
import { getHead, toCheck, toSummary } from "./versions";
import type { BatchItem } from "drizzle-orm/batch";
import type { KernelResult, ViewName } from "../../lib/kernel";
import type { Author, LiveMessage, ModelCheck, VersionSummary } from "../../lib/workspace";
import type { VersionRow } from "./versions";

export interface Actor extends Author {
  /** The account the change is made for. The caller has checked that it owns the model. */
  userId: string;
}

/**
 * New source for a file, null to delete it, or a replacement of text that occurs in it exactly
 * once. A replacement is worked out on the newest source, so it keeps edits made meanwhile.
 */
export type FileChange = string | null | { replace: string; with: string };

export interface WriteRequest {
  /** By path. Files not named stay as they are. */
  changes: Record<string, FileChange>;
  /** Customizer values to set in the entry file, on its newest source. */
  params?: Record<string, number>;
  /**
   * The version the caller's changes were made to. The write is refused if a newer one exists.
   * Required to replace or delete a whole file, which would otherwise drop edits made meanwhile.
   */
  baseVersion?: number;
  /** A new entry file. Defaults to the current one. */
  entry?: string;
  message: string;
}

export interface CompileOptions {
  views: Array<ViewName>;
  imageSize: number;
  /** Wait for the server compile and return it. Otherwise it runs after the write returns. */
  wait: boolean;
}

export type WriteResult =
  | {
      ok: true;
      version: VersionSummary;
      /** False when the request changed nothing, so no version was made. */
      changed: boolean;
      /** Present when `wait` was set and a compile ran. */
      compile?: KernelResult;
    }
  | {
      ok: false;
      error: string;
      /** Set when the model has changed since `baseVersion`: its newest version. */
      conflict?: VersionSummary;
    };

/** Gallery thumbnails are square PNGs of the iso view. */
const THUMBNAIL_SIZE = 512;

const NO_COMPILE: CompileOptions = { views: [], imageSize: 512, wait: false };

/** What a compile needs to know about the version it is for. */
interface Snapshot {
  number: number;
  entry: string;
  files: Record<string, string>;
}

/** Applies a write to `files` in place. Returns why it cannot be done, or null. */
function applyChanges(
  files: Record<string, string>,
  { changes, baseVersion }: WriteRequest,
): string | null {
  for (const [path, change] of Object.entries(changes)) {
    const current = files[path];
    if (current === undefined) {
      if (typeof change !== "string") return `No file "${path}".`;
      files[path] = change;
      continue;
    }
    if (change === null || typeof change === "string") {
      if (change === current) continue;
      if (baseVersion === undefined) {
        return `Replacing or deleting "${path}" needs the base version: the one you last read it at. Read the file again and pass its version.`;
      }
      if (change === null) delete files[path];
      else files[path] = change;
      continue;
    }
    const count = current.split(change.replace).length - 1;
    if (count === 0) {
      return `That text was not found in "${path}". Read the file again and copy the text exactly.`;
    }
    if (count > 1) {
      return `That text occurs ${count} times in "${path}". Include more surrounding text so it is unique.`;
    }
    files[path] = current.replace(change.replace, () => change.with);
  }
  return null;
}

/**
 * One per model, named by model id: the only writer of that model's files and versions. Writes
 * and compiles run one at a time, in order, and every change is sent to the Studio tabs that have
 * the model open.
 */
export class ModelWorkspace extends DurableObject<Env> {
  #queue: Promise<unknown> = Promise.resolve();

  /** Runs tasks one after another, so a write never sees another half done. */
  #serially<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Applies a change as a new version, then compiles it on the owner's kernel. */
  async write(
    modelId: string,
    actor: Actor,
    request: WriteRequest,
    options: CompileOptions = NO_COMPILE,
  ): Promise<WriteResult> {
    const committed = await this.#serially(() => this.#commit(modelId, actor, request));
    if (!committed.ok || !committed.changed) return committed;
    const compiled = this.#serially(() =>
      this.#compile(
        modelId,
        actor.userId,
        {
          number: committed.version.number,
          entry: committed.version.entryFile,
          files: committed.files,
        },
        options,
      ),
    );
    if (options.wait) return { ...committed, compile: await compiled };
    this.ctx.waitUntil(compiled);
    return committed;
  }

  /** Compiles the newest version again, for example to get pictures without changing anything. */
  async compileHead(modelId: string, userId: string, options: CompileOptions) {
    return this.#serially(async () => {
      const head = await getHead(this.env.DB, modelId);
      if (!head) return null;
      const { number, entryFile: entry } = head.summary;
      const snapshot = { number, entry, files: head.files };
      const result = await this.#compile(modelId, userId, snapshot, options);
      return { version: head.summary.number, result };
    });
  }

  /** Compiles a version that was written without this object, such as a new model's first. */
  async compileVersion(modelId: string, userId: string, number: number) {
    await this.#serially(async () => {
      const head = await getHead(this.env.DB, modelId);
      if (head?.summary.number !== number) return;
      const snapshot = { number, entry: head.summary.entryFile, files: head.files };
      await this.#compile(modelId, userId, snapshot, NO_COMPILE);
    });
  }

  async #commit(modelId: string, actor: Actor, request: WriteRequest) {
    const db = drizzle(this.env.DB);
    const [model] = await db
      .select({
        entryFile: cadModels.entryFile,
        headVersion: cadModels.headVersion,
        language: cadModels.language,
      })
      .from(cadModels)
      .where(and(eq(cadModels.id, modelId), eq(cadModels.userId, actor.userId)))
      .limit(1);
    if (!model) return { ok: false as const, error: "That model no longer exists." };

    if (request.baseVersion !== undefined && request.baseVersion !== model.headVersion) {
      const newest = (await getHead(this.env.DB, modelId))?.summary;
      const by = newest ? ` by ${newest.author.label}` : "";
      return {
        ok: false as const,
        error: `Not saved: the model has changed since version ${request.baseVersion}. Version ${model.headVersion}${by} is the newest. Read it, then make your change again.`,
        ...(newest ? { conflict: newest } : {}),
      };
    }

    const current = await db
      .select({ path: modelFiles.path, content: modelFiles.content })
      .from(modelFiles)
      .where(eq(modelFiles.modelId, modelId));
    const files: Record<string, string> = Object.fromEntries(
      current.map(({ path, content }) => [path, content]),
    );
    const before = new Map(Object.entries(files));
    const entry = request.entry ?? model.entryFile;
    let problem = applyChanges(files, request);
    if (problem) return { ok: false as const, error: problem };
    if (request.params) {
      let source = files[entry] ?? "";
      const known = parseParameters(source, model.language).map((parameter) => parameter.name);
      const unknown = Object.keys(request.params).filter((name) => !known.includes(name));
      if (unknown.length > 0) {
        return {
          ok: false as const,
          error: `Unknown parameters: ${unknown.join(", ")}. Known: ${known.join(", ") || "none"}.`,
        };
      }
      for (const [name, value] of Object.entries(request.params)) {
        source = updateParameter(source, model.language, name, value);
      }
      files[entry] = source;
    }
    problem = checkModelFiles(files, entry, model.language);
    if (problem) return { ok: false as const, error: problem };

    const removed = [...before.keys()].filter((path) => !(path in files));
    const written = Object.entries(files).filter(([path, source]) => before.get(path) !== source);
    if (removed.length === 0 && written.length === 0 && entry === model.entryFile) {
      const head = await getHead(this.env.DB, modelId);
      if (head) return { ok: true as const, changed: false, version: head.summary, files };
    }

    const number = model.headVersion + 1;
    const entrySource = files[entry] ?? "";
    const version = {
      modelId,
      number,
      filesJson: JSON.stringify(files),
      entryFile: entry,
      message: request.message.trim().slice(0, 500),
      authorKind: actor.kind,
      authorLabel: actor.label,
      checkStatus: null,
      checkJson: null,
      createdAt: new Date(),
    } satisfies VersionRow;

    // One batch is one transaction: the files, the version and the model's head move together.
    const statements: [BatchItem<"sqlite">, ...Array<BatchItem<"sqlite">>] = [
      db.insert(modelVersions).values(version),
      db
        .update(cadModels)
        .set({ headVersion: number, entryFile: entry, scadCode: entrySource })
        .where(eq(cadModels.id, modelId)),
    ];
    if (removed.length > 0) {
      statements.push(
        db
          .delete(modelFiles)
          .where(and(eq(modelFiles.modelId, modelId), inArray(modelFiles.path, removed))),
      );
    }
    for (const [path, content] of written) {
      statements.push(
        db
          .insert(modelFiles)
          .values({ modelId, path, content })
          .onConflictDoUpdate({
            target: [modelFiles.modelId, modelFiles.path],
            set: { content, updatedAt: new Date() },
          }),
      );
    }
    await db.batch(statements);
    const summary = toSummary(version);
    this.#broadcast({ type: "version", version: summary, entrySource });
    return { ok: true as const, changed: true, version: summary, files };
  }

  async #compile(
    modelId: string,
    userId: string,
    { number, entry, files }: Snapshot,
    options: CompileOptions,
  ): Promise<KernelResult> {
    const [model] = await drizzle(this.env.DB)
      .select({
        ownerId: cadModels.userId,
        language: cadModels.language,
        visibility: cadModels.visibility,
        headVersion: cadModels.headVersion,
        thumbnailVersion: cadModels.thumbnailVersion,
      })
      .from(cadModels)
      .where(eq(cadModels.id, modelId))
      .limit(1);
    if (!model) {
      return { ok: false, reason: "unavailable", message: "That model no longer exists." };
    }
    // Someone else looking at a shared model leaves the owner's records as they are.
    const isOwner = model.ownerId === userId;
    // A public model's gallery thumbnail follows its newest version, from the same compile.
    const needsThumbnail =
      isOwner &&
      model.visibility === "public" &&
      number === model.headVersion &&
      number !== model.thumbnailVersion;
    const thumbnail = needsThumbnail && !options.views.includes("iso");
    const compiled = await compileOnServer(userId, modelId, {
      language: model.language,
      files,
      entry,
      views: thumbnail ? [...options.views, "iso"] : options.views,
      imageSize: Math.min(
        thumbnail ? Math.max(options.imageSize, THUMBNAIL_SIZE) : options.imageSize,
        MAX_IMAGE_SIZE,
      ),
    });
    const result = compiled.ok
      ? {
          ...compiled,
          diagnostics: [...compiled.diagnostics, ...designWarnings(files, compiled.parts)],
        }
      : compiled;
    if (isOwner) {
      const check = toCheck(result);
      if (check.status !== "skipped") await this.#recordCheck(modelId, number, check);
      this.#broadcast({ type: "check", number, check });
    }
    if (!result.ok) return result;
    if (needsThumbnail) {
      const iso = result.views.find((view) => view.view === "iso");
      if (iso) await this.#storeThumbnail(modelId, number, iso.png);
    }
    return thumbnail
      ? { ...result, views: result.views.filter((view) => view.view !== "iso") }
      : result;
  }

  async #storeThumbnail(modelId: string, number: number, png: ArrayBuffer) {
    await this.env.EXPORTS.put(`thumbnails/${modelId}.png`, png, {
      httpMetadata: { contentType: "image/png" },
    });
    await drizzle(this.env.DB)
      .update(cadModels)
      .set({ thumbnailVersion: number })
      .where(eq(cadModels.id, modelId));
  }

  /** Renders the gallery thumbnail of a public model's newest version. */
  async refreshThumbnail(modelId: string, userId: string) {
    await this.compileHead(modelId, userId, { views: [], imageSize: THUMBNAIL_SIZE, wait: true });
  }

  async #recordCheck(
    modelId: string,
    number: number,
    check: Exclude<ModelCheck, { status: "skipped" }>,
  ) {
    const { status, ...details } = check;
    await drizzle(this.env.DB)
      .update(modelVersions)
      .set({ checkStatus: status, checkJson: JSON.stringify(details) })
      .where(and(eq(modelVersions.modelId, modelId), eq(modelVersions.number, number)));
  }

  /** Opens a live channel. The Worker has already checked that the caller may read the model. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade.", { status: 426 });
    }
    const modelId = new URL(request.url).searchParams.get("model") ?? "";
    const { 0: client, 1: server } = new WebSocketPair();
    // Hibernatable: an idle Studio tab does not keep this object awake.
    this.ctx.acceptWebSocket(server);
    const head = await getHead(this.env.DB, modelId);
    const hello: LiveMessage = {
      type: "hello",
      head: head?.summary ?? null,
      entrySource: head ? (head.files[head.summary.entryFile] ?? null) : null,
    };
    server.send(JSON.stringify(hello));
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    // The channel only sends. Answer pings so clients can tell it is alive.
    if (message === "ping") socket.send("pong");
  }

  override webSocketClose(socket: WebSocket, code: number) {
    socket.close(code === 1005 ? 1000 : code, "Closing");
  }

  #broadcast(message: LiveMessage) {
    const text = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(text);
      } catch {
        // A socket that has just closed. It is dropped on its own.
      }
    }
  }
}
