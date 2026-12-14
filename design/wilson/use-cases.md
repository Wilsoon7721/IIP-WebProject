# Use cases

Use cases for every part of the OVOL Singapore OCR Portal I own:

- access control (sign-in, users, roles and permissions)
- observability (audit logs and clickstream)
- exception reports (9c)
- expense claims (9e)

Each use case names the permission it needs and the API routes behind it (see [api.md](api.md)).

## Actors

| Actor              | Who                                                             | Typical permissions                                 |
| ------------------ | --------------------------------------------------------------- | --------------------------------------------------- |
| Administrator      | Holds the top-priority role and manages access                  | `*`                                                 |
| Invitee            | Someone invited who hasn't set a password yet                   | None (uses an invite link)                          |
| Signed-in User     | Anyone with an active account                                   | Whatever their roles and direct grants give         |
| Auditor            | Reviews what happened and who did it                            | `observatory.audit_logs`, `observatory.clickstream` |
| Purchasing Staff   | Uploads order documents and corrects values that were read      | `reports.read`, `reports.review`                    |
| Purchasing Manager | Accepts exceptions and sends cleared orders to the ERP          | `reports.approve`                                   |
| Finance Staff      | Starts claim runs, uploads receipts and checks them             | `claims.read`, `claims.review`                      |
| Finance Manager    | Decides on flags, closes runs, and edits GST rules and settings | `claims.approve`                                    |
| AWS (system)       | Textract via SNS, and CloudTrail via EventBridge                | A signed SNS message or a shared secret             |

Permissions are dotted nodes. `a.b.*` grants `a.b` and everything under it, and `*` grants everything. A user's permissions are the union of their roles' grants and their direct grants. Roles have a priority, and a user can only manage users and roles ranked below their own.

## Overview

```mermaid
flowchart LR
  admin([Administrator])
  invitee([Invitee])
  user([Signed-in User])
  auditor([Auditor])
  ps([Purchasing Staff])
  pa([Purchasing Manager])
  fs([Finance Staff])
  fa([Finance Manager])
  aws([AWS])

  subgraph Access
    UC1(UC-01 Sign in)
    UC2(UC-02 Accept an invite)
    UC3(UC-03 Sign out)
    UC4(UC-04 Invite a user)
    UC5(UC-05 Edit or remove a user)
    UC6(UC-06 Manage roles)
    UC7(UC-07 Manage permission nodes)
  end
  subgraph Observability
    UC8(UC-08 Browse audit logs and flows)
    UC9(UC-09 Browse clickstream sessions)
  end
  subgraph Exception Reports
    UC10(UC-10 Upload order documents)
    UC11(UC-11 Review an exception report)
    UC12(UC-12 Correct a value that was read)
    UC13(UC-13 Accept or reopen an exception)
    UC14(UC-14 Compare documents side by side)
    UC15(UC-15 Email the supplier)
    UC16(UC-16 Send a cleared order to the ERP)
  end
  subgraph Expense Claims
    UC17(UC-17 Start a claim run)
    UC18(UC-18 Read receipts)
    UC19(UC-19 Check a run)
    UC20(UC-20 Correct a receipt value)
    UC21(UC-21 Accept, ignore or revert a flag)
    UC22(UC-22 Close a run)
    UC23(UC-23 Manage GST rules and settings)
  end
  subgraph System
    UC24(UC-24 Collect a finished Textract job)
    UC25(UC-25 Alert on key use outside the app)
  end

  user --- UC1 & UC3
  invitee --- UC2
  admin --- UC4 & UC5 & UC6 & UC7
  auditor --- UC8 & UC9
  ps --- UC10 & UC11 & UC12 & UC14 & UC15
  pm --- UC13 & UC16
  fs --- UC17 & UC18 & UC19 & UC20
  fa --- UC21 & UC22 & UC23
  aws --- UC24 & UC25
```

## Access

### UC-01 Sign in

- **Actor:** Signed-in user. **API:** `POST /api/auth/login`
- **Precondition:** an active account with a password set.
- **Main flow:**
  1. Enter an email and password.
  2. The email is looked up by its blind index, and the password is verified.
  3. A session is created, with a random token. Only the token's hash is stored, in `auth.sessions`.
  4. The session cookie is set, and the user goes to the page they asked for, or home.
- **Alternatives:**
  - A wrong email or password gives the same "Invalid email or password" either way.
  - Too many failures in a 15-minute window, from one email or one IP, lock sign-in for 15 minutes (`auth.ratelimiter`), which returns 429.
- **Postcondition:** a server flow is opened and the sign-in is audited.

### UC-02 Accept an invite

- **Actor:** Invitee. **API:** `GET` and `POST /api/auth/invite/[token]`
- **Precondition:** an invite link that is unused and less than 48 hours old.
- **Main flow:**
  1. Open the link. The page shows the email, the expiry and the password rules.
  2. Enter a name and a password twice.
  3. The password is hashed, the invite is marked used, and the user is signed in.
- **Alternatives:**
  - An expired, used or replaced link returns 410: "This invite link can't be used".
  - If the server can't be reached, the page says so and offers Try again.
  - Too many attempts return 429.
- **Postcondition:** the invite page sends no referrer, so the token can't leak through links.

### UC-03 Sign out

- **Actor:** Signed-in user. **API:** `POST /api/auth/logout`
- **Main flow:** pending clickstream events are flushed, the session is deleted, background tasks are cleared, and the user goes back to the sign-in page.
- **Alternative:** if signing out fails, the sidebar says so, and the button can be pressed again.

### UC-04 Invite a user

- **Actor:** Administrator (`users.create`, and `users.edit.permissions` to give direct grants). **API:** `POST /api/users`, `POST /api/users/invite`, `POST /api/users/[id]/invite`
- **Main flow:**
  1. Enter an email, an optional name, roles and direct permissions.
  2. A pending user is created. The email is envelope-encrypted, with a blind index for lookups.
  3. An invite link valid for 48 hours is shown to send to the person.
- **Rules:**
  - Only roles ranked below your own can be assigned.
  - Only permissions you hold yourself can be granted.
  - Re-inviting a pending user expires their old link and issues a new one.

### UC-05 Edit or remove a user

- **Actor:** Administrator. **API:** `GET`, `PATCH` and `DELETE /api/users/[id]`
- **Main flow:** change the name (`users.edit.name`), active state (`users.edit.status`), or roles and direct grants (`users.edit.permissions`), or delete the user (`users.delete`).
- **Rules:**
  - You can only act on users ranked below you, though you can rename yourself.
  - Email addresses can't be changed.
  - The last Administrator can't be demoted, deactivated or deleted (409).
  - A user referenced by other records can only be deactivated.

### UC-06 Manage roles

- **Actor:** Administrator. **API:** `GET` and `POST /api/roles`, `GET`, `PATCH` and `DELETE /api/roles/[id]`
- **Main flow:** creating a role with a name, description, priority and permissions, editing any of those fields, or deleting the role.
- **Rules:**
  - Each field needs its own `roles.edit.<field>` node.
  - New roles must rank below your own.
  - Some active user must always hold the top priority.

### UC-07 Manage permission nodes

- **Actor:** Administrator (`permissions.read`, `permissions.write`). **API:** `GET` and `POST /api/permissions`, `GET`, `PUT` and `DELETE /api/permissions/[id]`
- **Main flow:** register, rename, describe or delete a dotted permission node.
- **Rules:** you can only rename or delete nodes you hold yourself. The app's own nodes are registered on startup.

## Observability

### UC-08 Browse audit logs and flows

- **Actor:** Auditor (`observatory.audit_logs`). **Pages:** `/admin/audit-logs`, `/admin/audit-logs/flows/[id]`
- **Main flow:**
  1. Search the append-only audit log, and filter it by outcome, category and time range, newest or oldest first.
  2. Open a flow to see every audited step in order, with readable names for orders, runs, receipts and users.
  3. With `observatory.clickstream`, the flow page also shows the clicks recorded inside it.
- **Rule:** audit rows can't be updated, deleted or truncated. A database trigger rejects it.

### UC-09 Browse clickstream sessions

- **Actor:** Auditor (`observatory.clickstream`). **Pages:** `/admin/clickstream`, `/admin/clickstream/[sessionId]`. **Collection API:** `POST /api/clickstream`
- **Main flow:** list sessions, then open a timeline of page views, clicks and dialog flows.
- **Collection:** the browser sends batches of up to 100 events (64 KB at most). Client flows open and close from `FLOW_START` and `FLOW_END` events.

## Exception Reports (9c)

### UC-10 Upload order documents

- **Actor:** Purchasing reviewer (`reports.review`). **API:** `POST /api/reports/uploads`, `POST` and `GET /api/reports/uploads/[id]/read`, `GET /api/reports/uploads/progress`, `POST /api/reports/submissions`
- **Precondition:** the re-order spreadsheet, the PO and/or the supplier's Sales Contract, up to 8 MB each.
- **Main flow:**
  1. Choose the files and their kinds (REORDER, PO, SC).
  2. Each file's first bytes are checked, then the file is stored in S3 under a role session scoped to that upload.
  3. Spreadsheets are read in the app. PDFs and images are sent to Textract.
  4. The background task bar shows reading progress, even after leaving the page or reloading.
  5. When every upload is read, they're saved under the PO number as new document revisions, and the order is checked (UC-11).
- **Alternatives:**
  - An unsupported or corrupt file is refused with a reason.
  - `.xls`, `.eml` and `.msg` files are refused, with the format to use instead.
  - An unreadable document, or a PO number that conflicts across documents, stops the save with an explanation.
  - Sending the save again returns the saved result instead of saving twice.

### UC-11 Review an exception report

- **Actor:** Purchasing reviewer or approver (`reports.read`). **Pages:** `/admin/exception-reports`, `/admin/exception-reports/[poNumber]`
- **Main flow:**
  1. Find the order by PO number or status.
  2. See the tally of PO, SC and re-order lines, and the exceptions:
     - **Blocking:** price, quantity, currency or shipment month mismatches, and missing or extra items.
     - **Information:** re-order differences, items requested but not on the PO, and the variation clause.
  3. Optionally switch to exceptions only, and look through the order's revision history.
- **Postcondition:** the order's status is `AWAITING_SC`, `EXCEPTIONS`, `CLEARED` or `SENT_TO_ERP`.

### UC-12 Correct a value that was read

- **Actor:** Purchasing reviewer (`reports.review`). **API:** `PATCH /api/reports/lines/[id]`
- **Trigger:** a quantity or unit price marked as doubtful (low confidence, unreadable, or not adding up).
- **Main flow:** enter the number as written on the document. It's saved, audited, and the order is checked again.
- **Alternatives:**
  - The document was replaced by a newer revision, the order was sent to the ERP, or someone changed the order meanwhile: each returns 409, asking the user to reload.

### UC-13 Accept or reopen an exception

- **Actor:** Purchasing approver (`reports.approve`). **API:** `PATCH /api/reports/exceptions/[id]`
- **Main flow:** accept with a reason of up to 500 characters (with quick reasons offered), or reopen. The order clears once no blocking exception is open.
- **Alternatives:** a newer check replaced the exception, the order was already sent to the ERP, or the exception is already in that state: each returns 409.
- **Rule:** an acceptance carries over to a re-check only for the same difference on the same item.

### UC-14 Compare documents side by side

- **Actor:** Purchasing reviewer or approver. **Page:** `/admin/exception-reports/[poNumber]/documents`. **API:** `GET /api/reports/uploads/[id]/file`
- **Main flow:** the PO and SC pages are drawn next to each other from 5-minute S3 links, with numbered bands on paired items and links to their exceptions.
- **Alternative:** a page that can't be drawn offers Try again, or opening the file.

### UC-15 Email the supplier

- **Actor:** Purchasing reviewer. **Page:** the order page.
- **Main flow:** a drafted email listing the open exceptions opens in the user's mail client, to confirm or correct the Sales Contract.

### UC-16 Send a cleared order to the ERP

- **Actor:** Purchasing approver (`reports.approve`). **API:** `POST /api/reports/orders/[id]/erp`
- **Precondition:** the order is `CLEARED`.
- **Main flow:** the order is marked `SENT_TO_ERP` and audited. After that, the order can't be corrected or decided on.
- **Note:** this is a stub until an ERP integration exists.

## Expense Claims (9e)

### UC-17 Start a claim run

- **Actor:** Finance reviewer (`claims.review`). **Page:** `/admin/expense-claims/new`. **API:** `POST /api/claims/runs`, `POST` and `GET /api/claims/runs/[id]/receipts`
- **Main flow:**
  1. Add the InfoTech Claim Group Detail Report (`.xlsx` or `.csv`) and the receipts (PDF, PNG or JPG).
  2. Columns are found by their header names, and every row is validated.
  3. Receipts are paired to rows:
     - by attachment name, when it's unique on both sides
     - else, try to pair by the claim ref in the file name, using date and item as evidence
     - Remaining ties are left for the user
  4. Confirm the pairs. The run is created as "Run #N", and the receipts are uploaded.
- **Alternatives:**
  - Rows whose amount or GST can't be read are listed, and the run isn't created (422).
  - Duplicate file names in one selection are left out, with a warning.
  - **Failed uploads:** the form offers Retry failed uploads or Check without them. After a reload, retrying asks for those files again.

### UC-18 Read receipts

- **Actor:** Finance reviewer (`claims.review`). **API:** `POST` and `GET /api/claims/receipts/[id]/read`, `GET /api/claims/runs/[id]/progress`
- **Main flow:**
  1. A PDF with a text layer is read free in the browser, and the server re-checks the text.
  2. Otherwise, or if the free reading has no total or only a guessed one, a Textract expense job starts.
  3. Total, date, currency, vendor, GST amount, rate and GST number are extracted, each with a confidence.
- **Alternatives:**
  - Over the monthly paid reading limit, the job is refused (409, `CAP_REACHED`), and the values are entered by hand.
  - A file Textract can't read returns 422.
  - A closed run returns 409.

### UC-19 Check a run

- **Actor:** Finance reviewer (`claims.review`). **API:** `POST /api/claims/runs/[id]/check`
- **Main flow:** every claim row is checked against its receipt:
  - missing receipts or rows, and unreadable file names
  - a staff ID mismatch, and a date mismatch
  - an amount over or under the receipt
  - a foreign receipt not converted, or outside the exchange-rate tolerance at the ECB rate
  - GST that's not applicable, missing, the wrong amount or the wrong rate, or claimed without a GST number
  - duplicate receipts across runs

  Flags are blocking, warning or info. Earlier decisions carry over when the same flag returns on the same row and receipt.

- **Postcondition:** the run is `NEEDS_REVIEW`, or `CLEARED` when no blocking or warning flag is open.
- **Alternative:** the run changed while it was being checked, so the check is refused (409) and can be run again.

### UC-20 Correct a receipt value

- **Actor:** Finance reviewer (`claims.review`). **API:** `POST /api/claims/runs/[id]/check` (with `corrections`)
- **Main flow:** a doubtful total, date, currency or GST value is corrected on its flag. The correction is kept beside the original reading, audited, and the run is checked again.

### UC-21 Accept, ignore or revert a flag

- **Actor:** Finance approver (`claims.approve`). **API:** `PATCH /api/claims/flags/[id]`
- **Main flow:** accept or ignore with a reason of up to 500 characters, or revert to open. The run's status is recalculated.
- **Alternatives:** the run is closed, a newer check replaced the flag, or someone else changed the flag first: each returns 409, and the page offers Reload.

### UC-22 Close a run

- **Actor:** Finance approver (`claims.approve`). **API:** `POST /api/claims/runs/[id]/close`
- **Precondition:** the run is `CLEARED`.
- **Main flow:** the run becomes `CLOSED` and read-only, and this is audited.
- **Alternative:** the run isn't cleared, or gained open flags meanwhile (409).

### UC-23 Manage GST rules and settings

- **Actor:** Finance approver (`claims.approve`). **Page:** `/admin/expense-claims/gst-rules`. **API:** `POST /api/claims/gst-rules`, `PATCH` and `DELETE /api/claims/gst-rules/[id]`, `PATCH /api/claims/settings`
- **Main flow:**
  1. Set a GST treatment (standard, zero-rated, exempt, out of scope or partly taxable) for a claim code and/or a vendor pattern. A vendor rule beats a claim-code rule.
  2. Change the exchange-rate tolerance (0–20%) or the monthly paid reading limit (US$0–1,000).
- **Alternative:** a rule for the same claim code and vendor already exists (409).

## System

### UC-24 Collect a finished Textract job

- **Actor:** AWS (SNS). **API:** `POST /api/reports/events`
- **Main flow:**
  1. Textract publishes to SNS when a job finishes, and SNS posts to the webhook.
  2. The SNS signature and topic are verified.
  3. The upload or receipt reading that job belongs to is saved once, with its run totals and audit entry.
- **Alternatives:**
  - A temporary failure returns 502 so SNS retries.
  - If no notification arrives, the progress endpoints collect the job once it's overdue.
  - A result from an older job is ignored.

### UC-25 Alert on key use outside the app

- **Actor:** AWS (EventBridge). **API:** `POST /api/reports/events` (with the shared secret header)
- **Main flow:** a CloudTrail KMS event for the document bucket arrives. If it doesn't come from one of the app roles' sessions with a known audit flow, it's logged once as `KMS_KEY_USED_OUTSIDE_APP`, with the upload or receipt it touched.
