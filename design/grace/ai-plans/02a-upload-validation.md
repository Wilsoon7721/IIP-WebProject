# B2A — Upload validation, source detection and duplicate hashing

## Scope

Grace's 9B extraction module only. Validate one selected file on the server before upload. This milestone does not store files, access AWS/Neon, add API routes or perform extraction; Mashuyr's downstream work remains excluded.

## Implementation

- Add a Node-only utility under `src/app/admin/delivery-documents/modules/upload.js`. Use the existing JavaScript conventions, Node File/Buffer, crypto SHA-256 and no new dependencies.
- Enforce 1–10 MiB (10,485,760 bytes, consistent with the database/prototype), a safe filename no longer than 255 characters, and allow PDF, PNG, JPG/JPEG, TXT, CSV, PRN and PRONTO extensions case-insensitively. Reject path separators/control characters and unsupported extensions. Check size before reading a File.
- Validate actual bytes independently of browser MIME metadata: check PDF header/end marker, PNG signature and basic chunk framing, JPEG SOI/EOI markers, and decode UTF-8 text strictly (BOM permitted; ordinary tabs, LF, CR and form feed allowed). Reject empty/whitespace-only text and binary/control bytes. Check CSV has a plausible comma-separated first record respecting quotes; full CSV/format parsing is B3. These are preliminary format checks, not complete file integrity or malware scanning.
- Detect source types matching the database enum (PDF, IMAGE, TXT, CSV, PRONTO). Recognise a Pronto delivery-order header in a TXT file using delivery-order and DO-number labels; PRN/PRONTO text extensions also suggest PRONTO. Allow explicit source selection only if compatible with detected format; manual PRONTO/TXT selection can disambiguate plain TXT/PRN/PRONTO. PDF text-layer versus scanned detection belongs to B3.
- Return canonical metadata (filename, extension, MIME type, byte size, source type and SHA-256 hex digest), validated bytes and structured safe errors with stable codes and suggested HTTP status. Hash exact original bytes, not filename or normalised text. B2B will search persisted hashes and surface duplicate warnings rather than silently reject legitimate reprocessing.
- Add synthetic Node test fixtures covering allowed formats, invalid signatures, text controls, bad filename, size bounds, source choices, read failure and hash invariance across renamed identical files. No client documents are committed. Add only Grace's new exclusive feature folder to CODEOWNERS.
- Run Node unit tests and repository lint/format checks where tooling is available. The full multipart limit, S3 storage, secure retrieval, duplicate lookup and UI integration are B2B. No live database migration.

## Acceptance

Valid formats produce canonical metadata and a 64-character lowercase SHA-256 hash; invalid files produce stable errors without returning bytes; renamed identical files have identical hashes, changed content changes the hash. Source detection does not fabricate OCR confidence or classify delivery orders as valid. All B2A tests pass.
