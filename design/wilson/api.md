# API reference

Every route under `src/app/api/` that I own. They are Next.js route handlers, and they take and return JSON unless noted. The matching use cases are in [use-cases.md](use-cases.md), and the tables are in [schema.sql](schema.sql).

## Conventions

- **Authentication:**
  - A session cookie (`ovol_session`) is set by sign-in. Only the SHA-256 hash of its token is stored.
  - The proxy (`src/proxy.js`) answers any non-public API call without a valid session with `401 { "error": "Authentication required" }`.
  - Public routes: `/api/auth/*` and the AWS webhook `/api/reports/events`.
- **CSRF:** state-changing API requests (anything but `GET`, `HEAD` and `OPTIONS`) from another origin are refused with `403 { "error": "Cross-origin request blocked" }`.
- **Permissions:** each route checks a dotted permission node. Without it the answer is `403 { "error": "You do not have permission to do that." }`, and the denial is written to the audit log with outcome `denied`.
- **Errors:** always `{ "error": "<message for the user>" }`, sometimes with a `code` such as `STORAGE_NOT_CONFIGURED` or `CAP_REACHED`.
- **Status codes:**
  - `400` for invalid input
  - `404` for not found (incl. malformed UUIDs)
  - `409` for conflicts, with a message stating what to do
  - `413` for too large
  - `422` for unreadable content
  - `502` for a failed AWS call
  - `503` for AWS storage that isn't configured
- **Audit flows:** clients may send `x-flow-id: <uuid>` to tie a request to the client flow (dialog or page action) that made it. Every change is written to `observatory.audit_logs` under a flow.
- **Concurrency:** writes that depend on what the client last saw lock the row with `SELECT ... FOR UPDATE` and re-check it. If it changed, they answer `409`.

## Auth

| Method | Path                       | Permission | Body                                  | Success                                                |
| ------ | -------------------------- | ---------- | ------------------------------------- | ------------------------------------------------------ |
| POST   | `/api/auth/login`          | Public     | `{ email, password }`                 | `200 { ok: true }`, and sets the session cookie        |
| POST   | `/api/auth/logout`         | Session    | None                                  | `204`, and clears the session                          |
| GET    | `/api/auth/invite/[token]` | Public     | None                                  | `200 { email, name, expires_at, password_min_length }` |
| POST   | `/api/auth/invite/[token]` | Public     | `{ name, password, confirmPassword }` | `200 { ok: true }`, and signs the user in              |

- **Login:**
  - `400` if a field is missing.
  - `401 "Invalid email or password"` for either mistake.
  - `429` after too many failures for the email or the IP in 15 minutes. The lockout lasts 15 minutes.
- **Invite:**
  - `410` when the link is invalid, used, replaced or older than 48 hours.
  - `400` for a missing name, a password that's too short or too long, or passwords that don't match.
  - `429` after too many attempts.

## Users

| Method | Path                     | Permission                                                    | Body                                                      | Success                                               |
| ------ | ------------------------ | ------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| GET    | `/api/users`             | `users.read`                                                  | None                                                      | `200 [user]` with decrypted emails, roles and status  |
| POST   | `/api/users`             | `users.create`                                                | `{ email, roleId? }`                                      | `201 { …user, invite_url, invite_expires_at }`        |
| POST   | `/api/users/invite`      | `users.create` (+ `users.edit.permissions` for direct grants) | `{ email, name?, isActive?, roleIds[], permissionIds[] }` | `201 { user, inviteUrl, expiresAt }`                  |
| GET    | `/api/users/[id]`        | `users.read`, or your own id                                  | None                                                      | `200` profile, email, rank, role and permission ids   |
| PATCH  | `/api/users/[id]`        | Per field: `users.edit.name`, `.status`, `.permissions`       | `{ name?, isActive?, roleIds?, permissionIds? }`          | `200` the updated user                                |
| DELETE | `/api/users/[id]`        | `users.delete`                                                | None                                                      | `204`                                                 |
| POST   | `/api/users/[id]/invite` | `users.create`                                                | None                                                      | `201 { invite_url, invite_expires_at }`, a fresh link |

- **Ranking:** you can only change users ranked below you. Renaming yourself is allowed.
- **Grants:** roles you assign must rank below yours, and permissions you grant must be ones you hold.
- **`400`:** `email` can't be changed, the body has nothing to update, or the ids aren't UUIDs or don't exist.
- **`409`:** removing, deactivating or deleting the last Administrator, or deleting a user other records still point to.

## Roles

| Method | Path              | Permission                     | Body                                                 | Success                                                   |
| ------ | ----------------- | ------------------------------ | ---------------------------------------------------- | --------------------------------------------------------- |
| GET    | `/api/roles`      | `roles.read`                   | None                                                 | `200 [role]`                                              |
| POST   | `/api/roles`      | `roles.create`                 | `{ name, description, priority, permissionIds[] }`   | `201 { …role, permission_ids }`                           |
| GET    | `/api/roles/[id]` | `roles.read`                   | None                                                 | `200` role, permission ids, top priority among the others |
| PATCH  | `/api/roles/[id]` | `roles.edit.<field>` per field | `{ name?, description?, priority?, permissionIds? }` | `200` the updated role                                    |
| DELETE | `/api/roles/[id]` | `roles.delete`                 | None                                                 | `204`                                                     |

- **`400`:** a name over 50 characters, a priority that isn't an integer, or permission ids that don't exist.
- **`409`:** the name is taken or no active user would hold the top priority afterwards, which blocks both the change and the delete.
- **Grants:** new roles must rank below yours, and you can only grant permissions you hold.

## Permissions

| Method | Path                    | Permission                                 | Body                          | Success            |
| ------ | ----------------------- | ------------------------------------------ | ----------------------------- | ------------------ |
| GET    | `/api/permissions`      | `permissions.read`                         | None                          | `200 [permission]` |
| POST   | `/api/permissions`      | `permissions.write`                        | `{ actionName, description }` | `201 permission`   |
| GET    | `/api/permissions/[id]` | `permissions.read`                         | None                          | `200 permission`   |
| PUT    | `/api/permissions/[id]` | `permissions.write`, and you hold the node | `{ actionName, description }` | `200 permission`   |
| DELETE | `/api/permissions/[id]` | `permissions.write`, and you hold the node | None                          | `204`              |

`actionName` must be a lowercase dotted node (`section.action`) of at most 100 characters. A node that's already registered returns `409`.

## Clickstream

| Method | Path               | Permission | Body                                                     | Success |
| ------ | ------------------ | ---------- | -------------------------------------------------------- | ------- |
| POST   | `/api/clickstream` | Session    | `{ events: [{ type, target, flowId?, at, metadata? }] }` | `204`   |

- **Limits:** up to 100 events and 64 KB per batch, otherwise `413`. A batch with no valid events returns `400`.
- **Flows:** `FLOW_START` and `FLOW_END` events open and close client flows.

## Exception Reports

| Method | Path                             | Permission                         | Request                                          | Success                                                                             |
| ------ | -------------------------------- | ---------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| POST   | `/api/reports/uploads`           | `reports.review`                   | multipart: `kind` (REORDER, PO or SC), `file`    | `201 { id, readStatus, reading }`                                                   |
| POST   | `/api/reports/uploads/[id]/read` | `reports.review`                   | None                                             | `202 { id, status: "READING" }`, a Textract job started                             |
| GET    | `/api/reports/uploads/[id]/read` | `reports.review`                   | None                                             | `200 { id, status, pages?, reading? }`                                              |
| GET    | `/api/reports/uploads/progress`  | `reports.review`                   | `?ids=<uuid,…>` (up to 10)                       | `200 { status: "running" \| "done", done, total, … }`, for the task bar             |
| GET    | `/api/reports/uploads/[id]/file` | `reports.read` or `reports.review` | `?format=json` optional                          | `303` to a 5-minute S3 link, or `200 { url, contentType }`                          |
| POST   | `/api/reports/submissions`       | `reports.review`                   | `{ poNumber, uploads: [{ id }] }` (one to three) | `201` or `200 { poNumber, status, checked, blocking, open, info, accepted, lines }` |
| PATCH  | `/api/reports/lines/[id]`        | `reports.review`                   | `{ field: "quantity" \| "unit_price", value }`   | `200 { id, field, value, status, open }`, after re-checking the order               |
| PATCH  | `/api/reports/exceptions/[id]`   | `reports.approve`                  | `{ status: "ACCEPTED" \| "OPEN", note }`         | `200 { id, status }`                                                                |
| POST   | `/api/reports/orders/[id]/erp`   | `reports.approve`                  | None                                             | `200 { id, status: "SENT_TO_ERP" }`                                                 |

- **Uploads:**
  - `.pdf`, `.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.xlsx` and `.csv`, up to 8 MB (`413` over that).
  - The first bytes must match the extension (`400`).
  - `.xls`, `.eml` and `.msg` are accepted, but return a reading error saying which format to use.
- **Submissions:**
  - `400` for an invalid PO number, an unread upload, a PO number on the document that conflicts, or two uploads of one kind.
  - `409` if an upload was already saved.
  - Sending the same save again returns the saved result with `200`.
- **Correcting a line:** `400` unless the value is a number from 0 up to 10⁹. `409` if the document was superseded, the order was sent to the ERP, or the order changed meanwhile.
- **Exceptions:** a note of up to 500 characters is required to accept. `409` if a newer check replaced the exception, the order was already sent, or the exception is already in that state.
- **ERP:** `409` unless the order is `CLEARED`. This is a stub until an ERP integration exists.

## Expense Claims

| Method | Path                             | Permission       | Request                                                                               | Success                                                                  |
| ------ | -------------------------------- | ---------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| POST   | `/api/claims/runs`               | `claims.review`  | multipart: `report` (`.xlsx` or `.csv`)                                               | `201 { id, number, items, missingColumns }`                              |
| POST   | `/api/claims/runs/[id]/receipts` | `claims.review`  | multipart: `file`, and `lines`, `route: "pdf_text"`, `pages` when read in the browser | `201 { id, readStatus, reading }`                                        |
| GET    | `/api/claims/runs/[id]/receipts` | `claims.review`  | None                                                                                  | `200 { …run, items, receipts }`, to pick the form back up after a reload |
| POST   | `/api/claims/receipts/[id]/read` | `claims.review`  | None                                                                                  | `202 { id, status: "READING" }`, an expense job started                  |
| GET    | `/api/claims/receipts/[id]/read` | `claims.review`  | `?bar` for the task bar's format                                                      | `200 { id, status, route?, reading? }`                                   |
| GET    | `/api/claims/runs/[id]/progress` | `claims.review`  | None                                                                                  | `200 { status: "running" \| "done", done, total, detail? }`              |
| GET    | `/api/claims/receipts/[id]/file` | `claims.read`    | `?format=json` optional                                                               | `303` to a 5-minute S3 link, or `200 { url, contentType }`               |
| POST   | `/api/claims/runs/[id]/check`    | `claims.review`  | `{ corrections?: { [receiptId]: { total?, date?, currency?, gst? } } }`               | `200 { status, checked, receipts, blocking, warnings, info, accepted }`  |
| PATCH  | `/api/claims/flags/[id]`         | `claims.approve` | `{ status: "ACCEPTED" \| "IGNORED" \| "OPEN", note }`                                 | `200 { id, status }`                                                     |
| POST   | `/api/claims/runs/[id]/close`    | `claims.approve` | None                                                                                  | `200 { id, status: "CLOSED" }`                                           |
| POST   | `/api/claims/gst-rules`          | `claims.approve` | `{ claimCode?, vendorPattern?, treatment, note? }`                                    | `201 { id }`                                                             |
| PATCH  | `/api/claims/gst-rules/[id]`     | `claims.approve` | Same as POST                                                                          | `200 { id }`                                                             |
| DELETE | `/api/claims/gst-rules/[id]`     | `claims.approve` | None                                                                                  | `200 { id }`                                                             |
| PATCH  | `/api/claims/settings`           | `claims.approve` | `{ key: "fx_tolerance_pct" \| "ocr_monthly_cap_usd", value }`                         | `200 { key, value }`                                                     |

- **Runs:** `422` if the report can't be opened, has no claim reference and amount columns, has no claim rows, or has rows whose amount or GST isn't a number or whose values are too long for their columns. Amounts are capped at 10¹².
- **Receipts:**
  - PDF, PNG or JPG, up to 8 MB.
  - Text lines read in the browser are only kept if they have the expected shape, and the server extracts the values from them again.
  - `409` if the run is closed. If a closed run refuses the receipt, nothing is stored in S3.
- **Paid reads:**
  - `409 CAP_REACHED` when this month's paid reading limit is used up.
  - `422` when Textract can't read the file, `502` when the call fails.
  - `409` if the run is closed.
  - A receipt already reading returns `202` without starting another job.
- **Check:**
  - Exchange rates come from the ECB via Frankfurter, are cached in `claims.fx_rates`, and are looked up in parallel under an 8-second deadline.
  - `409` if the run is closed, or changed while it was being checked.
- **Flags:** a note of up to 500 characters is required to accept or ignore. `409` if the run is closed, a newer check replaced the flag, or someone else changed it first.
- **Close:** `409` unless the run is `CLEARED`, or if it gained open flags meanwhile.
- **GST rules:** `treatment` is one of `STANDARD`, `ZERO_RATED`, `EXEMPT`, `OUT_OF_SCOPE` or `PARTLY`. A claim code or a vendor pattern is required. `409` if a rule for the same pair already exists.
- **Settings:** the tolerance is 0–20%, and the monthly limit is US$0–1,000. Anything else returns `400`.

## AWS webhook

| Method | Path                  | Authentication                                   | Body                 | Success                                       |
| ------ | --------------------- | ------------------------------------------------ | -------------------- | --------------------------------------------- |
| POST   | `/api/reports/events` | SNS: a verified message signature and topic      | SNS notification     | `204`, the job collected or ignored           |
| POST   | `/api/reports/events` | EventBridge: an `x-reports-events-secret` header | CloudTrail KMS event | `201 { alerted: true }` or `204` when ignored |

- **SNS:**
  - Subscription confirmations are handled automatically.
  - A Textract completion is matched to the upload or receipt reading that job and saved once.
  - A temporary failure returns `502` so SNS retries.
- **EventBridge:**
  - A wrong secret returns `401`.
  - A KMS use on the document bucket that doesn't come from an app role session with a known audit flow is logged once as `KMS_KEY_USED_OUTSIDE_APP`.
