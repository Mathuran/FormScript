/**
 * Where compiled models are kept in R2, so that looking at, measuring and exporting a version
 * compiles it once. Keys are `compiled/<user>/<model>/<hash>.*`. Results are never shared between
 * users, and the folders let a deleted model or account take its geometry with it.
 *
 * Kept apart from cache.ts because src/lib/auth.ts needs it, and pages import that file too.
 */
export const compiledFolder = (userId: string, modelId?: string) =>
  `compiled/${userId}/${modelId === undefined ? "" : `${modelId}/`}`;

/** Deletes everything compiled for a user, or for one model of theirs. */
export async function deleteCompiled(bucket: R2Bucket, userId: string, modelId?: string) {
  const prefix = compiledFolder(userId, modelId);
  for (;;) {
    const { objects } = await bucket.list({ prefix });
    if (objects.length === 0) return;
    await bucket.delete(objects.map((object) => object.key));
  }
}
