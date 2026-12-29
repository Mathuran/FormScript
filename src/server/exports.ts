import { env } from "cloudflare:workers";

/** How long an export link works. */
export const EXPORT_LINK_TTL_MS = 60 * 60_000;
/** Exports are deleted by the bucket's lifecycle rule after a day; links expire long before. */
const KEY_PREFIX = "exports/";

const encoder = new TextEncoder();

async function sign(message: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.BETTER_AUTH_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`export:${message}`));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A file name safe in a Content-Disposition header. */
const safeName = (title: string) =>
  title
    .replace(/[^A-Za-z0-9 _.-]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80) || "model";

/** `stress` is for the viewer only: one float32 per triangle, from a stress test. */
export type ExportFormat = "stl" | "3mf" | "step" | "stress";

const CONTENT_TYPES: Record<ExportFormat, string> = {
  stl: "model/stl",
  "3mf": "model/3mf",
  step: "model/step",
  stress: "application/octet-stream",
};

/** Stores an export and returns a link to it that works for EXPORT_LINK_TTL_MS. */
export async function storeExport(
  bytes: ArrayBuffer,
  title: string,
  version: number,
  format: ExportFormat = "stl",
) {
  const key = `${KEY_PREFIX}${crypto.randomUUID()}`;
  const fileName = `${safeName(title)}-v${version}.${format}`;
  await env.EXPORTS.put(key, bytes, {
    httpMetadata: {
      contentType: CONTENT_TYPES[format],
      contentDisposition: `attachment; filename="${fileName}"`,
    },
  });
  const expires = Date.now() + EXPORT_LINK_TTL_MS;
  const id = key.slice(KEY_PREFIX.length);
  const url = new URL(`/api/exports/${id}`, env.BETTER_AUTH_URL);
  url.searchParams.set("expires", String(expires));
  url.searchParams.set("sig", await sign(`${id}:${expires}`));
  return { url: url.href, fileName, expiresAt: new Date(expires).toISOString() };
}

/** The stored export a signed link points to, or a reason it cannot be served. */
export async function openExport(id: string, expires: string | null, sig: string | null) {
  if (!/^[0-9a-f-]{36}$/.test(id) || expires === null || sig === null) return "invalid" as const;
  if (Number(expires) < Date.now()) return "expired" as const;
  const expected = await sign(`${id}:${expires}`);
  // Both are hex of the same length, so comparing every character takes the same time.
  let difference = expected.length ^ sig.length;
  for (let i = 0; i < expected.length; i++)
    difference |= expected.charCodeAt(i) ^ (sig.charCodeAt(i) || 0);
  if (difference !== 0) return "invalid" as const;
  return (await env.EXPORTS.get(`${KEY_PREFIX}${id}`)) ?? ("expired" as const);
}
