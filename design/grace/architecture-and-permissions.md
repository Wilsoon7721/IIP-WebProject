# 9B architecture and permission specification

Status: proposed design, not deployed. Scope: Grace's extraction and review up to `EXTRACTION_REVIEWED` only. See [B2B AI implementation plan](ai-plans/02b-secure-upload-integration.md) and [9B data dictionary](README.md).

## Architecture

Use the existing Next.js App Router, React, Tailwind, Neon SQL, session-based identity, permission and audit helpers. No separate web app, new global state system or alternative authentication.

```mermaid
flowchart TD
  U[Authenticated 9B staff] --> A[Next.js 9B API]
  A --> P[Existing permission and audit helpers]
  A --> T[Upload ticket in Neon]
  A -->|Exact-key short-lived signed POST| U
  U -->|Upload original directly| S[Private S3 staging prefix]
  A -->|Read bounded bytes and inspectUpload| S
  A -->|Duplicate decision and validated bytes| F[Private S3 final prefix]
  A --> D[9B documents and extraction attempts]
  F --> R{Source reader}
  R -->|Pronto text or digital text| X[Local deterministic parser]
  R -->|Scan or image| O[Approved Textract workflow]
  X --> N[Normalise and classify from evidence]
  O --> N
  N --> V[Verification issues and provenance]
  V --> H[Human review queue and side-by-side review]
  H --> E[EXTRACTION_REVIEWED]
```

B2B ends at persisting the validated original and registering the document with `PENDING_EXTRACTION`. B3 onwards connects the readers and verification. No downstream export, dispatch, delivery approval or 3PL automation.

### B2B sequence

1. Client sends JSON metadata (name, claimed size, requested source) to the authenticated initiation endpoint. Validate permission, allowed extension, size, quotas and metadata before opening a ticket. Server assigns UUID and exact staging key, not a client-provided key.
2. Return signed S3 POST form with exact staging key, 1–10 MiB content-length range and short expiry (proposed 5 minutes, no longer than remaining role session). Browser sends bytes directly to S3. Policy must match the actual encryption and bucket settings. Do not put signed fields in logs or persisted client storage.
3. Completion verifies the authenticated owner, valid ticket, and concurrency claim. Read staging bytes with bounded size and time (do not trust a client or S3 content-type claim). Run B2A `inspectUpload`; use exact original Buffer and canonical content type, source type, extension and SHA-256. Enforce 10 MiB independently of transport policy. Reject invalid content without registering a document. The B2A checks are preliminary, not malware or full parser validation.
4. Look up SHA-256 within the authorised 9B scope; duplicate confirmation is explicit and tied to owner/ticket/validated hash. Review-only callers receive a generic duplicate warning without existing document details. Revalidate the staged bytes on confirmation and invalidate confirmation if the hash changes. Hash is not a global unique constraint; deliberate resubmission is valid.
5. Save the exact validated Buffer under a new permanent key (never copy mutable staging content after validation). A conditional create or equivalent reviewed immutable-write mechanism protects against overwrites. Then atomically register the document, record audit and mark the ticket complete. A completed replay returns the same document response, subject to authorisation. A DB failure after storage is reconciled by checking the expected immutable key and digest before retry; never register mismatching bytes.
6. Private retrieval checks `delivery.read` and resolves a registered UUID to its stored final key server-side, then creates a short-lived exact-object read URL (proposed 60 seconds); never expose raw AWS credentials. Audit URL issuance and retain CloudTrail events for actual use. Safe response headers/no-store; use safe filenames and avoid inline rendering of arbitrary text/HTML. The review UI can preview supported sources safely. Staging and failed-orphan retention and cleanup require an agreed lifecycle/reconciliation policy; application role has no DeleteObject permission.

### Proposed API shape

These are design names only; use existing project route conventions after reading installed Next docs, and claim exclusive API folder in CODEOWNERS in the PR creating it.

| Method and path | Permission | Result |
| --- | --- | --- |
| POST /api/delivery-documents/uploads | delivery.review | Ticket ID, signed POST, expiry |
| POST /api/delivery-documents/uploads/[id]/complete | delivery.review + ticket owner | Document ID/status, validation error, or duplicate warning |
| POST /api/delivery-documents/uploads/[id]/confirm-duplicate | delivery.review + ticket owner | Same completion contract, with explicit hash-bound confirmation |
| GET /api/delivery-documents | delivery.read | Paginated metadata and review status |
| GET /api/delivery-documents/[id] | delivery.read | Document header, lines, attempts and issues as authorised |
| GET /api/delivery-documents/[id]/file | delivery.read | Short-lived authorised original-file access |

Use bounded JSON, existing error/auth conventions, and no caching of private user-specific data. 401 unauthenticated, 403 missing permission, generic 404 for inaccessible tickets/documents where appropriate, 409 conflict/duplicate, 410 expired ticket, 413 oversized file, 415 unsupported content, and retryable storage/service failures without secret details. Exact response envelope follows existing routes.

## Application permission matrix

The two nodes are already registered in `src/lib/permission-nodes.js`. Apply existing grant matching and check each API on the server. Hiding a button is not access control. Do not assign roles automatically or alter roles, priorities or global permission logic.

| Action | delivery.read | delivery.review | Additional condition |
| --- | --- | --- | --- |
| Dashboard, queue, document history/results | Required | Not required | Authenticated, authorised scope |
| Original file / side-by-side viewing | Required | Not required | Registered 9B object only |
| Initiate and finish upload | Not required | Required | Ticket ownership on completion |
| Duplicate warning and confirm | Not required | Required | Owner and confirmed digest; no existing-record data without read |
| Start or retry extraction | Not required | Required | Eligible document state |
| Manual entry, update, acknowledge missing data | Not required | Required | Valid state and review audit |
| Confirm extraction reviewed | Not required | Required | Server-side checks, no unresolved blocking issue |
| Dispatch / 3PL export / delivery approval | Out of scope | Out of scope | Mashuyr's responsibilities |

The combined staff review experience needs both permissions. The UI must reflect independently granted nodes; review permission alone does not implicitly grant read.

## AWS permission and infrastructure design

Keep AWS access server-side using the existing STS role-session architecture. Existing reports/claims roles are not 9B roles. Dedicated 9B role/resource policies are proposed, not grants. No wildcard bucket access, no list/delete, no public bucket, no long-lived browser key.

| Capability | Resource | Condition |
| --- | --- | --- |
| Broker assumes dedicated role | Dedicated 9B role ARN | Approved existing broker identity; audit flow session name |
| Signed staging upload | delivery-extraction/staging/{uuid}/original | Exact key, PutObject, short POST expiry and length policy |
| Validate staged original | Same staging object | GetObject, bounded read |
| Persist validated original | delivery-extraction/documents/{uuid}/original.{ext} | PutObject, conditional creation |
| View/reconcile permanent original | Same final object | GetObject, registered document or authorised completion |
| SSE-KMS | Existing approved regional S3 key | Required KMS operations only where applicable; restrict via supported S3 service/key conditions and encryption context |
| OCR | Separate reviewed B3 processing scope | Not part of B2B upload permissions |

Role policy and session policy must both permit necessary actions. Existing `src/lib/aws.js` scopes S3 GetObject/PutObject to a prefix, uses 900-second sessions and inserts an unconditional second statement for extra AWS actions. Empty actions is not a valid S3-only policy; agree shared helper adjustment with Wilson before code. Prefer exact object or UUID-level scope, least privilege per operation where feasible, and separate staging/final sessions; current helper's paired Get/Put permissions are broader than operation-specific permissions. Do not add Textract or iam:PassRole merely to satisfy the helper. Verify KMS permissions and service conditions under the actual SSE-KMS configuration, and CORS restricted to approved deployment origins. All signed form fields are scoped temporary authorisation, not general AWS credentials.

Use the repo's audit flow mechanism and close sessions/flows on success as well as failure. Existing CloudTrail/EventBridge handling recognises reports/claims roles; agree registration of the dedicated 9B role with Wilson so normal 9B use is attributed correctly and unrelated key use still alerts. Never log credentials, signed URLs, customer data, document bytes, or raw OCR text. No AWS resource creation, CORS/lifecycle changes, policy attachment, permission grants or secret sync by this design commit.

## Ticket and reliability decisions

Proposed separate `delivery_extraction.upload_sessions` table: UUID, owner FK consistent with documents, original filename/requested source/declared size, created and expiry timestamps, status, nullable validated digest, nullable resulting document FK, and recoverable completion lease identifier/expiry. Derive keys from server UUID and validated extension; avoid storing signed URLs. Proposed statuses: INITIATED, COMPLETING, DUPLICATE_CONFIRMATION_REQUIRED, COMPLETED, FAILED, EXPIRED. Retryable errors release or time out the lease; stale leases reconcile final object before trying again. Completing the same UUID must never create two document rows. The ticket/registration constraint and transaction design must be verified against the real schema. Reject stale confirmation, enforce a reasonable quota/rate limit agreed with maintainers, and consider simultaneous submissions with identical hash (a database-coordinated check/serialisation strategy, not a global unique hash).

Review the table and retention strategy before migration. If schema changes, update schema.sql and use the official ER generator in the same change. Apply only to an authorised development DB after approval. No live database inspection or modification.

## AI extraction architecture (subsequent milestones)

- B3: source routing. Parse supported Pronto/raw text locally first to avoid needless cloud calls; distinguish usable digital PDF text from scans using a reviewed parser. Images or scanned PDFs go to the existing AWS Textract architectural pattern, subject to sample formats, SDK/service constraints, region, roles and cost review. No external LLM provider or transmission of client documents to an unapproved service.
- B4: normalise header and product data into the existing 9B schema. Preserve source evidence, missing vs zero, units, and unknown classification. S&D classification derives from agreed product evidence; ambiguous items are flagged, not guessed.
- B5: independently verify extraction and record issues, source locations and actual OCR confidence. Use deterministic field and cross-field checks; thresholds are provisional until assessed with authorised examples. No invented confidence for text/manual input.
- B6: failure/retry/manual-entry and review transactions preserve attempts and corrections. Human acknowledgement of absent source data is explicit; unresolved blocking issues prevent extraction reviewed confirmation.
- UI: dashboard/upload, prioritised queue, original versus extracted fields, confidence indicators, correction and history, reviewed confirmation. The AI proposes readings, never approves delivery or changes downstream data.

When proposing the OCR implementation, compare asynchronous Textract against the existing signed SNS notification and polling approach; agree required actions, service roles/topic, callback verification and idempotent persistence separately. Do not grant them in B2B. Avoid billing surprises with local-first processing and bounded page/file limits confirmed for the chosen OCR operation.

## Constraints and acceptance

- README: Node >=22.12 (CI 24), npm ci, semantic PR title, current stack; AGENTS: bundled Next docs before route code, no downgrade, JS style/short comments, locked deps, no secrets, code owners. Preserve current shared config and checks.
- Existing 9B upload ceiling 10 MiB and existing module-specific 8 MiB limits coexist; do not change other modules. Vercel default request body 4.5 MB informs proposed direct-to-S3 transport; confirm actual deployment settings. Signing package @aws-sdk/s3-presigned-post needs shared dependency approval; use approved SDK, do not hand-roll SigV4. If rejected, revisit upload transport rather than silently changing the limit.
- Mock/unit tests before cloud tests: missing permission/owner mismatch, expiry, mismatched bytes and metadata, size limits, duplicate decisions including concurrent hashes, immutable write, DB failure/replay, no secret output, private retrieval.
- Follow repo CI and ER check requirements; document unavailable checks. Never bypass code owner or CI enforcement.

## Approval gates before implementation/deployment

1. Grace reviews architecture and exact B2B API/ticket proposal.
2. Wilson reviews S3-only helper adjustment, dedicated role/prefix, SSE-KMS, CloudTrail integration, allowed CORS origins/retention and SDK dependency.
3. Confirm `@wilsoon/env` access using the existing approved mechanism, no credentials shared in chat; agree permitted development DB and AWS environment. No provisioning until team authorises.
4. Commit schema/ER changes and route code only after applicable design approvals; run synthetic tests, then controlled development integration tests with permission. No main edits or merge, no production data access, no changes to Mashuyr's responsibilities.
