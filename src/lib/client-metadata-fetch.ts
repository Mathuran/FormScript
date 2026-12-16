/**
 * Fetches an MCP client's Client ID Metadata Document, or a resource it names such as its
 * `jwks_uri`, for @better-auth/cimd.
 *
 * The plugin asks for a transport that resolves the host once, refuses special-use addresses
 * and pins the connection. A Worker cannot control DNS or pin addresses, but its outbound fetches
 * leave from Cloudflare's network and cannot reach private or loopback networks. This adds what a
 * Worker can do: HTTPS only, no IP literals or local names, no redirects, and a time limit.
 */
const TIMEOUT_MS = 5_000;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

function refuse(reason: string): never {
  throw new TypeError(`Refused to fetch client metadata: ${reason}`);
}

function checkUrl(input: RequestInfo | URL) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "https:") refuse("only https URLs are allowed");
  if (url.username || url.password) refuse("URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase();
  // IPv4 literals, IPv6 literals in brackets, and names that only mean something locally.
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) refuse("IP addresses are not allowed");
  if (host === "localhost" || !host.includes(".")) refuse("local host names are not allowed");
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix)))
    refuse("local host names are not allowed");
  return url;
}

export async function fetchClientMetadata(input: RequestInfo | URL, init?: RequestInit) {
  const url = checkUrl(input);
  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status >= 300 && response.status < 400) refuse("redirects are not followed");
  return response;
}
