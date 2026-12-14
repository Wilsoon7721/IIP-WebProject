# Index

These plan files cover the work I did with Claude on the OVOL Singapore OCR Portal: Exception Reports (Problem Statement 9c), Expense Claims (Problem Statement 9e), and the improvements and hardening that came after.

Each feature started from the company's brief and analysing the files, then a written plan agreed with the assistant before any code.
Work went onto a feature branch, one semantic commit per change (`feat(reports): ...`, `fix(claims): ...`), then a pull request into `main`. Some data may have been squashed. A full commit log exists in [commit-log.txt](commit-log.txt).

I added CodeRabbit in order to review every pull request between group members as well. Additionally, several CI/CD and security measures were put into place to ensure the integrity of the code and prevent unauthorized access or accidental data loss. One of these is a custom CODEOWNERS workflow used to determine ownership of various portions of the app, automatically requesting reviews from individual code owners or CodeRabbit. Changes to `CODEOWNERS` can only be approved by another contributor or overridden by me (as the repository owner).

CodeRabbit was run up to 2 - 3 times in order to fix major and any minor issues flagged by its incremental review system. The repository remains public as CodeRabbit works on OSS only, so additional Gitleaks secret scanning as well as branch and issue/PR creation restrictions are set up to prevent the public from creating malicious branches or PRs.

## Files

| File                                                                         | Covers                                                                                  |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [01-exception-reports.md](01-exception-reports.md)                           | 9c: the three-way check of re-order report, PO and Sales Contract, and its AWS pipeline |
| [02-exception-reports-improvements.md](02-exception-reports-improvements.md) | 9c: better reading, no review step, side-by-side documents, and the review fixes        |
| [03-expense-claims.md](03-expense-claims.md)                                 | 9e: claim runs checked against receipts, currency and GST rules                         |
| [04-expense-claims-hardening.md](04-expense-claims-hardening.md)             | 9e: two rounds of review fixes, mostly concurrency and data integrity                   |
| [05-error-handling.md](05-error-handling.md)                                 | Error screens with a retry, and recovery for client-side failures                       |
| [06-schema-and-design-artefacts.md](06-schema-and-design-artefacts.md)       | Checking `schema.sql` against the live database, and the ER diagram                     |
| [use-cases.md](use-cases.md)                                                 | Actors, a use case diagram, and 25 use cases across access, observability, 9c and 9e     |
| [api.md](api.md)                                                             | Every API route: permission, request, response and error codes                          |
| [schema.sql](schema.sql)                                                     | The database schema for every section I own (a copy of `/schema.sql`)                   |
| [../er-diagram.md](../er-diagram.md)                                         | The ER diagram, generated from `schema.sql`                                             |

## Tech Stack

The app is made with Next.js 16.4 (App Router, Turbopack, Cache Components) hosted on Vercel, React 19.3, Tailwind CSS 4, and Neon Postgres. I added AWS services (S3, Textract, SNS, KMS, STS, CloudTrail and EventBridge) for my features.
