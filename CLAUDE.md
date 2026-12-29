# FormScript: Engineering Standards & Directives

## Branching

- **`main` is the working branch.** Branch from `main` and open pull requests into `main`. `beta` is retired; do not use it for new work.
- **The submitted take-home is commit `e9dd19a`.** The live `formscript` site and its database belong to it. `pnpm run deploy` and `pnpm db:migrate:remote` change that site, so never run them, from any branch, unless the owner asks for it.

## Work Tracking

- **Issues are the backlog.** Ideas, features and tasks live in GitHub Issues with `stage:`, `type:` and `area:` labels. See `docs/project-management.md`.
- **Link every PR.** Put `Closes #N` in the PR description so the Board workflow moves the issue to testing and closes it when the PR merges into `main`.

## Architecture Directives

- **Runtime Stack**: TanStack Start, Vite (`@cloudflare/vite-plugin`), Cloudflare Workers, Cloudflare D1, Drizzle ORM.
- **Vite Plugin Pin**: Keep `@cloudflare/vite-plugin` on 1.x. Version 2 does not read `wrangler.jsonc`.
- **WASM Policy**: Never import or bundle `openscad.js` or `openscad.wasm` via Vite or npm modules. These assets reside exclusively in `/public/openscad/` and are resolved dynamically at runtime by `src/workers/openscad.worker.ts`.
- **Auth Integrity**: Mock auth, stubbed test users, and hardcoded session bypasses are strictly forbidden. All protected routes require a validated session from Better Auth backed by D1.

## Code Standards

- **Zero Type Loopholes**: Never use `any`, `@ts-ignore`, `@ts-expect-error`, or suppressive comments (`eslint-disable`).
- **Async & TanStack Safety**: Always handle or return promises (no-floating-promises is enforced). Never fetch data inside useEffect; use TanStack Router loaders or server functions.
- **Imports**: Use explicit type-only imports (`import type { ... }`). `verbatimModuleSyntax` is enforced.
- **Verification Rule**: Execute `pnpm check` following every code modification. Resolve all type errors and lint infractions before marking tasks complete.
- **Conventions board**: `docs/conventions.md` is the team's live board of patterns to adopt, patterns being retired and repeated mistakes. Read it before starting work, follow it in new code, and update it in the same PR when your change introduces, retires or finishes one. Lint and compiler rules only ever get stricter.
