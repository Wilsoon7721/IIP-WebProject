# Plan 06: Schema check and design artefacts

## Goal

The design submission needs a database schema and an ER diagram that match the running system. `schema.sql` is the documented schema, but changes had been applied to Neon during development, so it had to be checked against the live database first.

## Steps

1. **Dump the live catalogue** with read-only queries:
   - columns with their types, nullability and defaults from `information_schema.columns`;
   - constraints with `pg_get_constraintdef`, and indexes from `pg_indexes`;
   - enum labels in order, sequences, identity columns, functions, triggers and extensions.
2. **Compare it with `schema.sql`** table by table.
   - **Matched:** all 27 tables and their columns, foreign keys with their `ON DELETE` actions, CHECK and unique constraints, all 34 indexes, the `claims.run_number` sequence, the identity `seq` columns, and the append-only audit-log trigger.
   - **Differences found:**
     - `claims.read_status` had `READING` last in the live database, because it was added later. `schema.sql` was updated to the live order.
     - `claims.read_route` still had `browser_ocr` from the in-browser OCR route that was removed (plan 03). No receipt used it.
   - **Cosmetic and left alone:** the old primary key name on `auth.ratelimiter` (`login_throttle_pkey`) and the column order of `auth.users`.
3. **Remove `browser_ocr`.** Postgres can't drop a value from an enum, so the type was rebuilt in one transaction, after confirming no rows used the value:
   ```sql
   ALTER TYPE claims.read_route RENAME TO read_route_old;
   CREATE TYPE claims.read_route AS ENUM ('pdf_text', 'textract');
   ALTER TABLE claims.receipts ALTER COLUMN read_route TYPE claims.read_route USING read_route::text::claims.read_route;
   DROP TYPE claims.read_route_old;
   ```
   Afterwards the type has two values, and all 16 receipts with a route kept theirs. `schema.sql` matches.
4. **ER diagram.** It's generated from `schema.sql`, so it can't drift from the code:
   ```sh
   npx -p @dbml/cli sql2dbml --postgres schema.sql -o schema.dbml
   ```
   This parses all 27 tables and 57 relationships. The DBML renders in dbdiagram.io, with tables grouped by schema (`auth`, `observatory`, `reports`, `claims`), and exports to PNG or PDF.

## Ideas considered and not built

Three suggestions for extra features were weighed against what already exists:

- **Chain of custody (hashing and encrypting raw readings).** This is mostly in place already. Receipts store a SHA-256 content hash, and `reports.documents` keeps the raw reading envelope-encrypted (`raw_ciphertext`, `raw_encrypted_dek`). The remaining gap is a content hash on `reports.uploads`. A hash in our own database proves a file hasn't changed since we received it. It can't prove the supplier sent it, so it isn't non-repudiation.
- **Confidence circuit breaker.** Already built. Both sections send Textract values below 90% confidence to a person, instead of trusting them. A second opinion from another vendor's vision model was rejected: it sends company documents to another provider and adds cost.
- **Dead-letter queue for completion events.** The app uses SNS, not EventBridge, for Textract completion. The webhook returns an error on failure so SNS retries, and the progress endpoint collects any job whose notification is overdue, so nothing is lost today. An SQS dead-letter queue on the SNS subscription is a reasonable small addition for the risk section of the architecture, pending an AWS change.
