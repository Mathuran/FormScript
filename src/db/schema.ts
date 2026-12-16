import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

const now = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

const createdAt = () => integer("createdAt", { mode: "timestamp_ms" }).notNull().default(now);

const updatedAt = () =>
  integer("updatedAt", { mode: "timestamp_ms" })
    .notNull()
    .default(now)
    .$onUpdate(() => new Date());

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userId = () =>
  text("userId")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    token: text("token").notNull().unique(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: integer("accessTokenExpiresAt", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refreshTokenExpiresAt", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

// Better Auth's counters, shared by every Worker instance. It reads and writes these itself.
export const rateLimit = sqliteTable(
  "rateLimit",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull().unique(),
    count: integer("count").notNull(),
    lastRequest: integer("lastRequest").notNull(),
  },
  // Expired rows are pruned by age.
  (table) => [index("rateLimit_lastRequest_idx").on(table.lastRequest)],
);

/** What each user's AI requests have cost so far, counted against the limit in ai-budget.ts. */
export const aiUsage = sqliteTable("ai_usage", {
  userId: userId().primaryKey(),
  /** Millionths of a US dollar. Includes amounts reserved for requests still running. */
  spentMicroUsd: integer("spentMicroUsd").notNull(),
  updatedAt: updatedAt(),
});

/** Each user's server compile spending per calendar month (UTC), counted in compute-budget.ts. */
export const computeUsage = sqliteTable(
  "compute_usage",
  {
    userId: userId(),
    /** YYYY-MM, so the budget starts over each month without a reset job. */
    month: text("month").notNull(),
    /** Millionths of a US dollar. Includes amounts reserved for compiles still running. */
    spentMicroUsd: integer("spentMicroUsd").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.month] })],
);

export const cadModels = sqliteTable(
  "cad_models",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    scadCode: text("scadCode").notNull(),
    promptHistoryJson: text("promptHistoryJson").notNull().default("[]"),
    /** The last server compile of the saved code: "passed" or "failed". Null until checked. */
    checkStatus: text("checkStatus", { enum: ["passed", "failed"] }),
    /** Stats or diagnostics from that compile, as JSON. */
    checkJson: text("checkJson"),
    checkedAt: integer("checkedAt", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("cad_models_userId_idx").on(table.userId)],
);
