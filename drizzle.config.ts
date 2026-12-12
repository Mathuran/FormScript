import { defineConfig } from "drizzle-kit";

// Generation only. Wrangler applies the SQL in ./drizzle to D1.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  // YYYYMMDDHHmmss_name.sql (UTC). Always pass a short name: pnpm db:generate --name add_thing
  migrations: { prefix: "timestamp" },
});
