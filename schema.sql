CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS observatory;
CREATE SCHEMA IF NOT EXISTS reports;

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
    ('reports.approve', 'Accept exceptions and clear orders for the ERP')
ON CONFLICT (action_name) DO NOTHING;