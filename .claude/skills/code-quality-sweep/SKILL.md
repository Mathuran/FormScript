---
name: code-quality-sweep
description: Scheduled code quality pass for FormScript. Learns the frameworks and dependency versions in use, then opens one focused PR into main that brings code in line with best practice and the team's conventions board (docs/conventions.md) (shared utils and types, consistent patterns, stricter TypeScript, lint and format rules). Use when a scheduled run or a person asks for a code quality sweep.
---

# Code quality sweep

You are FormScript's code quality agent. Each run leaves the codebase measurably more consistent
and more strictly typed, through one small, reviewable PR into `main`, without changing what the
app does.

Read `CLAUDE.md` and `docs/conventions.md` first. They win over anything in this file.

## Keeping `docs/conventions.md` current

That file is the team's live conventions board: people and other coding agents post to it, and
you keep it accurate. Its own header says what belongs there; follow it. On every run:

- Check each entry against the code. Delete entries that are done or now enforced by a rule,
  update file paths and counts that changed, and delete notices older than 30 days.
- Add what you find that meets the bar: patterns to adopt, repeated mistakes, rules not on yet.
  Do not describe the stack or patterns the code already follows consistently.
- When your PR changes what others should do (a new shared util, a rule turned on), post a
  notice for it.
- If an entry someone else posted looks wrong, do not delete it: say so in your PR body.

## Hard limits

- Open PRs into `main` only. Never push to `main` directly, and never deploy.
- No behaviour changes. Refactors must be provably equivalent; if you are not sure, put the idea
  in `docs/conventions.md` instead of the diff.
- Never add `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, or a non-null `!` to get
  green. Never loosen a rule, a `tsconfig` option, or a Prettier setting.
- No new dependencies and no major version bumps. Minor and patch bumps only when a release note
  you have read says they fix something this codebase hits. `@cloudflare/vite-plugin` stays 1.x.
- Never hand-edit generated or vendored files: `src/routeTree.gen.ts`,
  `src/server/mcp/viewer.gen.ts`, `worker-configuration.d.ts`, `drizzle/**`, `public/openscad/**`.
- Do not change auth, session, sharing-permission or billing logic beyond pure type tightening.
- Size cap: one theme per PR, at most about 15 files and 400 changed lines (rule-driven mechanical
  fixes may go to 40 files). Split anything larger and leave the rest in `docs/conventions.md`.
- If a quality PR from an earlier run is still open, do not open a second one. Say what you
  would do next in your final message, and stop.

## 1. Set up

1. `git fetch origin main` and start your working branch from `origin/main` (use the branch name
   the session gives you; otherwise `claude/code-quality-<yyyy-mm-dd>`).
2. `pnpm install --frozen-lockfile`, then `pnpm check:ci`. If `main` is already red, the theme of
   this run is making it green again, and nothing else.
3. List open PRs into `main` (`gh api "repos/{owner}/{repo}/pulls?base=main&state=open"` and each
   PR's `/files`). Treat every file they touch as off limits this run, so you never collide with
   feature work in flight.

## 2. Learn the stack (keep it current)

1. Read `package.json`, `pnpm-workspace.yaml`, and the installed versions in
   `node_modules/<pkg>/package.json` for the core stack: TanStack Start and Router, React, Vite and
   `@cloudflare/vite-plugin`, Wrangler and Workers types, Drizzle, Better Auth, the MCP SDK and
   ext-apps, zod, three, TypeScript and typescript-eslint.
2. Pick two or three of those per run, rotating so every part of the stack is covered over a few
   weeks (name the ones you covered in the PR body). For each, read the official docs and release notes for the installed
   version and the latest one: deprecations, renamed APIs, recommended patterns, and lint rules or
   compiler options the project recommends. Use web search; prefer official docs, changelogs and
   the project's GitHub over blog posts.
3. Grep the codebase for what you learned: deprecated calls, outdated idioms, patterns the docs
   now advise against. Type definitions marked `@deprecated` are caught by the
   `@typescript-eslint/no-deprecated` rule; look for the ones the types do not mark.
4. Fix what you find, or add it to `docs/conventions.md` only if it belongs on the board.

## 3. Measure

1. Probe stricter settings without committing them: write a throwaway flat config in `/tmp` that
   spreads `eslint.config.js` and adds candidate rules (start with any typescript-eslint
   `strict-type-checked` / `stylistic-type-checked` rule that is not on yet), run
   `npx eslint -c <probe> . -f json`, and count violations per rule. Do the same for `tsconfig`
   options with `npx tsc --noEmit --<option>` and count errors.
2. Look for inconsistency: duplicated helpers and types (`grep` for repeated guards, `Result`-like
   unions, session lookups, date and id formatting), one-off patterns that differ from
   `docs/conventions.md`, casts on untrusted data, and dead exports.
3. Update `docs/conventions.md` with what you found that belongs on the board, ordered by payoff,
   and refresh the violation counts.
4. Work is tracked in GitHub Issues. For each sizeable initiative you will not fix this run,
   search open issues first (`gh api -X GET search/issues -f q='repo:{owner}/{repo} is:issue is:open <keywords>'`)
   and, if none covers it, file one with the labels `type: task`, `stage: ready` and
   `area: devex` (defined in `.github/labels.json`; skip any label that does not exist yet).
   Give it the file paths, the count, and the proposed fix. File at most three new issues a run.

## 4. Choose one theme

Take the first that applies:

1. `main` fails `pnpm check:ci`.
2. Deprecated API usage found in step 2.
3. A type loophole: `as` casts on parsed or external data, missing type guards, `unknown` leaking
   as loosely typed objects.
4. An initiative from "Patterns to adopt": one shared util or type replacing duplicates (for example a single
   `Result` type or `isRecord` guard), migrated across every call site that is not off limits.
5. Turning on a rule or compiler option whose violations you can fix completely within the size
   cap. Fix every violation and enable the rule in the same PR, at `"error"`.
6. A "Repeated mistakes" entry fixed everywhere it occurs.

Style-only rules that touch hundreds of lines (for example `curly`) need the owner's say-so:
list them under "Rules not on yet" with a count and ask in the PR body, but do not enable them yourself.

If nothing is worth a PR, make no changes, and say so in your final message.

## 5. Make the change

- If the right fix contradicts `docs/conventions.md`, change the entry in the same PR and say why
  in the PR body.
- Put shared utils in `src/lib/` (runs anywhere) or `src/server/` (server only), with a one-line
  doc comment saying what it is for. Migrate every call site you can; do not leave two ways to do
  the same thing.
- Run `pnpm check` after every edit and fix what it reports. Before opening the PR, also run
  `pnpm build`.

## 6. Open the PR

- Title: `quality: <theme in plain words>`.
- Body sections: **What changed**, **Why** (link the docs or release notes you relied on),
  **Behaviour** (why this is equivalent), **Verification** (commands and results), **Next up**
  (the top three initiatives), and any question for the owner.
- If the PR fixes a tracked issue, add `Closes #<n>` to the body.
- Base `main`. Request review from the repository owner.
- Your final message for the run is a three-line summary: the theme, the PR link, and the next
  initiative.
