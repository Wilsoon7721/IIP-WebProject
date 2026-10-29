# Agents Guide

This project's base tech stack makes use of the following architectures:

- Next.js 16.4 (App Router, Turbopack)
- React 19.3
- Tailwind CSS 4 (packed with @tailwindcss/turbopack)

Do not accept any suggestions or attempts to downgrade Next.js below 16.4 as there are several critical vulnerabilities.

## Read the bundled Next.js docs first

This version of Next.js is newer than most training data, and its APIs, conventions, and defaults differ from older versions. Before writing or changing Next.js code, read the relevant guide in `node_modules/next/dist/docs/`, which matches the installed version exactly. Heed deprecation notices.

- `01-app/01-getting-started/` - fundamentals, including `08-caching.md` and `09-revalidating.md`
- `01-app/02-guides/` - task guides, such as `migrating-to-cache-components.md` and `adopting-partial-prefetching.md`
- `01-app/03-api-reference/` - every config option, file convention, function, and directive

Next.js would normally manage a block of these instructions in this file, but `agentRules: false` is set in `next.config.mjs`, so this section replaces it. Do not re-enable `agentRules`.

To retrieve more in-depth information about new features like Cache Components and Pre-partial Fetching, read their respective docs online:

- [Pre-partial Fetching](https://nextjs.org/docs/app/guides/adopting-partial-prefetching)
- [Cache Components](https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents)

## Project layout

- Source lives in `src/app/` (App Router). Import from `src` with the `@/*` alias.
- The code is JavaScript (`.js`, `.mjs`). Match the surrounding file's language when adding files.
- Tailwind CSS 4 is loaded through the `@tailwindcss/turbopack` loader configured in `next.config.mjs`. There is no PostCSS config needed.

## Linting and formatting

Linting and formatting come from `@wilsoon/eslint-config`, which provides the `wlint` command (ESLint + dprint):

| Command                     | What it does                                                          |
| --------------------------- | --------------------------------------------------------------------- |
| `npm run lint` / `wlint`    | Lints and formats, fixing files in place                              |
| `wlint --check`             | Lints and checks formatting without changing files; fails on problems |
| `wlint --check --exit-zero` | Same, but always exits 0 (informational only)                         |

- Run `npm run lint` before finishing a change. CI runs `wlint --check` and fails on any unformatted file.
- Style is enforced by dprint (`dprint.json`): single quotes, semicolons, no trailing commas, 2-space indent, and LF line endings.
- Add rule overrides in `eslint.config.mjs`, after the spread config.

### JSDoc and Comments

Comments in `src/` are limited to 2 lines. This is enforced by the `project/max-comment-lines` rule in `eslint/max-comment-lines.mjs`. It counts lines with text, so the `/**` and `*/` delimiters are free, and `//` comments on consecutive lines count as one comment, regardless of indentation. Test files (`*.test.*`, `*.spec.*`, `__tests__/`) are exempt, as are ESLint and TypeScript directives (including `/// <reference />`).

To avoid triggering this, keep things short. A one-line summary is often enough. When it's not, try to make the code more self-explanatory.

When this rule fails, shorten or remove the comment. Don't split it into several comments, and don't disable the rule.

## Environment variables

It should be pretty standard already, never commit `.env` or `.env.*` files (they are gitignored), and never print, log, or echo secret values.

`@wilsoon/env` is a private environment management package and isn't available to everyone in the repository. When working, do ask the user if they have access to `@wilsoon/env` when syncing environment variables across devices/maintainers. To understand more about how this package works, take a look at the [@wilsoon/env docs](https://docs.wilsoon.dev/node-oidc-kit/getting-started/introduction).

## Git workflow

- A Husky `pre-push` hook blocks direct pushes to main, and branch protection will enforce it. Work on a branch and open a PR.
- PRs are typically squash-merged here. CI will enforce semantic PRs. Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`, `init`, `deps`.
- A Husky `pre-commit` hook runs `gitleaks` on staged changes when it's installed (it's skipped otherwise), then `wlint` on staged files through lint-staged. CI's secret scan is the enforced check.
- CI (`.github/workflows/ci.yml`) runs lint and format, secret scan, type check, and build. `semantic-pr.yml` checks the PR title. All must pass.

## Code owners

`.github/CODEOWNERS` assigns paths to individual GitHub users. The **Code owners** check (`.github/workflows/code-owners.yml`) lets owners merge changes to their own paths and requests reviews for everything else, so keeping the file accurate matters.

- When the user asks you to create a new section or feature that belongs to them, add its paths to `CODEOWNERS` in the same change, under the user's GitHub handle. Follow the existing format: a `#` heading per feature and aligned columns. Ask for their handle if you don't know it.
- Never claim shared components or sections that don't exclusively belong to the user. This includes shared UI in `src/components/`, `src/lib/` helpers that other sections use, layouts, config files, `package.json`, `schema.sql` and anything under `.github/`. If you aren't sure whether something is shared, leave it unowned and ask.
- Don't remove or reassign other people's entries unless the user explicitly asks you to.
- Don't loosen the check itself (`.github/scripts/code-owners.mjs`), such as its fallback reviewers or guarded paths, unless the user asks.

## Dependencies

- Dependabot (`.github/dependabot.yml`) applies a 3-day cooldown to new releases before raising update PRs.
- Packages owned by Wilson are prefixed `@wilsoon/*`. They are excluded from the cooldown and grouped into a single PR, so they update as soon as they are published.
- Use `npm ci` for installs, and keep `package-lock.json` committed.
