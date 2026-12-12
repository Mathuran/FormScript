import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { cadModels } from "../db/schema";
import { getSession } from "./session";

/** One of the signed-in user's models, or null if it does not exist or belongs to someone else. */
export const getModel = createServerFn({ method: "GET" })
  .validator((modelId: unknown) => {
    if (typeof modelId !== "string") throw new Error("Expected a model id.");
    return modelId;
  })
  .handler(async ({ data: modelId }) => {
    const session = await getSession();
    if (!session) throw redirect({ to: "/login" });

    const [model] = await drizzle(env.DB)
      .select({ id: cadModels.id, title: cadModels.title, scadCode: cadModels.scadCode })
      .from(cadModels)
      .where(and(eq(cadModels.id, modelId), eq(cadModels.userId, session.user.id)))
      .limit(1);
    return model ?? null;
  });
