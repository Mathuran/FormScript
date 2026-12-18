import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { SHARE_SLUG } from "../lib/sharing";
import { getSession } from "../lib/session";
import {
  findReadable,
  forkCounts,
  forkedFrom,
  ownerName,
  searchGallery,
  thumbnailUrl,
} from "./sharing";
import { getHead } from "./workspace/versions";

function validateSlug(slug: unknown) {
  if (typeof slug !== "string" || !SHARE_SLUG.test(slug)) throw new Error("Expected a share link.");
  return slug;
}

/**
 * A model opened from its share link, for anyone, signed in or not. Null if the link is wrong or
 * the owner has made the model private again. Only the entry file's source is sent, for the
 * in-browser preview; prompts and history stay with the owner.
 */
export const getSharedModel = createServerFn({ method: "GET" })
  .validator(validateSlug)
  .handler(async ({ data: slug }) => {
    const session = await getSession();
    const userId = session?.user.id ?? null;
    const found = await findReadable(slug, userId);
    if (!found) return null;
    const { model, isOwner } = found;
    const head = await getHead(env.DB, model.id);
    const files = head?.files ?? { [model.entryFile]: model.scadCode };
    const forks = await forkCounts([model.id]);
    return {
      slug,
      id: isOwner ? model.id : null,
      title: model.title,
      language: model.language,
      description: model.description,
      author: await ownerName(model.userId),
      visibility: model.visibility,
      license: model.license,
      version: head?.summary.number ?? model.headVersion,
      updatedAt: model.updatedAt.getTime(),
      entryFile: model.entryFile,
      entrySource: files[model.entryFile] ?? "",
      fileNames: Object.keys(files).sort(),
      forks: forks.get(model.id) ?? 0,
      forkedFrom: await forkedFrom(model, userId),
      thumbnail: thumbnailUrl(model),
      signedIn: userId !== null,
    };
  });

function validateGalleryQuery(input: unknown) {
  if (typeof input !== "object" || input === null) return { q: "", page: 0 };
  const { q, page } = input as Record<string, unknown>;
  return {
    q: typeof q === "string" ? q.slice(0, 200) : "",
    page: typeof page === "number" && Number.isInteger(page) && page >= 0 && page < 1000 ? page : 0,
  };
}

/** Public models for the gallery. Anyone may browse it. */
export const getGallery = createServerFn({ method: "GET" })
  .validator(validateGalleryQuery)
  .handler(async ({ data: { q, page } }) => {
    const session = await getSession();
    return { ...(await searchGallery(q, page)), signedIn: session !== null };
  });
