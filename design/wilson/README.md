# AI coding logs: Wilson

These plan files cover the work I did with an AI coding assistant (Claude Code) on the OVOL Singapore OCR Portal: Exception Reports (Problem Statement 9c), Expense Claims (Problem Statement 9e), and the improvements and hardening that came after.

They were written up after the fact. The work happened over many sessions, and I didn't keep a running log, so each plan was rebuilt from the git history, the pull requests, the code reviews and the session notes. Each file is written the way the plan stood when that piece of work started: the goal, the decisions made with the assistant, the steps, and how the result was checked. Where a plan changed during the work, the file says so.

## How the work was done

- **Plan first, then build.** Each feature started from the company's brief and Q&A, then a written plan agreed with the assistant before any code. Decisions that only the client could make (tolerances, which PO revision counts, GST treatment) were asked about, not guessed.
- **Small commits by feature.** Work went onto a feature branch, one semantic commit per change (`feat(reports): ...`, `fix(claims): ...`), then a pull request into `main`.
- **Review loop.** CodeRabbit reviewed every pull request. Each comment was checked against the code, fixed in its own commit or explained if it didn't apply, and the review was run again.
- **Verification.** Pure modules (the check engines, readers, pairing) were tested with Node scripts against made-up cases and the sample documents. Database changes were checked against Neon with read-only queries and `EXPLAIN` before they shipped. Every change passed `wlint --check` (ESLint and dprint) and `next build`, and UI changes were checked in a browser.
- **Guard rails.** No secrets or company documents in the repository, no destructive database changes without asking, AWS changes only with my go-ahead, and nothing pushed to the public GitHub copy directly.

## Files

| File                                                                     | Covers                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [01-exception-reports.md](01-exception-reports.md)                       | 9c: the three-way check of re-order report, PO and Sales Contract, and its AWS pipeline |
| [02-exception-reports-improvements.md](02-exception-reports-improvements.md) | 9c: better reading, no review step, side-by-side documents, and the review fixes        |
| [03-expense-claims.md](03-expense-claims.md)                             | 9e: claim runs checked against receipts, currency and GST rules                         |
| [04-expense-claims-hardening.md](04-expense-claims-hardening.md)         | 9e: two rounds of review fixes, mostly concurrency and data integrity                   |
| [05-error-handling.md](05-error-handling.md)                             | Error screens with a retry, and recovery for client-side failures                       |
| [06-schema-and-design-artefacts.md](06-schema-and-design-artefacts.md)   | Checking `schema.sql` against the live database, and the ER diagram                     |

## Stack

Next.js 16.4 (App Router, Turbopack, Cache Components), React 19.3, Tailwind CSS 4, Neon Postgres, AWS (S3, Textract, SNS, KMS, STS, CloudTrail and EventBridge), hosted on Vercel.
