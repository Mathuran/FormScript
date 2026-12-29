/**
 * The embedded Studio: the real Studio inside a chat app's MCP App view. Claude serves a
 * connector's views from a sandbox host derived from its MCP server URL, and only that host and
 * claude.ai may frame the Studio.
 */

/** How long a one-time embed sign-in token lasts. */
export const EMBED_TOKEN_TTL_MS = 60_000;
/** Embedded sessions are shorter than ordinary ones: they live in a third-party frame. */
export const EMBED_SESSION_TTL_S = 12 * 60 * 60;
export const EMBED_TOKEN_PREFIX = "embed-sign-in:";

/** Messages between the view and the embed page. */
export const EMBED_READY = "formscript-embed-ready";
export const EMBED_SIGN_IN = "formscript-embed-sign-in";

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The verification identifier for a token. Only its hash is stored. */
export async function embedTokenIdentifier(token: string) {
  return EMBED_TOKEN_PREFIX + (await sha256Hex(token));
}

/**
 * Claude's sandbox host for a connector: the first 32 hex characters of the SHA-256 of the MCP
 * server URL, under claudemcpcontent.com. Also the value of `_meta.ui.domain` for Claude.
 */
export async function claudeSandboxHost(mcpUrl: string) {
  return `${(await sha256Hex(mcpUrl)).slice(0, 32)}.claudemcpcontent.com`;
}

/** True for a local development origin, which may frame the Studio while testing. */
export function isLocalOrigin(origin: string) {
  try {
    const { hostname, protocol } = new URL(origin);
    return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/** Origins that may frame the Studio and hand it a sign-in token. */
export async function embedParentOrigins(siteUrl: string) {
  const mcpUrl = new URL("/mcp", siteUrl).href;
  return ["https://claude.ai", `https://${await claudeSandboxHost(mcpUrl)}`];
}
