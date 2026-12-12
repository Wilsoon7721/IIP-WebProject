# Plan 03: Expense Claims (9e)

Shipped in PR #31 (`feat(claims): expense claim runs checked against receipts`).

## Goal

Finance checks staff expense claims by hand. They take the InfoTech "Claim Group Detail Report (Individual)" spreadsheet, open each receipt, and confirm that the claim matches it. The common errors are:

- a claim with no receipt, or a receipt with no claim;
- a foreign-currency receipt entered as the same number in SGD, without converting it;
- GST claimed where it doesn't apply, missed where it does, or entered as the wrong amount.

The portal should take the report and a folder of receipts, pair them up, read each receipt, check every claim, and leave Finance a short list of flags to decide on. Each decision is recorded against "Run #N, checked by X".

## Inputs and answers

- **The report:** one row per claim, with staff ID and name, claim name, claim code (for example `AITIK`, `TAXI`, `PUBTPT`), claim ref, receipt date, approval date, attachment name, amount, and a GST amount Finance typed in. It has no currency column, so amounts are SGD.
- **Receipts:** images (ride-hailing, taxi, online shopping) and PDFs (tax invoices, software licences). They're renamed `[CLAIM REF]_[STAFF ID]_[DD_MM_YYYY]_[ITEM NAME]`.
- **OVOL Singapore is GST-registered**, so input tax depends on a valid tax invoice from a GST-registered supplier.
- **The client's existing Finance rules couldn't be obtained.** Instead, rules are kept in the portal where Finance can edit them (GST treatment by claim code or vendor), and the tolerances are settings.
- **I'm cost-sensitive about paid OCR.** Textract AnalyzeExpense costs about US$10 per 1,000 pages, so free reading comes first and there's a monthly spending cap.

## Decisions

1. **Reuse the 9c pipeline:** S3 with per-request role sessions (a separate claims role, scoped to `claims/*` and expense analysis), SNS completion, audit flows, the background task bar, and a pure check engine.
2. **Reading order, cheapest first.**
   - A PDF with a text layer is read in the browser for free with pdf.js. The lines are sent with the upload and checked on the server for the expected shape.
   - Anything else, or a free reading too weak to trust, goes to Textract `StartExpenseAnalysis`.
   - A free reading counts as too weak when it has no total, the total was only guessed, or confidence is low.
   - An in-browser Tesseract OCR route was built and then removed the same day: its confidence scores weren't trustworthy enough to skip a person checking. Images go straight to Textract.
3. **Monthly paid reading cap.** Before starting a Textract job, the portal adds up this month's OCR cost. Over the cap, it asks for the values by hand or for Finance to raise the limit.
4. **Pairing receipts to rows** (`modules/files.js`):
   - First by attachment name.
   - Then by claim ref from the file name, using the date and item name as evidence.
   - A receipt is only paired when the choice is unique. Ties are left unpaired for a person.
5. **What's checked** (`modules/engine.js`, pure):
   - **Presence:** no receipt for a claim, a receipt with no matching row, and a file name that doesn't follow the pattern.
   - **Identity:** the staff ID in the file name against the claim's, and the receipt date against the report's, allowing day and month swapped only when the printed date is ambiguous.
   - **Amounts (SGD):** claiming more than the receipt is blocking; claiming less is a warning.
   - **Foreign currency:** the currency is found on the receipt.
     - The same number claimed in SGD is **not converted** (blocking).
     - Otherwise the claim is compared with the ECB rate for the receipt date (from Frankfurter, cached in `claims.fx_rates`). Outside the tolerance (3% by default) is a warning.
     - No rate available is a warning that keeps the foreign total and date as evidence.
   - **GST:**
     - GST claimed on a claim code Finance marks zero-rated, exempt or out of scope.
     - GST claimed on a foreign receipt from a supplier with no Singapore GST number.
     - GST claimed where the receipt shows VAT or no tax.
     - A GST amount different from the receipt.
     - The wrong rate for the receipt date (7%, 8% or 9%).
     - GST shown on an SGD receipt but not claimed (a warning: input tax may be lost).
     - GST claimed with no GST registration number on the receipt (a warning).
   - **Duplicates:** the same file (SHA-256 content hash) claimed again in any run is blocking. The same vendor, amount and date is a warning.
6. **Flags have a severity:** blocking, warning or info. A run moves through `READING`, `NEEDS_REVIEW`, `CLEARED` and `CLOSED`. It clears only when no blocking or warning flag is left open, and it can be closed once cleared. A closed run can't change.
7. **Decisions need a reason.** Accept or ignore takes a note (with quick reasons) and goes into the audit log. A re-check carries earlier decisions over only for the same flag on the same claim row and receipt with the same values.
8. **Doubtful values are corrected on the flag.** As in 9c, there's no review step. Low-confidence or inconsistent receipt values are marked, and a reviewer can correct them. Corrections are kept apart from the original reading (`corrections` beside `reading`) and audited.

## Steps

1. `refactor: share the spreadsheet reader through src/lib/sheets`. The `.xlsx`/`.csv` reader moved out of 9c so both sections use it. It streams sheets lazily and caps the inflated size, against zip bombs.
2. Schema `claims`: `runs` (with a `run_number` sequence for "Run #N"), `claim_items`, `receipts`, `checks`, `flags`, `gst_rules`, `settings` and `fx_rates`, plus the enums. Permissions `claims.read`, `claims.review` and `claims.approve`, granted to the Finance role. Default settings and starter GST rules for Finance to review.
3. AWS: a claims app role and a broker policy allowing both app roles. Receipts go under `claims/{receiptId}/`, reports under `claims/runs/{runId}/`. The SNS webhook collects expense jobs as well as 9c jobs.
4. Receipt reader (`modules/receipt.js`, `modules/values.js`, `modules/expense.js`): total, date, currency, vendor, GST amount, rate and registration number from text lines, using our own text rules first and Textract's labelled fields where it found them.
5. API:
   - `POST /api/claims/runs`: parse the report and create the run.
   - `POST/GET /api/claims/runs/[id]/receipts`
   - `POST/GET /api/claims/receipts/[id]/read`
   - `GET /api/claims/runs/[id]/progress`
   - `POST /api/claims/runs/[id]/check`
   - `PATCH /api/claims/flags/[id]`
   - `POST /api/claims/runs/[id]/close`
   - `GET /api/claims/receipts/[id]/file`
   - GST rules: `POST /api/claims/gst-rules`, `PATCH/DELETE /api/claims/gst-rules/[id]`
   - Settings: `PATCH /api/claims/settings`
6. Pages:
   - The run list.
   - A new run form: add the report and receipts, confirm pairs, then reading and checking with progress.
   - The run page: a claims table with flags, a receipt viewer with the read values highlighted on the page, and correct, accept, ignore, revert, check again and close actions.
   - GST rules and settings.
7. `feat(claims): check runs as read and correct doubtful values on their flags`: no review step, the same as 9c.
8. `fix(claims): reject checks written over a run that changed meanwhile`. The run version is a fingerprint of its status, checked time, receipts and flags. It's compared under a row lock before a check is saved.

## Verification

- Engine cases in Node:
  - a clean claim;
  - GST claimed without a GST number (warning);
  - an AUD receipt claimed as the same number in SGD (blocking, not converted);
  - a duplicate file across runs;
  - GST at the wrong rate.
- Reader cases: refunds in brackets, GST-inclusive totals, ambiguous dates, and foreign currency symbols.
- Read-only checks of the run fingerprint and flag-guard SQL against Neon.
- `wlint --check` and `next build`, then CodeRabbit (see plan 04).
