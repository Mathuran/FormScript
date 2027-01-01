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
    // Scoped so a stray .mjs/.cjs file (outside the TanStack config's files) cannot crash the linter.
    files: ["**/*.{js,ts,tsx}"],
    rules: {
      // CLAUDE.md: zero type loopholes. The TanStack preset allows described @ts-ignore; we do not.
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": true, "ts-expect-error": true, "ts-nocheck": true, "ts-check": false },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "no-console": ["warn", { allow: ["warn", "error"] }],

      // Promises and async: every promise is awaited, returned, or voided on purpose.
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/return-await": ["error", "in-try-catch"],
      "@typescript-eslint/prefer-promise-reject-errors": "error",

      // Errors: throw Error objects. TanStack's redirect() and notFound() are the only exceptions.
      "@typescript-eslint/only-throw-error": [
        "error",
        {
          allow: [
            {
              from: "package",
              package: "@tanstack/router-core",
              name: ["Redirect", "NotFoundError"],
            },
          ],
        },
      ],
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",

      // Type safety: no `any` leaks from untyped values.
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-redundant-type-constituents": "error",
      "@typescript-eslint/no-unnecessary-type-arguments": "error",
      "@typescript-eslint/no-unnecessary-boolean-literal-compare": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/no-base-to-string": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      "@typescript-eslint/no-deprecated": "error",
      // Untrusted data is narrowed with a type guard, never asserted into shape.
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "as", objectLiteralTypeAssertions: "never" },
      ],
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "TSAsExpression > CallExpression.expression[callee.object.name='JSON'][callee.property.name='parse']",
          message: "Parse to `unknown` and narrow with a type guard instead of casting.",
        },
      ],

      // Module hygiene under verbatimModuleSyntax.
      "@typescript-eslint/consistent-type-exports": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",

      // Modern, consistent idioms. `||` on strings stays allowed: "" often means "use the fallback".
      "@typescript-eslint/prefer-nullish-coalescing": [
        "error",
        { ignorePrimitives: { string: true } },
      ],
      "@typescript-eslint/prefer-optional-chain": "error",
      "@typescript-eslint/prefer-readonly": "error",
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error",
      "object-shorthand": "error",
      "prefer-template": "error",
    },
  },
];
