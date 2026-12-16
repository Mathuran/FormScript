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
    /** The modeling language of every file in the model. */
    language: text("language", { enum: ["openscad"] })
      .notNull()
      .default("openscad"),
    /** The file that compiles to the model. Its source is mirrored in `scadCode`. */
    entryFile: text("entryFile").notNull().default("main.scad"),
    /** The newest version's number, 0 before the first. */
    headVersion: integer("headVersion").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("cad_models_userId_idx").on(table.userId)],
);

const modelId = () =>
  text("modelId")
    .notNull()
    .references(() => cadModels.id, { onDelete: "cascade" });

/** The current source of each file in a model. Written only by the model's ModelWorkspace. */
export const modelFiles = sqliteTable(
  "model_files",
  {
    modelId: modelId(),
    /** Relative, such as `main.scad` or `lib/gears.scad`. */
    path: text("path").notNull(),
    content: text("content").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.modelId, table.path] })],
);

/** One row per change to a model's files, with every file as it stood after the change. */
export const modelVersions = sqliteTable(
  "model_versions",
  {
    modelId: modelId(),
    /** 1, 2, 3... within the model. */
    number: integer("number").notNull(),
    /** A JSON object of path to source: the whole model at this version. */
    filesJson: text("filesJson").notNull(),
    entryFile: text("entryFile").notNull(),
    message: text("message").notNull().default(""),
    /** Who made the change: the owner in the Studio, or an agent acting for them. */
    authorKind: text("authorKind", { enum: ["person", "agent"] }).notNull(),
    /** Such as "Studio", "Claude via MCP" or "CLI key: laptop". */
    authorLabel: text("authorLabel").notNull(),
    /** The server compile of this version: "passed" or "failed". Null until it has run. */
    checkStatus: text("checkStatus", { enum: ["passed", "failed"] }),
    /** Stats or diagnostics from that compile, as JSON. */
    checkJson: text("checkJson"),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.modelId, table.number] })],
);
