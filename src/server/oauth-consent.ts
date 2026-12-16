import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { createAuth } from "../lib/auth";

export interface ConsentClient {
  name: string;
  uri: string | null;
  icon: string | null;
}

function validateClientId(input: unknown) {
  if (typeof input !== "string" || input.length === 0 || input.length > 2_000) {
    throw new Error("Expected a client id.");
  }
  return input;
}

/** The public details of the app asking for access, or null if there is no such app. */
export const getConsentClient = createServerFn({ method: "GET" })
  .validator(validateClientId)
  .handler(async ({ data: clientId }): Promise<ConsentClient | null> => {
    try {
      const client = await createAuth(env).api.getOAuthClientPublic({
        query: { client_id: clientId },
        headers: getRequestHeaders(),
      });
      const text = (value: unknown) =>
        typeof value === "string" && value.trim() ? value.trim() : null;
      return {
        name: text(client.client_name) ?? "An unnamed app",
        uri: text(client.client_uri),
        icon: text(client.logo_uri),
      };
    } catch {
      return null;
    }
  });
