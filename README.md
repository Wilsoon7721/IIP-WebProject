# IIP Project

A web application built with Next.js 16, React 19, and Tailwind CSS 4.

## Requirements

- **Node.js 22.12 or later.** CI uses Node 24.
- **Optional: [gitleaks](https://github.com/gitleaks/gitleaks).** If it's installed, the pre-commit hook scans staged changes for secrets before they leave your machine. CI scans every PR either way. Can be installed using:

  ```bash
  winget install Gitleaks.Gitleaks   # Windows
  brew install gitleaks              # macOS
  ```

## Getting started

```bash
npm ci                    # install dependencies and set up the Git hooks
npm run dev               # start the dev server at http://localhost:3000
```

## Scripts

| Command             | What it does                                  |
| ------------------- | --------------------------------------------- |
| `npm run dev`       | Start the development server                  |
| `npm run build`     | Create a production build                     |
| `npm run start`     | Serve the production build                    |
| `npm run lint`      | Lint and format the codebase, fixing in place |
| `npm run typecheck` | Type-check the project with `tsc`             |

To check for lint and formatting problems without changing files, run `npx wlint --check`. That's what CI runs.

## Contributing

1. Create a branch from `main`. Direct pushes to `main` are blocked.
2. Commit your work. The pre-commit hook formats staged files with `wlint`, and scans them for secrets if gitleaks is installed.
3. Open a pull request with a [semantic title](https://www.conventionalcommits.org/), e.g. `feat: add login page`. PRs are squash-merged, so the title becomes the commit on `main`.

   Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`, `init`, `deps`.

4. CI must pass before merging:

   | Check              | What it verifies                                                |
   | ------------------ | --------------------------------------------------------------- |
   | **Lint & format**  | `wlint --check` passes                                          |
   | **Secret scan**    | No secrets in the commits, via gitleaks                         |
   | **Type check**     | `tsc --noEmit` passes                                           |
   | **Build**          | `next build` succeeds                                           |
   | **Check PR title** | The PR title follows the semantic format                        |
   | **Code owners**    | Each changed file is yours or approved by its owner (see below) |

## Code owners

[`.github/CODEOWNERS`](.github/CODEOWNERS) lists who owns each part of the codebase. The **Code owners** check reads it from `main`, so a change to it only takes effect once it's merged.

- **Your own areas merge without waiting.** A file is cleared when you own it and wrote every commit in the PR, or when one of its owners approves your latest commit.
- **Everything else needs a second reviewer.** Files nobody owns need an approval from another collaborator or from CodeRabbit; `@Wilsoon7721` is requested by default. Files someone else owns, and anything under `.github/`, always need a person.
- **Reviewers are requested for you.** The check asks each file's owners to review, and keeps one comment on the PR listing which files are waiting on whom. It's edited on every push and review, rather than adding new comments.

### Keeping CODEOWNERS up to date

- **Claim a new area in the PR that creates it.** Add its folders under a `#` heading for the feature, one path per line, aligned like the existing entries. That PR needs one review, since you don't own the area until it's merged.
- **Only claim what belongs to you alone.** Shared pieces stay unowned so changes to them always get a second pair of eyes: components and helpers others use (`src/components/`, shared `src/lib/` files), layouts, config, `package.json`, `schema.sql` and `.github/`.
- **Don't edit other people's entries** without asking them. When work changes hands, move the lines rather than adding a second owner.

## Other Information

- **Cache Components** and **Partial Prefetching** are new features enabled in `next.config.mjs`. Data is dynamic unless cached with `'use cache'`, and pages are served as a static shell with dynamic parts streamed in (Partial Prerendering).
- **Linting and formatting** come from [`@wilsoon/eslint-config`](https://github.com/Wilsoon7721/ESLint-Config), which combines ESLint and dprint.
- **Dependabot** checks for updates daily with a 3-day cooldown. `@wilsoon/*` packages skip the cooldown.

Working with an AI coding agent? See [AGENTS.md](AGENTS.md).
