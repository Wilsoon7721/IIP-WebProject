# Plan 02: Exception Reports improvements

Shipped in PR #30 (`feat(reports): matching and presentation improvements`).

## Why

The first version worked, but every upload stopped on a review screen. Staff had to confirm each value Textract read before the order was checked. On a clean scan that meant proofreading numbers that were already right, which defeats the point of automating the check. Testing with the real documents also showed reading gaps: specifications and totals sat in table cells the reader skipped, and shipment dates were written in several formats.

The direction agreed with the assistant was to **assume more and ask less**. The portal trusts what it read and checks the order straight away. It only asks about the values it actually doubts, and it asks on the exception report, where the person is already looking.

## Decisions

1. **No review step.** An upload is read, submitted and checked in one go, and the user lands on the finished report.
2. **Doubtful values are raised on the report.** A value Textract read with less than 90% confidence, or that doesn't add up (a line total that isn't quantity × price, or totals that don't match), is marked on its exception. A **Correct value** control next to it (`PATCH /api/reports/lines/[id]`) saves the value as written on the document, records who changed it in the audit log, and checks the order again.
3. **PO and SC quantities must match exactly.** Version 1 allowed the SC's ±10% variation clause to absorb quantity differences. The client's rule is that any mismatch counts, so quantity differences are now blocking. The variation clause is still shown as information.
4. **Unreadable means ask, not guess.** If a quantity or price couldn't be read on either document, the exception says which one and asks for it, instead of treating the empty value as a mismatch or a match.
5. **Uploads that can't be trusted are stopped.** A reading error, or PO numbers that conflict across the uploaded documents, stops the submission with an explanation.
6. **Side-by-side documents.** A documents page shows the PO and SC next to each other. Items are numbered, and the same number marks the paired line on both documents. Each item links to its exceptions, so a reviewer can see the cause of a difference on the original page.

## Steps

1. `feat(reports): read specs, totals and shipment dates from document tables`:
   - Table cells with GSM and size are read when they're split across columns.
   - OCR mistakes are fixed, such as the letter O read in place of 0 next to a unit.
   - Notes that spill into the table grid are left out, and summary rows (totals) are recognised.
   - Shipment month is read from several date formats.
2. `feat(reports): check uploads as read and correct doubtful values on the report`: remove the review step, add doubt markers and the Correct value control, and make quantity differences blocking.
3. `feat(reports): view an order's documents side by side with numbered items`:
   - Pages are drawn from the stored file using short-lived S3 links (`GET /api/reports/uploads/[id]/file`).
   - Numbered item bands are drawn over each page. Their positions were fixed so neighbouring bands don't overlap.

## Review fixes (CodeRabbit on PR #30)

Nine comments, fixed in eight commits:

| Commit                                                                     | Problem                                                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `fix(reports): compare carried-over price acceptances at full precision`   | An acceptance compared rounded prices, so a price change in the fourth decimal kept the old acceptance.     |
| `fix(reports): pair similar grade names only when one candidate fits`      | Fuzzy grade matching could pick one of several close names at random.                                      |
| `fix(reports): never pair items with different codes or names on size alone` | Two different products of the same size could be paired.                                                  |
| `fix(reports): keep priced rows whose quantity equals the running total`   | Real lines were dropped as "total" rows when the quantity happened to equal the running total.             |
| `fix(reports): keep coded rows whose numbers could not be read`            | Lines with a stock code but unreadable numbers were dropped, hiding a missing item.                         |
| `fix(reports): return the saved result when a save is sent again`          | A repeated submission (double click, retry) could create a second set of documents.                        |
| `fix(reports): reject checks written over an order that changed meanwhile` | Two people checking the same order could overwrite each other.                                             |
| `fix(reports): show amounts and totals that do not add up on the report`   | Arithmetic doubts were found but not shown.                                                                |

The concurrency fix introduced a pattern later reused in Expense Claims:
- Neon's serverless transactions aren't interactive, so the order's version (`updated_at`) is read first.
- The transaction then starts with `SELECT … FOR UPDATE` to lock the order, followed by a guard statement that fails with a marker if the version changed.
- The API answers that failure with a 409 asking the user to reload.

## Verification

- Reader regressions in Node against the sample documents: the quantity and price for each line, shipment month and totals.
- Engine cases for the new rules: an exact quantity difference, an unreadable quantity on one side, and an acceptance carried over with a price changed in the fourth decimal (it must not carry over).
- A browser check of the upload-to-report flow, the Correct value control and the side-by-side page.
- `wlint --check` and `next build`, with CodeRabbit run again until it was clean.
