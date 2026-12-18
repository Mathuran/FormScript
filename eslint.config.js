import { tanstackConfig } from "@tanstack/eslint-config";
import pluginRouter from "@tanstack/eslint-plugin-router";

export default [
  {
    ignores: [
      ".output/**",
      "dist/**",
      "public/openscad/**",
      "eslint.config.js",
      "prettier.config.js",
      ".wrangler/**",
      "src/routeTree.gen.ts",
      "worker-configuration.d.ts",
      "src/server/mcp/viewer.gen.ts",
      ".viewer-build/**",
      "cli/dist/**",
      // Plain Node, run inside the kernel container and outside the TypeScript project, like
      // run_build123d.py beside it.
      "containers/**",
    ],
  },
  ...tanstackConfig,
  ...pluginRouter.configs["flat/recommended"],
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
];
