# Grace — 9B delivery extraction and verification

## Scope and ownership

Owner: @Grace-khp. ID20 document upload, extraction, standardisation, validation, human review and recovery. The final state is `EXTRACTION_REVIEWED`, not delivery approval. Mashuyr owns downstream validation and delivery processing.

## Database data dictionary

| Table | Role | Main fields |
| --- | --- | --- |
| `delivery_extraction.documents` | One uploaded document and its current editable header | file name, MIME type, size, SHA-256, private S3 key, source type, status, DO number, customer, delivery address, total weight, weight unit, pallet quantity, delivery remarks, nullable S&D flag, uploader, reviewer and timestamps |
| `document_lines` | Product lines for the document | stable ID, line number, code, description, unit, ordered/supplied/backorder quantity, dimensions in mm, GSM, location and S&D flag |
| `extraction_attempts` | One record per extraction or manual-entry attempt | attempt number, processing method, status, optional Textract ID, audit flow, times, error code/message, optional real confidence, original structured reading and source provenance |
| `issues` | Current and historical extraction validation findings | field path, issue code, severity, source-missing flag, status, attempt number, resolution note, actor and time |
| `review_events` | Traceable user review actions | action, field path, old/new value, actor, audit flow, note and timestamp |

Every table has a UUID primary key. Lines and attempts have document-scoped unique sequence numbers. The upload hash supports duplicate detection; it is not globally unique because deliberate resubmission may be valid. DO number is not assumed globally unique either. One active extraction per document is enforced by a partial unique index.

## Source fields and normalisation

- DO number: text, preserving any leading zeros.
- Customer name and delivery address: distinct source fields; never silently fill delivery address with billing/account address.
- Weight: decimal value and separate unit; no invented unit if the document does not specify one and mapping has not been confirmed.
- Pallet quantity: optional integer; null means unknown, not zero.
- Delivery remarks: original source wording, including delivery instructions.
- S&D: nullable Boolean; null means not established. Classification must be based on product evidence or staff review.
- Product-level quantities are distinct ordered, supplied and backorder values. Do not silently replace missing supplied quantity with ordered quantity.
- Unparseable or negative values are retained in structured extraction evidence, flagged, and represented as null in the normalised record.
- Actual OCR confidence is stored on a 0–100 scale where available; field-specific confidence and source page/coordinates may be stored in provenance. No confidence is fabricated for direct text or manual entry.
- Original files are private S3 objects. Store only necessary structured extraction evidence in the database, not duplicate raw document text. Application endpoints must enforce permissions and avoid logging sensitive values.

## State transitions

`PENDING_EXTRACTION -> PROCESSING -> NEEDS_REVIEW` or `PROCESSING_FAILED`.

A failed document may be retried or manually entered, preserving previous attempts. Review saves corrections without marking the document reviewed. Only authorised staff can mark `EXTRACTION_REVIEWED` after server-side validation and necessary acknowledgment. The review transaction must ensure no unresolved blocking issues, set reviewer/time, and record the review event. If edits after review are allowed later, return to NEEDS_REVIEW and clear the current reviewed timestamp while preserving history.

## Permissions and handover

- `delivery.read`: view documents and extracted results.
- `delivery.review`: upload, start/retry extraction, save corrections, validate and mark reviewed.
- Existing role management assigns permissions; no roles are granted automatically.
- Handover is a read-only verified record identified by document UUID with header, product lines, acknowledgment details and review metadata. The exact API contract must be agreed with Mashuyr. No dispatch, external 3PL export or downstream approval is implemented here.

## Implementation status

Database foundation and permission registration are in source control. Apply the new DDL to a development database only after coordination. Upload APIs, parsers, OCR, review APIs, UI and integration tests are subsequent milestones.

## B2A upload utility

`src/app/admin/delivery-documents/modules/upload.js` provides two server-side entry points:

- `readUpload(file, requestedSource = 'AUTO')` checks a single browser File's size before reading its bytes.
- `inspectUpload(fileName, bytes, requestedSource = 'AUTO')` validates downloaded or already buffered bytes.

Success returns `body` (exact original Buffer), `fileName`, `extension`, `contentType`, `sourceType`, `sizeBytes` and `contentSha256` (lowercase hex). Failure returns `{ error: { code, message, status } }` without the bytes. B2B will translate the safe error into an API response.

| Check | Handling |
| --- | --- |
| Size | 1–10 MiB, inclusive; larger files return 413 |
| Extension and content | PDF, PNG, JPG/JPEG, TXT, CSV, PRN, PRONTO; unrecognised formats return 415 |
| Text | Strict UTF-8, including optional BOM, tabs, CR/LF and form feed; binary, unsupported controls and whitespace-only text are rejected |
| Source | Auto-detection based on format and Pronto delivery-order labels; compatible manual text override allowed |
| Duplicate hashing | Exact-byte SHA-256; filenames and claimed MIME do not affect the hash |

Content checks are preliminary (headers/end markers, PNG framing, CSV first record); full decoding, malware scanning and business-field validation are not performed here. Digital-vs-scanned PDF classification is deferred to B3. Non-UTF-8 legacy text needs explicit encoding support if actual client samples require it.

Run the synthetic unit tests with:

```bash
node --test src/app/admin/delivery-documents/modules/upload.test.js
```

B2A tests passed locally (38 cases); the shared linter/formatter passed for the new JavaScript files using the repository's locked dependencies. B2B must integrate the secure upload/retrieval API and database duplicate lookup; a hash alone does not perform a database lookup or prevent duplicates. No cloud service or live database was accessed.
