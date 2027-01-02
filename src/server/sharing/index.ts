import { env, waitUntil } from "cloudflare:workers";
import { and, count, desc, eq, inArray, isNull, like, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels, user } from "../../db/schema";
import { SHARE_SLUG } from "../../lib/sharing";
import { createModel, workspace } from "../workspace";
import { readFiles } from "../workspace/versions";
import type { Result } from "../../lib/result";
import type { License, Visibility } from "../../lib/sharing";
import type { Actor } from "../workspace";

export type ModelRow = typeof cadModels.$inferSelect;

const SLUG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Ten random letters and digits: about 60 bits, too many to guess. */
function newShareSlug() {
  let slug = "";
  while (slug.length < 10) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      // 248 is the largest multiple of 62 below 256, so every character is equally likely.
      if (byte < 248 && slug.length < 10) slug += SLUG_ALPHABET[byte % 62];
    }
  }
  return slug;
}

export const thumbnailKey = (modelId: string) => `thumbnails/${modelId}.png`;

export const shareUrl = (slug: string) => new URL(`/m/${slug}`, env.BETTER_AUTH_URL).href;

/** A thumbnail URL that changes with the version it shows, so browsers can cache it. */
export const thumbnailUrl = (model: Pick<ModelRow, "shareSlug" | "thumbnailVersion">) =>
  model.shareSlug && model.thumbnailVersion !== null
    ? `/api/thumbnails/${model.shareSlug}?v=${model.thumbnailVersion}`
    : null;

/**
 * A model that `userId` may read: their own, or anyone's that is unlisted or public. `ref` is a
 * model id, a share slug, or a share link. Null for a model that does not exist or is private to
 * someone else, so callers cannot tell the two apart.
 */
export async function findReadable(
  ref: string,
  userId: string | null,
): Promise<{ model: ModelRow; isOwner: boolean } | null> {
  const key = ref
    .trim()
    .replace(/^.*\/m\//, "")
    .replace(/[?#].*$/, "");
  const db = drizzle(env.DB);
  let match;
  if (UUID.test(key)) match = eq(cadModels.id, key);
  else if (SHARE_SLUG.test(key)) match = eq(cadModels.shareSlug, key);
  else return null;
  const [model] = await db.select().from(cadModels).where(match).limit(1);
  if (!model) return null;
  const isOwner = userId !== null && model.userId === userId;
  if (!isOwner && model.visibility === "private") return null;
  return { model, isOwner };
}

/**
 * Sets who can see one of the user's models. The first share makes its link; making it public
 * renders a gallery thumbnail on the owner's kernel after the response.
 */
export async function setVisibility(
  modelId: string,
  userId: string,
  visibility: Visibility,
): Promise<Result<{ visibility: Visibility; shareUrl: string | null }>> {
  const db = drizzle(env.DB);
  const owned = and(eq(cadModels.id, modelId), eq(cadModels.userId, userId));
  const [model] = await db.select().from(cadModels).where(owned).limit(1);
  if (!model) return { ok: false, error: "That model no longer exists." };

  let slug = model.shareSlug;
  if (visibility !== "private" && slug === null) {
    // A clash is vanishingly unlikely, but the unique index would reject it, so try again.
    for (let attempt = 0; attempt < 3 && slug === null; attempt++) {
      const candidate = newShareSlug();
      const rows = await db
        .update(cadModels)
        .set({ shareSlug: candidate })
        .where(and(owned, isNull(cadModels.shareSlug)))
        .returning({ shareSlug: cadModels.shareSlug })
        .catch(() => []);
      slug = rows[0]?.shareSlug ?? null;
      if (slug === null) {
        // Another request may have shared it meanwhile.
        const [current] = await db
          .select({ shareSlug: cadModels.shareSlug })
          .from(cadModels)
          .where(owned)
          .limit(1);
        slug = current?.shareSlug ?? null;
      }
    }
    if (slug === null) return { ok: false, error: "Could not make a share link. Try again." };
  }
  await db.update(cadModels).set({ visibility }).where(owned);
  if (visibility === "public" && model.thumbnailVersion !== model.headVersion) {
    waitUntil(workspace(modelId).refreshThumbnail(modelId, userId));
  }
  return {
    ok: true,
    visibility,
    shareUrl: slug && visibility !== "private" ? shareUrl(slug) : null,
  };
}

/** Sets the license on one of the user's models. */
export async function setLicense(
  modelId: string,
  userId: string,
  license: License,
): Promise<Result<{ license: License }>> {
  const rows = await drizzle(env.DB)
    .update(cadModels)
    .set({ license })
    .where(and(eq(cadModels.id, modelId), eq(cadModels.userId, userId)))
    .returning({ license: cadModels.license });
  const row = rows[0];
  return row
    ? { ok: true, license: row.license }
    : { ok: false, error: "That model no longer exists." };
}

/** How many models were forked from each of these. */
export async function forkCounts(modelIds: Array<string>) {
  const counts = new Map<string, number>();
  if (modelIds.length === 0) return counts;
  const rows = await drizzle(env.DB)
    .select({ id: cadModels.forkedFromId, forks: count() })
    .from(cadModels)
    .where(inArray(cadModels.forkedFromId, modelIds))
    .groupBy(cadModels.forkedFromId);
  for (const row of rows) if (row.id !== null) counts.set(row.id, row.forks);
  return counts;
}

/** The model a fork came from, if the reader may still see it. */
export async function forkedFrom(model: ModelRow, userId: string | null) {
  if (model.forkedFromId === null) return null;
  const original = await findReadable(model.forkedFromId, userId);
  if (!original) return null;
  const { title, shareSlug, id } = original.model;
  return { title, shareSlug: original.model.visibility === "private" ? null : shareSlug, id };
}

export const GALLERY_PAGE_SIZE = 24;

/** Public models, newest first, optionally matching words in the title or description. */
export async function searchGallery(query: string, page = 0) {
  const db = drizzle(env.DB);
  const words = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    // LIKE treats % and _ as wildcards; drop them rather than escape them.
    .map((word) => `%${word.replace(/[%_\\]/g, "")}%`)
    .filter((pattern) => pattern !== "%%");
  const conditions = [
    eq(cadModels.visibility, "public"),
    ...words.map((pattern) =>
      or(like(cadModels.title, pattern), like(cadModels.description, pattern)),
    ),
  ];
  const rows = await db
    .select({
      id: cadModels.id,
      title: cadModels.title,
      description: cadModels.description,
      shareSlug: cadModels.shareSlug,
      thumbnailVersion: cadModels.thumbnailVersion,
      headVersion: cadModels.headVersion,
      updatedAt: cadModels.updatedAt,
      author: user.name,
    })
    .from(cadModels)
    .innerJoin(user, eq(user.id, cadModels.userId))
    .where(and(...conditions))
    .orderBy(desc(cadModels.updatedAt))
    .limit(GALLERY_PAGE_SIZE + 1)
    .offset(page * GALLERY_PAGE_SIZE);
  const forks = await forkCounts(rows.map((row) => row.id));
  return {
    models: rows.slice(0, GALLERY_PAGE_SIZE).map((row) => ({
      slug: row.shareSlug ?? "",
      title: row.title,
      description: row.description,
      author: row.author,
      version: row.headVersion,
      updatedAt: row.updatedAt.getTime(),
      forks: forks.get(row.id) ?? 0,
      thumbnail: thumbnailUrl(row),
    })),
    hasMore: rows.length > GALLERY_PAGE_SIZE,
  };
}

/** The display name of a model's owner. */
export async function ownerName(userId: string) {
  const [row] = await drizzle(env.DB)
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.name ?? "Someone";
}

export function copyTitle(title: string, maxLength: number) {
  const suffix = " (copy)";
  return title.slice(0, maxLength - suffix.length) + suffix;
}

/**
 * Copies a model the actor can read into the actor's account, with all its files, linked back to
 * the original. The copy starts private.
 */
export async function forkReadable(
  actor: Actor,
  ref: string,
  maxTitleLength: number,
): Promise<Result<{ id: string }>> {
  const found = await findReadable(ref, actor.userId);
  if (!found) return { ok: false, error: "That model does not exist, or it is private." };
  const { model } = found;
  const by = found.isOwner ? "" : ` by ${await ownerName(model.userId)}`;
  return createModel(actor, {
    title: found.isOwner ? copyTitle(model.title, maxTitleLength) : model.title,
    description: model.description,
    files: await readFiles(env.DB, model.id),
    entry: model.entryFile,
    language: model.language,
    // Prompts are the owner's own words; a stranger's fork does not get them.
    ...(found.isOwner ? { promptHistoryJson: model.promptHistoryJson } : {}),
    forkedFromId: model.id,
    license: model.license,
    message: `Forked from "${model.title}"${by} at version ${model.headVersion}`,
  });
}
