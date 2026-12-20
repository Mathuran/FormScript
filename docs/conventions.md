# Code quality initiatives

What the codebase should move towards, and the mistakes that keep coming back. Anything the code
already does consistently, or a lint or compiler rule already enforces, does not belong here.
Remove an entry once it is done or a rule enforces it.

The scheduled code quality agent (`.claude/skills/code-quality-sweep/SKILL.md`) works from this
file and updates it in the same PR as its fixes. People edit it too.

## Patterns to adopt

Each is half-adopted today. New code should use the target pattern, and the agent migrates the
rest one area per PR.

1. **One `Result` type for expected failures.** Four separate unions do the same job:
   `ModelResult<T>` (`src/server/models.ts`), `GenerateScadResult` (`src/server/ai-cad.ts`),
   `PreviewResult` (`src/server/preview.ts`) and `KernelResult` (`src/lib/kernel.ts`).
   Consolidate on one generic in `src/lib/` where the shapes agree.
2. **One `isRecord` guard.** `src/server/ai-cad.ts` has a private `isRecord`, and at least six
   validators repeat `typeof input !== "object" || input === null`. Export one from `src/lib/`.
3. **A `requireUserId()` helper.** `getSession()` then `?.user.id ?? null` then either a redirect
   (reads) or a `SIGNED_OUT` result (mutations) is repeated across `src/server/*.ts`. A helper
   should make the choice between the two explicit at each call site.
4. **zod for server function validators.** `zod` is already a dependency for the MCP tools, but
   every `createServerFn().validator()` is hand-written. TanStack Start accepts Standard Schema
   validators, so shared zod schemas can replace most of them. One server file per PR.

## Repeated mistakes

- **Casting parsed JSON.** `JSON.parse(...) as X` and `{ ... } as X` hide bad data from the type
  checker. Narrow with a type guard instead. Known case: `readCheck` in
  `src/server/workspace/versions.ts`.

## Rules not on yet

Violation counts as of 2026-12-18. Turn a rule on in the PR that fixes its last violation.

- `@typescript-eslint/consistent-type-assertions` with `objectLiteralTypeAssertions: "never"`: 1.
- TS `erasableSyntaxOnly`: 2 (parameter properties in `src/server/api/v1.ts`).
- TS `noPropertyAccessFromIndexSignature`: 92.
- `curly`: 383. A style call for the owner; do not enable without their say-so.
