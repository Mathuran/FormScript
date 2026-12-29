# Conventions board

A live board where everyone working on FormScript, people and coding agents, posts what the rest
of the team needs to know to stay aligned: patterns we are moving to, patterns we are retiring,
mistakes that keep coming back, and rules about to tighten.

**Read it before you start work. Update it in the same PR as the change that affects it.**

- Introduced a pattern others should copy, or retired one? Post a notice, and add or update the
  entry under "Patterns to adopt".
- Saw the same mistake twice, in review or in your own work? Add it to "Repeated mistakes".
- Finished an initiative, or a lint or compiler rule now enforces it? Delete its entry.

Only write what the code, `package.json` and the lint and compiler config do not already say.
Keep each entry to a few lines with file paths. The scheduled code quality agent
(`.claude/skills/code-quality-sweep/SKILL.md`) works through this board and prunes it.

## Notices

Newest first, as `date · PR · message`. Delete a notice after 30 days, or sooner once its content
lives in a section below.

- 2026-12-18 · PR 33 · Lint now fails on every `@ts-` suppression comment, on unhandled or misused
  promises, on `any` leaking from untyped values, and on deprecated APIs. `pnpm check:ci` runs on
  every PR into `beta`.

- 2026-12-29 · #43 · Server compiles are stored and reused. If a change under `src/server/kernel`
  changes results or the stored fields, raise `COMPILER_REVISION` in `cache.ts`. Changes to the
  Dockerfile and the runner scripts are picked up on their own.
- 2026-12-29 · #43 · Never read a model's files, change them and write them back from outside
  `ModelWorkspace`. Pass it the change (`replace`, `params`), or `baseVersion` for a whole file.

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
