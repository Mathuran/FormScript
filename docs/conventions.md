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

- 2026-12-29 · #46 · Draw models with `createPartsLayer` (`src/lib/viewport-parts.ts`), not a `Mesh`
  of your own: it handles hidden, moved and cut parts. Pass `Viewport3D` the `parts` that came with
  the mesh (`shape.parts` in `src/mcp-app`), and put a tool's panel in `.viewport-panels`.
- 2026-12-29 · #43 · Server compiles are stored and reused. If a change under `src/server/kernel`
  changes results or the stored fields, raise `COMPILER_REVISION` in `cache.ts`. Changes to the
  Dockerfile and the runner scripts are picked up on their own.
- 2026-12-29 · #43 · Never read a model's files, change them and write them back from outside
  `ModelWorkspace`. Pass it the change (`replace`, `params`), or `baseVersion` for a whole file.
- 2026-12-29 · Print checks · Tests run with Vitest: put `*.test.ts` beside the code in `src/` and run
  `pnpm test`. CI runs them on every PR into `main`. Read compiled geometry with `readMesh`
  (`src/lib/mesh.ts`), whose triangle `i` is always STL facet `i`.
- 2026-12-21 · quality PR · `isRecord` now lives in `src/lib/guards.ts` (runs anywhere); import it
  from there. `src/lib/workspace.ts` exports `isModelCheck` and `isLiveMessage` for workspace JSON.
  Lint now fails on `JSON.parse(...) as X` and on `{ ... } as X`: parse to `unknown` and narrow.
- 2026-12-18 · PR 33 · Lint now fails on every `@ts-` suppression comment, on unhandled or misused
  promises, on `any` leaking from untyped values, and on deprecated APIs. `pnpm check:ci` runs on
  every PR into `main`.

## Patterns to adopt

Each is half-adopted today. New code should use the target pattern, and the agent migrates the
rest one area per PR.

1. **One `Result` type for expected failures.** Four separate unions do the same job:
   `ModelResult<T>` (`src/server/models.ts`), `GenerateScadResult` (`src/server/ai-cad.ts`),
   `PreviewResult` (`src/server/preview.ts`) and `KernelResult` (`src/lib/kernel.ts`).
   Consolidate on one generic in `src/lib/` where the shapes agree.
2. **One `isRecord` guard.** It lives in `src/lib/guards.ts`. Never write
   `value as Record<string, unknown>` after an inline `typeof` check. Still to migrate: the private
   copy in `src/lib/jscad.ts`, and 19 inline checks in `src/server/` (`preview.ts`, `api/v1.ts`,
   `kernel/python-output.ts`), `src/lib/` (`viewer.ts`, `jscad.ts`, `physics/jolt.ts`) and
   `src/mcp-app/` (`host.ts`, `Workspace.tsx`). The CLI (`cli/src/`) and `scripts/` are separate
   programs and keep their own.
3. **A `requireUserId()` helper.** `getSession()` then `?.user.id ?? null` then either a redirect
   (reads) or a `SIGNED_OUT` result (mutations) is repeated across `src/server/*.ts`. A helper
   should make the choice between the two explicit at each call site.
4. **zod for server function validators.** `zod` is already a dependency for the MCP tools, but
   every `createServerFn().validator()` is hand-written. TanStack Start accepts Standard Schema
   validators, so shared zod schemas can replace most of them. One server file per PR.

## Repeated mistakes

- **Casting external data.** `JSON.parse(...) as X` and `{ ... } as X` are now lint errors, but the
  same mistake survives on other sources: `(await response.json()) as T` in `api()` in
  `cli/src/formscript.ts`, and `fileMap(...) as Record<string, string>` in `src/server/api/v1.ts`.
  Narrow with a type guard instead.

## Rules not on yet

Violation counts as of 2026-12-30. Turn a rule on in the PR that fixes its last violation.

- TS `erasableSyntaxOnly`: 2 (parameter properties in `src/server/api/v1.ts`).
- `@typescript-eslint/no-unsafe-type-assertion`: 27 in 11 files. Would end the "Casting external
  data" mistake; about half go away with the `isRecord` migration above.
- `@typescript-eslint/no-confusing-void-expression`: 84 in 30 files.
- TS `noPropertyAccessFromIndexSignature`: 148. Grows as guards read `Record<string, unknown>`
  with dot access; decide before it grows further.
- `curly`: 678. A style call for the owner; do not enable without their say-so.
