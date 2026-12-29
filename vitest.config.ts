import { defineConfig } from "vitest/config";

/** Tests cover the plain TypeScript in src, so they skip the app's Vite plugins. */
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
