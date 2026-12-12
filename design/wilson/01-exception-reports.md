# Plan 01: Exception Reports (9c)

Shipped in PR #25 (`feat(reports): add exception reports workflow, async Textract/S3 processing, and background task tracking`), with a follow-up fix in PR #29.

## Goal

Purchasing checks every order by hand. A buyer works out what to order in the re-order spreadsheet, raises a Purchase Order (PO), and the supplier replies by email with a Sales Contract (SC). Every quantity, price, currency and shipment date has to agree before the order can go into the ERP. When something differs, the buyer contacts the supplier.

The portal should take those three documents, read them, and produce an exception report: what agrees, what doesn't, and who accepted each difference and why. A clean order can then be sent to the ERP.

## What the client told us

The brief and the client Q&A set the rules. These came out of a client meeting and the written answers, not assumptions:

- **Any mismatch counts.** No tolerances by default.
- **The latest approved PO revision is the source of truth.** The client didn't say how to identify it, so the portal tracks PO revisions itself.
- **It's a three-way check.** Staff want the re-order spreadsheet, the PO and the SC to tally.
- **Deviations need Purchasing approval**, with a recorded reason.
- **Standard clauses aren't exceptions.** Payment terms, CIF, packing and detention raise nothing. The ±10% quantity variation clause is shown as information only.
- **The seller can differ from the PO supplier.** Some suppliers sell through a head office or sister company, so a different seller name is not an exception.
- **Sample documents:** the supplier's SC is a slanted printer scan with no text layer, while the PO is exported from Word. Reading scans is therefore in scope.

## Decisions

1. **What's compared.**
   - **PO against SC (blocking):** currency, shipment month, and for each item its quantity and unit price. Items on one document but not the other are raised as missing or extra.
   - **Re-order against PO (information only):** items requested but not ordered, and quantity differences. Buyers often round up to a supplier's minimum order quantity, so these don't block the order.
2. **Matching items without stock codes.** The SC has no stock codes, so lines are matched on grade name, GSM and size in millimetres. Suppliers name grades their own way, so generic words such as COATED, ART or BOARD don't count towards a match. Aliases a buyer confirms are saved in `reports.item_aliases`. Matching runs in passes, strongest evidence first, and a weak pass only pairs a line when exactly one candidate fits.
3. **The reader must not see the PO while reading the SC.** If it did, it could echo PO values into the SC and hide a real mismatch. Each document is read on its own, and the comparison happens afterwards in a pure function.
4. **The check is a pure engine.** `modules/engine.js` takes the three documents and returns exceptions and line pairings, with no database or network access. That makes it testable with plain Node scripts and keeps it identical between the first check and every re-check.
5. **Accepted differences survive a re-check.** A re-check after a new SC revision keeps an earlier acceptance only if it's the same difference on the same item, with the same expected and actual values. An information flag can never carry its acceptance onto a blocking one.
6. **Document revisions.** Each upload of a kind becomes a new revision. The old one is kept with `superseded_at` set, so the history of an order shows every PO and SC it went through.
7. **Order status** moves through `AWAITING_SC`, `EXCEPTIONS`, `CLEARED` and `SENT_TO_ERP`. The ERP step is a stub until an ERP integration exists.

## AWS pipeline

The SC is a scanned image, so it needs OCR. AWS Textract was chosen for table extraction, with these decisions made together:

- **Storage.** Files go to a private S3 bucket under `documents/{uploadId}/`, encrypted with SSE-KMS using the AWS-managed `aws/s3` key. A customer managed key was considered and dropped: it gives control over the key's lifecycle, not access to the key material, which wasn't needed.
- **No standing AWS credentials in the app.** Every AWS call runs in a short-lived role session scoped to that one upload's prefix. The session name is the audit flow ID, so CloudTrail entries join straight to the portal's audit log. Portal users never authenticate to AWS. A broker identity can only assume the app role, which works on any host, not just Vercel.
- **Asynchronous reading.** Textract `StartDocumentAnalysis` (TABLES) runs in the background. When it finishes, Textract publishes to SNS, which posts to `/api/reports/events`. The endpoint verifies the SNS signature and topic before trusting the message, and collects the result even if no browser is open. If a notification is overdue, the progress endpoint asks Textract directly, so a lost notification can't strand a job.
- **Saving a result exactly once.** `collectReading` saves the reading and its audit entry in one transaction, guarded so the webhook and a poll can't both save the same job.
- **Key-use alerts.** CloudTrail management events go to an EventBridge rule that posts any use of the KMS key to the portal. If a key use doesn't belong to one of the app's own audit flows, it's written to the audit log as `KMS_KEY_USED_OUTSIDE_APP`.
- **Free reading first.** Spreadsheets (`.xlsx`, `.csv`) are read in the app and never sent to Textract. Uploads are checked by their first bytes, not only their extension. Old `.xls`, `.eml` and `.msg` files are turned away with a clear message.

## Steps

1. Schema `reports`: `orders`, `documents`, `document_lines`, `uploads`, `checks`, `exceptions` and `item_aliases`, plus enums for statuses, document kinds and exception types. Permissions `reports.read`, `reports.review` and `reports.approve`.
2. Upload API (`POST /api/reports/uploads`): type check, S3 upload in a scoped session, an `uploads` row and an audit flow.
3. Reader (`modules/reading.js`):
   - Textract blocks become lines and tables. Column roles (quantity, price, description) are found from header text.
   - Grade, GSM and size are parsed from descriptions, in millimetres or inches.
   - Header details: reference, seller, currency, shipment month and the variation clause.
   - Each value gets a confidence score, so doubtful values can be confirmed by hand.
4. Read API (`POST/GET /api/reports/uploads/[id]/read`), the SNS webhook, and `GET /api/reports/uploads/progress` for batches.
5. Submission (`POST /api/reports/submissions`): readings become documents and lines under the PO number, with new revisions superseding old ones. Then the order is checked.
6. Engine and check writes (`modules/engine.js`, `modules/check.js`).
7. Exception decisions (`PATCH /api/reports/exceptions/[id]`): accept with a reason, with quick reasons such as "Supplier confirmed the figures by email", or reopen. The order clears once no blocking exception is open.
8. Pages:
   - The order list, with search and status filters.
   - The upload flow.
   - The order page, with the tally of lines, exceptions, history and actions: email the supplier (a drafted email listing the differences), and send to ERP.
9. Background task bar (`src/components/BackgroundTasks.jsx`): long reads keep showing progress across navigation and reloads. Tasks are saved per user in local storage and polled.
10. Audit log and clickstream: readable names for orders, exceptions and uploads in the existing observability pages.

## Follow-up: PR #29

The real re-order spreadsheet labels its quantity column "To Buy", not "Quantity". Column detection now accepts heading variations ("To Buy", "Qty"), joins split description columns, and cleans Excel's escaped control characters.

## Verification

- The sample PO and SC pair: the known line 1 quantity difference is raised as a blocking exception.
- Spreadsheet, PDF and image uploads through the whole path: S3, Textract, then collection by SNS or a poll.
- CloudTrail checked on staging: each KMS use for an upload, download or Textract read shows the app role, with the audit flow ID as the session name.
- CodeRabbit review on PR #25, with comments fixed before merging.
