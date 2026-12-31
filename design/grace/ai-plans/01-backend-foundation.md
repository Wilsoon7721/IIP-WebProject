# Grace 9B — Backend foundation implementation plan

## Scope

ID20 delivery document extraction and verification, from upload to **Extraction Reviewed**. Mashuyr owns downstream delivery validation; this feature will not confirm dispatch, route deliveries, send data to 3PL, or change another member's module.

## First milestone: database and permissions

- Add a dedicated `delivery_extraction` PostgreSQL schema, leaving existing auth, observatory, reports and claims tables untouched.
- Represent each uploaded delivery document with a UUID, private S3 key, file metadata, processing status and editable structured header. Use a separate product lines table (ordered/supplied/backorder quantities, unit, description, stock code, dimensions and GSM where available).
- Store extraction attempts with a route, status, optional Textract job ID, timestamps and original structured reading/provenance. Keep failed attempts and prevent concurrent active attempts for one document.
- Keep validation issues separate, with field paths, severity, resolution/acknowledgment and source-missing distinction. Record review events and field corrections, preserving original extracted values.
- Allow unknown values to remain null. Never substitute billing address for a missing delivery address. Pallet count is optional. S&D classification remains unknown until evidence or review supports it.
- Record real OCR confidence (0–100) only when returned; no invented scores for text or manual entries. Store source document in private S3; do not commit client samples, secrets or raw sensitive document text.
- Register `delivery.read` and `delivery.review` permissions through the existing permission registry and schema seed. Role assignments will be coordinated with the team.
- Add only Grace's design and future exclusive feature paths to CODEOWNERS; shared files remain subject to review. Do not change other owners.
- Document the data dictionary and handover boundary. No deployment or database migration to a live environment until the team approves.

## Acceptance checks

1. Fresh database schema creates the feature tables alongside existing schemas.
2. File sizes, nonnegative quantities, confidence range, valid statuses and unique line/attempt numbers have constraints.
3. Missing address, optional pallets and uncertain S&D classification can be represented without fabricated values.
4. A document cannot be marked reviewed without a review timestamp; application transaction will additionally enforce no unresolved blocking issues and preserve review provenance.
5. Extraction retries retain earlier attempts; only one running attempt per document.
6. Existing modules and permissions remain unchanged apart from adding the two new permission names.

## Following milestones (separate implementation plans before code)

- Secure upload, retrieval and processing orchestration; confirm S3 role/prefix, maximum upload size and access to `@wilsoon/env` with the team.
- Parse Pronto/TXT/CSV and text PDFs; use Textract for scans/images; validate with the three supplied client samples kept outside Git.
- Verification and manual correction APIs, then the six prototype views, dashboard and queue.
- Test authorization, failure states, retries and review transactions; agree a read-only verified-data contract with Mashuyr. Run lint, typecheck, build and update architecture/ER/API documentation before PR.
