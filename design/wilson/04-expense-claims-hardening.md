# Plan 04: Expense Claims hardening

Two rounds of CodeRabbit review on PR #31, fixed before merging. The first round had 25 comments (one critical, the rest major). The second had 11 (one major, ten minor). Each comment was checked against the code first, and every fix went into its own `fix(claims)` commit.

## Approach

For each comment:

1. Reproduce the failure in a Node script or a read-only Neon query, or reason through the interleaving for race conditions.
2. Fix the cause, not the symptom.
3. Re-run the earlier engine regressions so a fix can't break a passing case.

Most of the race-condition fixes share one technique. Neon's serverless `sql.transaction([...])` isn't interactive, so a transaction can't read, decide and then write. Instead:

- The first statement locks the row: `SELECT 1 ... FOR UPDATE`.
- The next statement re-reads under that lock and fails on purpose if the state is wrong: `SELECT (CASE WHEN <conflict> THEN 'marker' ELSE '0' END)::int`. The cast error aborts the whole transaction.
- The caller recognises the marker and answers with a clear 409.

## Round 1 (25 comments)

### Critical

- `fix(claims): import the run page's changes button by its exported name`. The run page imported a component under a name that wasn't exported, which would crash the page.

### Reading values correctly

| Commit                                                                      | Problem                                                                                               |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `fix(claims): reject amounts with a misplaced sign or unmatched bracket`    | `12-34` or `(12.34` were read as amounts. The full format is now validated.                           |
| `fix(claims): keep the refund sign on unseparated bracketed amounts`        | `(1234.56)` lost its minus sign.                                                                      |
| `fix(claims): only swap day and month for dates read ambiguously`           | `2026-03-04` matched `2026-04-03`. Swapping is now only allowed for dates such as `03/04/2026`.       |
| `fix(claims): never read a GST-inclusive total as the GST amount`           | "TOTAL INCL GST 109.00" was read as GST of 109.                                                       |
| `fix(claims): recognise foreign currencies printed on receipts`             | AUD, HKD, NZD, TWD, THB, INR, KRW, PHP, VND and other ISO codes were missed.                          |
| `fix(claims): read a receipt with Textract when its total was only guessed` | A guessed total from the free reading skipped paid OCR.                                               |
| `fix(claims): hold a run for review when claimed GST has no GST number`     | This was info only, so a run could clear without anyone looking.                                      |
| `fix(claims): pair receipts by strongest evidence and leave ties unpaired`  | Pairing took the first plausible row. It now pairs by evidence tiers, only when unique on both sides. |

### Report intake

| Commit                                                                               | Problem                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `fix(claims): cap a workbook's total inflated size and stop at the claims sheet`     | A small zip of many large sheets could exhaust memory.        |
| `fix(claims): report claim rows whose amount can't be read instead of dropping them` | Unreadable rows vanished silently.                            |
| `fix(claims): check report values fit before the report is stored`                   | Over-long values failed the insert after the file was stored. |
| `fix(claims): return a new run's claims from the transaction that creates them`      | Rows were read back in a separate query.                      |

### Concurrency and consistency

| Commit                                                                                      | Problem                                                                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `fix(claims): save a finished receipt read, its run totals and audit together`              | A crash between writes left totals and the audit log out of step.                    |
| `fix(claims): bind a receipt read's completion to the Textract job that started it`         | A late result from an old job could overwrite a newer read.                          |
| `fix(claims): lock the run while a flag is resolved, so closed runs and newer checks win`   | A decision could land on a closed run or an outdated check.                          |
| `fix(claims): only write the closing audit when the run closes`                             | A refused close was still audited as closed.                                         |
| `fix(claims): carry decisions over from the latest check, matched by claim row and receipt` | Decisions from older checks, or from another row with the same values, carried over. |
| `fix(claims): require a fresh check after receipts or decisions change`                     | A cleared run stayed cleared after new evidence arrived.                             |
| `fix(claims): look exchange rates up in parallel under one deadline`                        | Sequential rate lookups could time out the check.                                    |

### The new run form

| Commit                                                                              | Problem                                                                                                         |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `fix(claims): resume a run after the task bar restores it, once the run has loaded` | After a reload the form could resume before it knew the run. A `useTask` hook was added to the task bar.        |
| `fix(claims): leave out receipts whose file name appears twice in one selection`    | Two files with the same name overwrote each other.                                                              |
| `fix(claims): offer a retry for failed uploads before checking without them`        | A partial upload failure checked the run straight away. The user now chooses to retry or to check without them. |

## Round 2 (11 comments)

| Commit                                                                                                            | Problem                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fix(claims): keep the foreign total and rate date on a missing-rate flag, so a decision lapses when they change` | **Major.** Accepting "no exchange rate" for USD 80, then correcting the currency to EUR, kept the acceptance and cleared the run.                                                                             |
| `fix(claims): lock the run first in every read path, and release it when a read fails`                            | Saving a reading locked the receipt then the run, while Check locked the run then the receipts, so they could deadlock. A failed read also left the run stuck in `READING`. All paths now lock the run first. |
| `fix(claims): refuse a flag change if someone else changed the flag first`                                        | Two people deciding at once: the second overwrote the first, and the audit recorded the wrong starting state.                                                                                                 |
| `fix(claims): pair by attachment name only when it is unique on both sides`                                       | Two rows with the same attachment name sent the receipt to whichever came first.                                                                                                                              |
| `fix(claims): save the receipt row before storing its file, so a closed run leaves nothing in S3`                 | A run closing mid-upload left an orphaned file in S3. The order was reversed, which avoided needing an S3 delete permission. If the S3 upload fails, the row is removed.                                      |
| `fix(claims): keep failed uploads across a reload, and ask for those files again to retry`                        | After a reload the form checked the run without asking. Failed files stay listed, and retrying asks for those files again.                                                                                    |
| `fix(claims): show why a revert failed, with a reload`                                                            | A refused revert showed nothing.                                                                                                                                                                              |
| `fix: drop task poll answers from an earlier attempt, and poll one at a time`                                     | A late poll answer from a previous attempt could mark a retry as done. Each task start is now an attempt number, and overlapping polls can no longer bring back an outdated "offline" warning.                |

The progress endpoint was also fixed in the locking commit. If a newer read had already restarted a receipt, the endpoint now reports it as still reading instead of failed.

## Verification

- Node regressions for every reading fix (the cases are listed in the tables above), pairing ties, the zip-bomb cap (it stopped after 39 of 60 sheets), and carry-over by row and receipt.
- The currency-correction case: accepted for USD, re-checked as USD (still accepted), then corrected to EUR (reopened).
- New SQL planned against Neon with `EXPLAIN`, and the guard statements run read-only against a real run.
- After each round: `wlint --check`, `next build`, and CodeRabbit run again. PR #31 was merged after round 2.
