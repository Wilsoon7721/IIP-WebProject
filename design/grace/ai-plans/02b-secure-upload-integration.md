# B2B — Secure upload, storage and persistence implementation plan

## Approved scope and limits

Grace's ID20/9B document extraction and verification only. Ends at `EXTRACTION_REVIEWED`. No delivery approval, dispatch, 3PL export, PO checks, or changes to Mashuyr's module.

Follow root README and AGENTS.md: Node >=22.12 (CI Node 24), installed Next.js 16.5.1 App Router, React 19, Tailwind CSS 4, JavaScript and existing shared conventions. Read matching bundled Next docs before route code. Work on Grace_9B_Delivery only, semantic commits/PR title, keep CODEOWNERS accurate, use npm ci and locked dependencies, run lint, typecheck, secret scan, build. Regenerate and verify ER diagram with the official generator whenever schema.sql changes. Never commit .env files, secrets or client samples. Shared paths require maintainer review; do not alter CI, role grants, live databases or AWS settings without team approval.

The 10 MiB per-file limit is already enforced in B2A and the 9B schema. Existing reports/claims endpoints use their own 8 MiB limits; these are not stated as a global limit in README. Confirm deployment request-body and AWS service restrictions before integration. Vercel default 4.5 MB request-body limit makes direct-to-S3 a preferred design; do not increase shared hosting limits or use a paid feature without approval. Use one independently validated file per upload ticket and bounded metadata requests.

## Design-first deliverables

1. Document proposed architecture, staging/permanent S3 object key layout, upload ticket lifecycle, API contracts, duplicate confirmation, failures, concurrency and cleanup.
2. Define application permission matrix using existing delivery.read and delivery.review; no new roles or grants. Design minimal AWS role, prefix isolation, time-limited upload/read authorisation, CORS and encryption requirements, and observability. No live provisioning.
3. Identify shared dependencies and review gates. Scope upload-only AWS sessions to S3, not Textract. The shared awsSection helper currently always emits a non-S3 Allow statement; an empty actions array needs a maintainer-approved correction before reuse for S3-only work. Do not add dummy Textract permissions or copy credentials. Confirm AWS role/key access and any necessary dependency with Wilson.
4. Review whether to add a small upload_sessions table for expiring, uploader-bound, idempotent tickets. If approved, implement DDL and regenerate ER diagram together; apply migration only in an approved development environment.
5. Implement upload initiation and completion, using signed S3 POST with an exact staging key and 1–10 MiB policy (preferred; requires approval of an additional SDK package if not already available). Do not hand-roll AWS signatures. If not approved, revisit hosting and upload method rather than silently reducing the prototype limit.
6. Complete the listing, detail and private file retrieval endpoints. Integrate duplicate warning and confirmation without silently rejecting valid resubmissions. Use existing auth, permission checks, audit helpers and B2A inspectUpload. Validate actual downloaded bytes and compute digest on server before placing immutable validated bytes at permanent key. No client-supplied key, metadata or hash is trusted.
7. Add tests for unauthenticated/unauthorised requests, owner mismatch, ticket expiry and replay, concurrent completion, size/format mismatch, duplicate decisions, S3/database failure recovery, attempts to overwrite final objects, and successful retrieval. Use synthetic fixtures and mocks first. Verify actual sample files and live integration only when permitted.
8. Run repo checks, verify branch diff, report all limitations. No merge or production migration from this plan.

## Acceptance criteria

- Browser sends file bytes to S3, not through the default limited hosting request body; 1–10 MiB enforced both at upload and server validation.
- Authenticated users have the exact required application permissions; an upload ticket is owned by its initiating user and expires.
- Unvalidated bytes never become a registered delivery document. Permanent file matches the server-computed SHA-256.
- An identical-content hash triggers warning with an explicit decision; no unrelated document details are revealed.
- A replay/concurrent completion cannot create multiple rows for the same upload UUID. Retries and failed staging objects have an approved cleanup/reconciliation policy.
- Private URLs are short-lived and restricted to the exact authorised object. No secret credentials, signed URLs, customer data or raw document contents appear in Git or logs.
- Existing modules and shared infrastructure remain intact except explicitly reviewed integration changes.

## Review gate

This commit is the AI plan, not permission to deploy. Architecture and permission specification will follow in a separate docs commit. Repository source and existing app permissions can be checked without AWS or Neon access; no live credentials requested in chat.
