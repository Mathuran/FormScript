import { and, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { computeUsage } from "../../db/schema";
import { COMPILE_TIMEOUT_MS } from "../../lib/kernel";

/** The most one user's server compiles may cost in a calendar month (UTC). */
export const COMPUTE_LIMIT_USD = 1;

/**
 * What one second of a `standard-1` container costs while awake: 4 GiB of memory at
 * $0.0000025 per GiB-second plus 1/2 vCPU at $0.00002 per vCPU-second. Disk is too small to count.
 * https://developers.cloudflare.com/containers/platform/pricing/
 */
export const MICRO_USD_PER_AWAKE_SECOND = 20;

/**
 * A container sleeps after this long without a compile. A compile that has to wake it is charged
 * for this idle tail too, since it keeps the container awake that long.
 */
export const IDLE_TIMEOUT_MS = 2 * 60_000;

const LIMIT = COMPUTE_LIMIT_USD * 1_000_000;
/** Covers the longest possible compile plus the idle tail it can cause. */
const RESERVATION = Math.ceil(
  ((COMPILE_TIMEOUT_MS + IDLE_TIMEOUT_MS) / 1000) * MICRO_USD_PER_AWAKE_SECOND,
);

/** The current billing month, such as 2026-12. */
export const currentMonth = (now = new Date()) => now.toISOString().slice(0, 7);

/** What a compile cost, from how long it ran and whether it woke the container. */
export function compileCostMicroUsd(elapsedMs: number, wokeContainer: boolean) {
  const awakeMs = elapsedMs + (wokeContainer ? IDLE_TIMEOUT_MS : 0);
  return Math.ceil((awakeMs / 1000) * MICRO_USD_PER_AWAKE_SECOND);
}

/**
 * Sets aside the cost of the longest possible compile. Returns false if that could take the user
 * over this month's limit. One statement checks and adds, so simultaneous compiles cannot overshoot.
 */
export async function reserveCompute(db: D1Database, userId: string, month: string) {
  const reserved = sql`${computeUsage.spentMicroUsd} + ${RESERVATION}`;
  const rows = await drizzle(db)
    .insert(computeUsage)
    .values({ userId, month, spentMicroUsd: RESERVATION })
    .onConflictDoUpdate({
      target: [computeUsage.userId, computeUsage.month],
      set: { spentMicroUsd: reserved },
      setWhere: lte(reserved, LIMIT),
    })
    .returning({ userId: computeUsage.userId });
  return rows.length > 0;
}

/** Replaces a reservation with what the compile really cost. */
export async function settleCompute(
  db: D1Database,
  userId: string,
  month: string,
  costMicroUsd: number,
) {
  try {
    const difference = costMicroUsd - RESERVATION;
    await drizzle(db)
      .update(computeUsage)
      .set({ spentMicroUsd: sql`${computeUsage.spentMicroUsd} + ${difference}` })
      .where(and(eq(computeUsage.userId, userId), eq(computeUsage.month, month)));
  } catch (error) {
    // The reservation stays, which overcounts. That is the safe direction.
    console.error("Could not record compute spend", { userId, month, costMicroUsd, error });
  }
}
