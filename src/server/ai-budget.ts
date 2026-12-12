import { env } from "cloudflare:workers";
import { eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { aiUsage } from "../db/schema";

/** The most one user's AI requests may cost in total. It does not reset. */
export const AI_LIMIT_USD = 20;

/**
 * Held for each request while it runs. Must cover the most expensive one possible: about 86,000
 * tokens of text and 29,000 of pictures in, and 16,000 out, at the model's $2 and $10 per million.
 * Raise it for a pricier model.
 */
const RESERVATION_USD = 0.4;

// Whole millionths of a dollar, so repeated additions stay exact.
const toMicroUsd = (usd: number) => Math.ceil(usd * 1_000_000);
const LIMIT = toMicroUsd(AI_LIMIT_USD);
const RESERVATION = toMicroUsd(RESERVATION_USD);

/**
 * Sets aside the cost of one request. Returns false if that could take the user over the limit.
 * Checking and adding is a single statement, so simultaneous requests cannot slip past together.
 */
export async function reserveSpend(userId: string): Promise<boolean> {
  const reserved = sql`${aiUsage.spentMicroUsd} + ${RESERVATION}`;
  const rows = await drizzle(env.DB)
    .insert(aiUsage)
    .values({ userId, spentMicroUsd: RESERVATION })
    .onConflictDoUpdate({
      target: aiUsage.userId,
      set: { spentMicroUsd: reserved },
      setWhere: lte(reserved, LIMIT),
    })
    .returning({ userId: aiUsage.userId });
  return rows.length > 0;
}

/** Replaces a reservation with what the request really cost. */
export async function settleSpend(userId: string, costUsd: number): Promise<void> {
  try {
    const difference = toMicroUsd(costUsd) - RESERVATION;
    await drizzle(env.DB)
      .update(aiUsage)
      .set({ spentMicroUsd: sql`${aiUsage.spentMicroUsd} + ${difference}` })
      .where(eq(aiUsage.userId, userId));
  } catch (error) {
    // The reservation stays, which overcounts. That beats losing a model already paid for.
    console.error("Could not record AI spend", { userId, costUsd, error });
  }
}
