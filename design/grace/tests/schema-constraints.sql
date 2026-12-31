-- Run only against a development database with the 9B schema installed.
BEGIN;
DO $$
DECLARE
    doc_id UUID;
    rejected BOOLEAN;
BEGIN
    INSERT INTO delivery_extraction.documents (file_name, content_type, size_bytes, storage_key, content_sha256)
    VALUES ('synthetic-test.txt', 'text/plain', 1, 'test/' || gen_random_uuid(), repeat('a', 64))
    RETURNING id INTO doc_id;

    IF NOT EXISTS (SELECT 1 FROM delivery_extraction.documents WHERE id = doc_id AND delivery_address IS NULL AND pallet_quantity IS NULL AND is_sd IS NULL) THEN
        RAISE EXCEPTION 'Missing fields must remain unknown';
    END IF;

    INSERT INTO delivery_extraction.extraction_attempts (document_id, attempt_no, method)
    VALUES (doc_id, 1, 'PRONTO_TEXT');

    rejected := FALSE;
    BEGIN
        INSERT INTO delivery_extraction.extraction_attempts (document_id, attempt_no, method)
        VALUES (doc_id, 2, 'PRONTO_TEXT');
    EXCEPTION WHEN unique_violation THEN
        rejected := TRUE;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'Parallel extraction was allowed'; END IF;

    UPDATE delivery_extraction.extraction_attempts
    SET status = 'FAILED', finished_at = CURRENT_TIMESTAMP, error_code = 'TEST_FAILURE'
    WHERE document_id = doc_id AND attempt_no = 1;
    INSERT INTO delivery_extraction.extraction_attempts (document_id, attempt_no, method)
    VALUES (doc_id, 2, 'MANUAL');

    rejected := FALSE;
    BEGIN
        INSERT INTO delivery_extraction.document_lines (document_id, line_no, supplied_quantity)
        VALUES (doc_id, 1, -1);
    EXCEPTION WHEN check_violation THEN
        rejected := TRUE;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'Negative quantity was accepted'; END IF;

    rejected := FALSE;
    BEGIN
        UPDATE delivery_extraction.documents SET status = 'EXTRACTION_REVIEWED' WHERE id = doc_id;
    EXCEPTION WHEN check_violation THEN
        rejected := TRUE;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'Reviewed status without timestamp was accepted'; END IF;

    RAISE NOTICE '9B schema constraint checks passed';
END $$;
ROLLBACK;
