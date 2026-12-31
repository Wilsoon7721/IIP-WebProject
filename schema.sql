CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS observatory;
CREATE SCHEMA IF NOT EXISTS reports;
CREATE SCHEMA IF NOT EXISTS claims;

--- User & Role Management

CREATE TABLE auth.roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(50) UNIQUE NOT NULL,
    description TEXT,
    priority INTEGER NOT NULL
);

CREATE TABLE auth.permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    action_name VARCHAR(100) UNIQUE NOT NULL,
    description TEXT
);

CREATE TABLE auth.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255),
    email_blind_index VARCHAR(255) UNIQUE NOT NULL,
    email_ciphertext TEXT NOT NULL,
    email_encrypted_dek VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE auth.user_roles (
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    role_id UUID REFERENCES auth.roles(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE auth.role_permissions (
    role_id UUID REFERENCES auth.roles(id) ON DELETE CASCADE,
    permission_id UUID REFERENCES auth.permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE auth.user_permissions (
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    permission_id UUID REFERENCES auth.permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, permission_id)
);

CREATE TABLE observatory.flows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(100) NOT NULL,
    origin VARCHAR(10) NOT NULL CHECK (origin IN ('server', 'client')),
    user_id UUID,
    parent_flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'succeeded', 'failed', 'abandoned')),
    started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE auth.sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash CHAR(64) UNIQUE NOT NULL,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE TABLE auth.user_invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    token_hash CHAR(64) UNIQUE NOT NULL,
    created_by UUID REFERENCES auth.users(id) ON DELETE
    SET NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
        used_at TIMESTAMP WITH TIME ZONE,
        flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL
);

CREATE TABLE auth.ratelimiter (
    key VARCHAR(100) PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 1,
    window_started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    locked_until TIMESTAMP WITH TIME ZONE,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL
);

--- Observability

-- Not just for auth
CREATE TABLE observatory.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE RESTRICT,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    user_id UUID,
        action VARCHAR(100) NOT NULL,
        outcome VARCHAR(10) NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'failure', 'denied')),
        resource_table VARCHAR(50),
        resource_id UUID,
        diff JSONB -- Stores { "old_price": 50, "new_price": 55 }
);

CREATE FUNCTION observatory.reject_audit_log_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'observatory.audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON observatory.audit_logs FOR EACH ROW EXECUTE FUNCTION observatory.reject_audit_log_change();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON observatory.audit_logs FOR EACH STATEMENT EXECUTE FUNCTION observatory.reject_audit_log_change();

CREATE TABLE observatory.clickstream_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    seq BIGINT GENERATED ALWAYS AS IDENTITY,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    session_id VARCHAR(255) NOT NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE
    SET NULL,
        event_type VARCHAR(50) NOT NULL,
        -- like a BUTTON_CLICK or PAGE_VIEW
        target_element VARCHAR(100),
        metadata JSONB
);

--- Exception Reports

CREATE TYPE reports.order_status AS ENUM ('AWAITING_SC', 'EXCEPTIONS', 'CLEARED', 'SENT_TO_ERP');
CREATE TYPE reports.document_kind AS ENUM ('REORDER', 'PO', 'SC');
CREATE TYPE reports.exception_type AS ENUM ('PRICE_MISMATCH', 'QTY_MISMATCH', 'CURRENCY_MISMATCH', 'DATE_MISMATCH', 'MISSING_ITEM', 'EXTRA_ITEM', 'REORDER_QTY_DIFF', 'NOT_ON_PO', 'VARIATION_CLAUSE');
CREATE TYPE reports.exception_severity AS ENUM ('BLOCKING', 'INFO');
CREATE TYPE reports.exception_status AS ENUM ('OPEN', 'ACCEPTED', 'RESOLVED');
CREATE TYPE reports.read_status AS ENUM ('PENDING', 'READING', 'READ', 'FAILED', 'NOT_NEEDED');

CREATE TABLE reports.orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_number VARCHAR(100) UNIQUE NOT NULL,
    supplier_code VARCHAR(50),
    supplier_name VARCHAR(255) NOT NULL,
    status reports.order_status NOT NULL DEFAULT 'AWAITING_SC',
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reports.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES reports.orders(id) ON DELETE CASCADE,
    kind reports.document_kind NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    reference VARCHAR(100),
    issued_on DATE,
    seller_name VARCHAR(255),
    currency VARCHAR(3),
    shipment_text VARCHAR(255),
    shipment_month DATE,
    variation_text TEXT,
    notes TEXT,
    file_name VARCHAR(255),
    raw_ciphertext TEXT,
    raw_encrypted_dek VARCHAR(255),
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    superseded_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (order_id, kind, revision)
);

CREATE TABLE reports.document_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES reports.documents(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    description TEXT NOT NULL,
    stock_code VARCHAR(100),
    grade VARCHAR(255),
    gsm NUMERIC(6, 1),
    width_mm NUMERIC(8, 1),
    length_mm NUMERIC(8, 1),
    quantity NUMERIC(12, 3),
    unit VARCHAR(20),
    unit_price NUMERIC(14, 4),
    currency VARCHAR(3),
    matched_line_id UUID REFERENCES reports.document_lines(id) ON DELETE SET NULL,
    UNIQUE (document_id, line_no)
);

CREATE TABLE reports.item_aliases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alias VARCHAR(255) NOT NULL,
    grade VARCHAR(255) NOT NULL,
    supplier_code VARCHAR(50),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reports.checks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES reports.orders(id) ON DELETE CASCADE,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    reorder_document_id UUID REFERENCES reports.documents(id) ON DELETE SET NULL,
    po_document_id UUID REFERENCES reports.documents(id) ON DELETE SET NULL,
    sc_document_id UUID REFERENCES reports.documents(id) ON DELETE SET NULL,
    run_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ran_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    blocking_count INTEGER NOT NULL DEFAULT 0,
    info_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE reports.exceptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    check_id UUID NOT NULL REFERENCES reports.checks(id) ON DELETE CASCADE,
    order_id UUID NOT NULL REFERENCES reports.orders(id) ON DELETE CASCADE,
    type reports.exception_type NOT NULL,
    severity reports.exception_severity NOT NULL,
    field VARCHAR(50),
    reorder_line_id UUID REFERENCES reports.document_lines(id) ON DELETE SET NULL,
    po_line_id UUID REFERENCES reports.document_lines(id) ON DELETE SET NULL,
    sc_line_id UUID REFERENCES reports.document_lines(id) ON DELETE SET NULL,
    expected TEXT,
    actual TEXT,
    message TEXT NOT NULL,
    status reports.exception_status NOT NULL DEFAULT 'OPEN',
    resolution_note TEXT,
    resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reports.uploads (
    id UUID PRIMARY KEY,
    kind reports.document_kind NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key VARCHAR(255) UNIQUE NOT NULL,
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    upload_flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    read_status reports.read_status NOT NULL DEFAULT 'PENDING',
    read_flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    textract_job_id VARCHAR(64),
    page_count INTEGER,
    read_at TIMESTAMP WITH TIME ZONE,
    has_text BOOLEAN,
    reading JSONB,
    document_id UUID REFERENCES reports.documents(id) ON DELETE SET NULL
);

--- Expense Claims

CREATE TYPE claims.run_status AS ENUM ('READING', 'NEEDS_REVIEW', 'CLEARED', 'CLOSED');
CREATE TYPE claims.read_route AS ENUM ('pdf_text', 'textract');
CREATE TYPE claims.read_status AS ENUM ('PENDING', 'READ', 'FAILED', 'READING');
CREATE TYPE claims.flag_type AS ENUM ('NO_RECEIPT', 'NO_CLAIM_ROW', 'STAFF_MISMATCH', 'DATE_MISMATCH', 'AMOUNT_MISMATCH', 'DUPLICATE_RECEIPT', 'NOT_CONVERTED', 'RATE_OFF', 'GST_NOT_APPLICABLE', 'GST_MISSING', 'GST_AMOUNT_WRONG', 'FILENAME_UNREADABLE', 'NEEDS_REVIEW');
CREATE TYPE claims.flag_severity AS ENUM ('BLOCKING', 'WARNING', 'INFO');
CREATE TYPE claims.flag_status AS ENUM ('OPEN', 'ACCEPTED', 'IGNORED');
CREATE TYPE claims.gst_treatment AS ENUM ('STANDARD', 'ZERO_RATED', 'EXEMPT', 'OUT_OF_SCOPE', 'PARTLY');

CREATE SEQUENCE claims.run_number;

CREATE TABLE claims.runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    number INTEGER UNIQUE NOT NULL DEFAULT nextval('claims.run_number'),
    status claims.run_status NOT NULL DEFAULT 'READING',
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    report_file_name VARCHAR(255) NOT NULL,
    report_storage_key VARCHAR(255),
    claim_count INTEGER NOT NULL DEFAULT 0,
    receipt_count INTEGER NOT NULL DEFAULT 0,
    paid_pages INTEGER NOT NULL DEFAULT 0,
    ocr_cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0,
    started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    checked_at TIMESTAMP WITH TIME ZONE,
    closed_at TIMESTAMP WITH TIME ZONE,
    closed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE claims.claim_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id UUID NOT NULL REFERENCES claims.runs(id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL,
    staff_id VARCHAR(50),
    staff_name VARCHAR(255),
    claim_name VARCHAR(255),
    claim_code VARCHAR(50),
    claim_ref VARCHAR(100),
    receipt_date DATE,
    approval_date DATE,
    amount NUMERIC(14, 2),
    gst_amount NUMERIC(14, 2),
    attachment_name VARCHAR(255),
    UNIQUE (run_id, row_number)
);

CREATE TABLE claims.receipts (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES claims.runs(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key VARCHAR(255) UNIQUE NOT NULL,
    content_hash CHAR(64) NOT NULL,
    claim_ref VARCHAR(100),
    staff_id VARCHAR(50),
    file_date DATE,
    item_name VARCHAR(255),
    read_route claims.read_route,
    read_status claims.read_status NOT NULL DEFAULT 'PENDING',
    reading JSONB,
    corrections JSONB,
    page_count INTEGER,
    ocr_cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0,
    claim_item_id UUID REFERENCES claims.claim_items(id) ON DELETE SET NULL,
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    upload_flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    read_flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    textract_job_id VARCHAR(64),
    read_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE claims.checks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id UUID NOT NULL REFERENCES claims.runs(id) ON DELETE CASCADE,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    run_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ran_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    blocking_count INTEGER NOT NULL DEFAULT 0,
    warning_count INTEGER NOT NULL DEFAULT 0,
    info_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE claims.flags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    check_id UUID NOT NULL REFERENCES claims.checks(id) ON DELETE CASCADE,
    run_id UUID NOT NULL REFERENCES claims.runs(id) ON DELETE CASCADE,
    claim_item_id UUID REFERENCES claims.claim_items(id) ON DELETE SET NULL,
    receipt_id UUID REFERENCES claims.receipts(id) ON DELETE SET NULL,
    claim_ref VARCHAR(100),
    type claims.flag_type NOT NULL,
    severity claims.flag_severity NOT NULL,
    field VARCHAR(50),
    expected TEXT,
    actual TEXT,
    message TEXT NOT NULL,
    status claims.flag_status NOT NULL DEFAULT 'OPEN',
    resolution_note TEXT,
    resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE claims.gst_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_code VARCHAR(50),
    vendor_pattern VARCHAR(255),
    treatment claims.gst_treatment NOT NULL,
    note TEXT,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CHECK (claim_code IS NOT NULL OR vendor_pattern IS NOT NULL)
);

CREATE TABLE claims.settings (
    key VARCHAR(50) PRIMARY KEY,
    value NUMERIC(12, 4) NOT NULL,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE claims.fx_rates (
    rate_date DATE NOT NULL,
    currency CHAR(3) NOT NULL,
    sgd_per_unit NUMERIC(14, 6) NOT NULL,
    source VARCHAR(50) NOT NULL,
    fetched_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (rate_date, currency)
);

--- Indexes

-- User & Role Management
CREATE INDEX idx_user_roles_user_id ON auth.user_roles(user_id);
CREATE INDEX idx_user_roles_role_id ON auth.user_roles(role_id);
CREATE INDEX idx_role_permissions_role_id ON auth.role_permissions(role_id);
CREATE INDEX idx_role_permissions_permission_id ON auth.role_permissions(permission_id);
CREATE INDEX idx_user_permissions_user_id ON auth.user_permissions(user_id);
CREATE INDEX idx_user_permissions_permission_id ON auth.user_permissions(permission_id);
CREATE INDEX idx_sessions_user_id ON auth.sessions(user_id);
CREATE INDEX idx_user_invites_user_id ON auth.user_invites(user_id);

-- Observability
CREATE INDEX idx_audit_logs_timestamp ON observatory.audit_logs(timestamp DESC);
CREATE INDEX idx_audit_logs_resource ON observatory.audit_logs(resource_table, resource_id);
CREATE INDEX idx_audit_logs_user_id ON observatory.audit_logs(user_id);
CREATE INDEX idx_clickstream_session ON observatory.clickstream_events(session_id);
CREATE INDEX idx_clickstream_timestamp ON observatory.clickstream_events(timestamp DESC);
CREATE INDEX idx_audit_logs_flow ON observatory.audit_logs(flow_id, seq);
CREATE INDEX idx_clickstream_flow ON observatory.clickstream_events(flow_id, seq);
CREATE INDEX idx_flows_user_started ON observatory.flows(user_id, started_at DESC);

-- Exception Report
CREATE INDEX idx_orders_status ON reports.orders(status, updated_at DESC);
CREATE INDEX idx_documents_order ON reports.documents(order_id, kind, revision DESC);
CREATE INDEX idx_document_lines_document ON reports.document_lines(document_id, line_no);
CREATE INDEX idx_document_lines_stock_code ON reports.document_lines(stock_code);
CREATE UNIQUE INDEX idx_item_aliases_alias ON reports.item_aliases(lower(alias), COALESCE(supplier_code, ''));
CREATE INDEX idx_checks_order ON reports.checks(order_id, ran_at DESC);
CREATE INDEX idx_exceptions_order_status ON reports.exceptions(order_id, status);
CREATE INDEX idx_exceptions_check ON reports.exceptions(check_id);

-- Expense Claims
CREATE INDEX idx_runs_status ON claims.runs(status, started_at DESC);
CREATE INDEX idx_claim_items_run ON claims.claim_items(run_id, row_number);
CREATE INDEX idx_claim_items_ref ON claims.claim_items(claim_ref);
CREATE INDEX idx_receipts_run ON claims.receipts(run_id);
CREATE INDEX idx_receipts_hash ON claims.receipts(content_hash);
CREATE INDEX idx_claim_checks_run ON claims.checks(run_id, ran_at DESC);
CREATE INDEX idx_flags_run_status ON claims.flags(run_id, status);
CREATE INDEX idx_flags_check ON claims.flags(check_id);
CREATE INDEX idx_flags_claim_ref ON claims.flags(claim_ref);
CREATE UNIQUE INDEX idx_gst_rules_match ON claims.gst_rules(upper(COALESCE(claim_code, '')), lower(COALESCE(vendor_pattern, '')));

--- Permissions

INSERT INTO auth.permissions (action_name, description) VALUES
    ('users.read', 'View users and their access'),
    ('users.create', 'Invite new users'),
    ('users.edit.name', 'Change a user''s name'),
    ('users.edit.status', 'Activate or deactivate users'),
    ('users.edit.permissions', 'Change a user''s roles and direct permissions'),
    ('users.edit.*', 'Every users.edit permission'),
    ('users.delete', 'Delete users'),
    ('roles.read', 'View roles and the permissions they grant'),
    ('roles.create', 'Create roles below your own priority'),
    ('roles.edit.name', 'Rename roles'),
    ('roles.edit.description', 'Change a role''s description'),
    ('roles.edit.priority', 'Change a role''s priority'),
    ('roles.edit.permissions', 'Change the permissions a role grants'),
    ('roles.edit.*', 'Every roles.edit permission'),
    ('roles.delete', 'Delete roles below your own priority'),
    ('permissions.read', 'View registered permissions'),
    ('permissions.write', 'Register, edit and delete permissions'),
    ('reports.read', 'View exception reports and their orders'),
    ('reports.review', 'Upload order documents and run checks'),
    ('reports.approve', 'Accept exceptions and clear orders for the ERP'),
    ('claims.read', 'View expense claim runs, flags and receipts'),
    ('claims.review', 'Start expense claim runs and confirm values read from receipts'),
    ('claims.approve', 'Accept claim flags, close runs and edit GST rules')
ON CONFLICT (action_name) DO NOTHING;

--- Expense Claims defaults (starting points for Finance to review)

INSERT INTO claims.settings (key, value) VALUES ('fx_tolerance_pct', 3), ('ocr_monthly_cap_usd', 10) ON CONFLICT (key) DO NOTHING;
INSERT INTO claims.gst_rules (claim_code, treatment, note) VALUES
    ('AITIK', 'ZERO_RATED', 'International flights are zero-rated, so no GST should be claimed'),
    ('TAXI', 'PARTLY', 'GST may apply to the booking fee but not the fare'),
    ('PUBTPT', 'PARTLY', 'Check whether the operator charged GST')
ON CONFLICT DO NOTHING;

--- Delivery document extraction and verification (9B)

CREATE SCHEMA IF NOT EXISTS delivery_extraction;

CREATE TYPE delivery_extraction.document_status AS ENUM ('PENDING_EXTRACTION', 'PROCESSING', 'NEEDS_REVIEW', 'PROCESSING_FAILED', 'EXTRACTION_REVIEWED');
CREATE TYPE delivery_extraction.source_type AS ENUM ('AUTO', 'PRONTO', 'TXT', 'CSV', 'PDF', 'IMAGE');
CREATE TYPE delivery_extraction.extraction_method AS ENUM ('PRONTO_TEXT', 'CSV', 'PDF_TEXT', 'TEXTRACT', 'MANUAL');
CREATE TYPE delivery_extraction.attempt_status AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE delivery_extraction.issue_severity AS ENUM ('BLOCKING', 'WARNING', 'INFO');
CREATE TYPE delivery_extraction.issue_status AS ENUM ('OPEN', 'RESOLVED', 'ACKNOWLEDGED');

CREATE TABLE delivery_extraction.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_name VARCHAR(255) NOT NULL,
    content_type VARCHAR(100) NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
    storage_key TEXT NOT NULL UNIQUE,
    content_sha256 CHAR(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    source_type delivery_extraction.source_type NOT NULL DEFAULT 'AUTO',
    status delivery_extraction.document_status NOT NULL DEFAULT 'PENDING_EXTRACTION',
    do_number VARCHAR(100),
    customer_name TEXT,
    delivery_address TEXT,
    total_weight NUMERIC(14, 4) CHECK (total_weight >= 0),
    weight_unit VARCHAR(20),
    pallet_quantity INTEGER CHECK (pallet_quantity >= 0),
    delivery_remarks TEXT,
    is_sd BOOLEAN,
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    CHECK ((status = 'EXTRACTION_REVIEWED') = (reviewed_at IS NOT NULL))
);

CREATE TABLE delivery_extraction.document_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES delivery_extraction.documents(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL CHECK (line_no > 0),
    product_code VARCHAR(100),
    description TEXT,
    unit VARCHAR(30),
    ordered_quantity NUMERIC(14, 3) CHECK (ordered_quantity >= 0),
    supplied_quantity NUMERIC(14, 3) CHECK (supplied_quantity >= 0),
    backorder_quantity NUMERIC(14, 3) CHECK (backorder_quantity >= 0),
    width_mm NUMERIC(12, 3) CHECK (width_mm > 0),
    length_mm NUMERIC(12, 3) CHECK (length_mm > 0),
    gsm NUMERIC(10, 3) CHECK (gsm > 0),
    location_code VARCHAR(100),
    is_sd BOOLEAN,
    UNIQUE (document_id, line_no)
);

CREATE TABLE delivery_extraction.extraction_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES delivery_extraction.documents(id) ON DELETE CASCADE,
    attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
    method delivery_extraction.extraction_method NOT NULL,
    status delivery_extraction.attempt_status NOT NULL DEFAULT 'RUNNING',
    textract_job_id VARCHAR(64),
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    started_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ,
    error_code VARCHAR(100),
    error_message TEXT,
    confidence NUMERIC(5, 2) CHECK (confidence BETWEEN 0 AND 100),
    original_reading JSONB CHECK (original_reading IS NULL OR jsonb_typeof(original_reading) = 'object'),
    provenance JSONB CHECK (provenance IS NULL OR jsonb_typeof(provenance) = 'object'),
    UNIQUE (document_id, attempt_no),
    CHECK ((status = 'RUNNING') = (finished_at IS NULL)),
    CHECK (finished_at IS NULL OR finished_at >= started_at),
    CHECK (status <> 'FAILED' OR error_code IS NOT NULL),
    CHECK (method = 'TEXTRACT' OR (textract_job_id IS NULL AND confidence IS NULL))
);

CREATE TABLE delivery_extraction.issues (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES delivery_extraction.documents(id) ON DELETE CASCADE,
    attempt_no INTEGER,
    field_path TEXT NOT NULL,
    code VARCHAR(100) NOT NULL,
    severity delivery_extraction.issue_severity NOT NULL,
    status delivery_extraction.issue_status NOT NULL DEFAULT 'OPEN',
    source_missing BOOLEAN NOT NULL DEFAULT FALSE,
    message TEXT NOT NULL,
    resolution_note TEXT,
    resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (document_id, attempt_no) REFERENCES delivery_extraction.extraction_attempts(document_id, attempt_no) ON DELETE NO ACTION,
    CHECK ((status = 'OPEN') = (resolved_at IS NULL)),
    CHECK (status <> 'ACKNOWLEDGED' OR (source_missing AND severity <> 'BLOCKING' AND NULLIF(btrim(resolution_note), '') IS NOT NULL AND resolution_note IS NOT NULL))
);

CREATE TABLE delivery_extraction.review_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES delivery_extraction.documents(id) ON DELETE RESTRICT,
    actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    flow_id UUID REFERENCES observatory.flows(id) ON DELETE SET NULL,
    action VARCHAR(30) NOT NULL CHECK (action IN ('CORRECT_FIELD', 'ACKNOWLEDGE_MISSING', 'VALIDATE', 'SAVE_DRAFT', 'MARK_REVIEWED', 'MANUAL_ENTRY')),
    field_path TEXT,
    old_value JSONB,
    new_value JSONB,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (action <> 'CORRECT_FIELD' OR field_path IS NOT NULL)
);

CREATE INDEX idx_delivery_documents_status ON delivery_extraction.documents(status, updated_at DESC);
CREATE INDEX idx_delivery_documents_do ON delivery_extraction.documents(do_number);
CREATE INDEX idx_delivery_documents_hash ON delivery_extraction.documents(content_sha256);
CREATE UNIQUE INDEX idx_delivery_attempt_running ON delivery_extraction.extraction_attempts(document_id) WHERE status = 'RUNNING';
CREATE UNIQUE INDEX idx_delivery_textract_job ON delivery_extraction.extraction_attempts(textract_job_id) WHERE textract_job_id IS NOT NULL;
CREATE INDEX idx_delivery_issues_queue ON delivery_extraction.issues(document_id, status, severity);
CREATE INDEX idx_delivery_review_history ON delivery_extraction.review_events(document_id, created_at DESC);

INSERT INTO auth.permissions (action_name, description) VALUES
    ('delivery.read', 'View delivery documents and extraction results'),
    ('delivery.review', 'Upload, extract and review delivery documents')
ON CONFLICT (action_name) DO NOTHING;
