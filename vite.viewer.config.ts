import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Builds the MCP App viewer (src/mcp-app) into one self-contained HTML file, which the MCP
 * server serves as ui://formscript/viewer.html. Run `pnpm build:viewer` after changing it.
 */
export default defineConfig({
  root: "src/mcp-app",
  plugins: [tailwindcss(), viteReact(), viteSingleFile()],
  build: { outDir: "../../.viewer-build", emptyOutDir: true },
});
