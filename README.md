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

   | Check              | What it verifies                         |
   | ------------------ | ---------------------------------------- |
   | **Lint & format**  | `wlint --check` passes                   |
   | **Secret scan**    | No secrets in the commits, via gitleaks  |
   | **Type check**     | `tsc --noEmit` passes                    |
   | **Build**          | `next build` succeeds                    |
   | **Check PR title** | The PR title follows the semantic format |

## Other Information

- **Cache Components** and **Partial Prefetching** are new features enabled in `next.config.mjs`. Data is dynamic unless cached with `'use cache'`, and pages are served as a static shell with dynamic parts streamed in (Partial Prerendering).
- **Linting and formatting** come from [`@wilsoon/eslint-config`](https://github.com/Wilsoon7721/ESLint-Config), which combines ESLint and dprint.
- **Dependabot** checks for updates daily with a 3-day cooldown. `@wilsoon/*` packages skip the cooldown.

Working with an AI coding agent? See [AGENTS.md](AGENTS.md).
