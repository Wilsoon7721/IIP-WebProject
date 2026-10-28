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

CREATE TYPE reports.po_status AS ENUM ('AWAITING_SC', 'EXCEPTIONS_FLAGGED', 'APPROVED_ERP_SYNCED');
CREATE TYPE reports.exception_type AS ENUM ('PRICE_MISMATCH', 'QTY_MISMATCH', 'DATE_MISMATCH', 'MISSING_ITEM', 'EXTRA_ITEM');
CREATE TYPE reports.exception_severity AS ENUM ('AUTO_APPROVED', 'REQUIRES_REVIEW');
CREATE TYPE reports.exception_status AS ENUM ('PENDING', 'OVERRIDDEN', 'REVISED_BY_SUPPLIER');

CREATE TABLE reports.purchase_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_number VARCHAR(100) UNIQUE NOT NULL,
    supplier_name VARCHAR(255) NOT NULL,
    status reports.po_status DEFAULT 'AWAITING_SC',
    created_by UUID REFERENCES auth.users(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reports.po_line_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES reports.purchase_orders(id) ON DELETE CASCADE,
    product_code VARCHAR(100) NOT NULL,
    description TEXT,
    expected_qty INTEGER NOT NULL,
    expected_price DECIMAL(12, 2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'SGD',
    expected_delivery_date DATE
);

CREATE TABLE reports.supplier_confirmations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES reports.purchase_orders(id) ON DELETE CASCADE,
    sc_reference VARCHAR(100) NOT NULL,
    encrypted_raw_payload TEXT,
    -- encrypted raw data like JSON?
    encrypted_dek VARCHAR(255),
    received_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reports.sc_line_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sc_id UUID REFERENCES reports.supplier_confirmations(id) ON DELETE CASCADE,
    product_code VARCHAR(100) NOT NULL,
    description TEXT,
    confirmed_qty INTEGER NOT NULL,
    confirmed_price DECIMAL(12, 2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'SGD',
    confirmed_delivery_date DATE
);

CREATE TABLE reports.exceptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES reports.purchase_orders(id) ON DELETE CASCADE,
    po_line_item_id UUID REFERENCES reports.po_line_items(id) ON DELETE CASCADE,
    -- Can be NULL if it's an EXTRA_ITEM
    sc_line_item_id UUID REFERENCES reports.sc_line_items(id) ON DELETE CASCADE,
    -- Can be NULL if it's a MISSING_ITEM
    error_type reports.exception_type NOT NULL,
    severity reports.exception_severity NOT NULL,
    status reports.exception_status DEFAULT 'PENDING',
    resolved_by UUID REFERENCES auth.users(id),
    resolved_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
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
CREATE INDEX idx_po_line_items_po_id ON reports.po_line_items(po_id);
CREATE INDEX idx_supplier_confirmations_po_id ON reports.supplier_confirmations(po_id);
CREATE INDEX idx_sc_line_items_sc_id ON reports.sc_line_items(sc_id);
CREATE INDEX idx_po_line_items_product_code ON reports.po_line_items(product_code);
CREATE INDEX idx_sc_line_items_product_code ON reports.sc_line_items(product_code);
CREATE INDEX idx_exceptions_po_status ON reports.exceptions(po_id, status);

--- Permissions

INSERT INTO auth.permissions (action_name, description) VALUES
    ('users.read', 'View users and their access'),
    ('users.create', 'Invite new users'),
    ('users.edit.name', 'Change a user''s name'),
    ('users.edit.email', 'Change a user''s email address'),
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
    ('permissions.write', 'Register, edit and delete permissions')
ON CONFLICT (action_name) DO NOTHING;