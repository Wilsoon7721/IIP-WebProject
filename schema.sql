--- User & Role Management

CREATE TABLE roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(50) UNIQUE NOT NULL,
    description TEXT
);

CREATE TABLE permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    action_name VARCHAR(100) UNIQUE NOT NULL,
    description TEXT
);

CREATE TABLE role_permissions (
    role_id UUID REFERENCES roles(id) ON DELETE CASCADE,
    permission_id UUID REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL, -- Argon2id hash goes here
    role_id UUID REFERENCES roles(id) ON DELETE RESTRICT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

--- Observability

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL,
    resource_table VARCHAR(50) NOT NULL,
    resource_id UUID NOT NULL,
    diff JSONB -- Stores { "old_price": 50, "new_price": 55 }
);

CREATE TABLE clickstream_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    session_id VARCHAR(255) NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    event_type VARCHAR(50) NOT NULL, -- e.g., 'BUTTON_CLICK', 'PAGE_VIEW'
    target_element VARCHAR(100),
    metadata JSONB
);

--- Exception Reports

CREATE TYPE po_status AS ENUM ('AWAITING_SC', 'EXCEPTIONS_FLAGGED', 'APPROVED_ERP_SYNCED');
CREATE TYPE exception_type AS ENUM ('PRICE_MISMATCH', 'QTY_MISMATCH', 'DATE_MISMATCH', 'MISSING_ITEM', 'EXTRA_ITEM');
CREATE TYPE exception_severity AS ENUM ('AUTO_APPROVED', 'REQUIRES_REVIEW');
CREATE TYPE exception_status AS ENUM ('PENDING', 'OVERRIDDEN_BY_OVOL', 'REVISED_BY_SUPPLIER');

CREATE TABLE purchase_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_number VARCHAR(100) UNIQUE NOT NULL,
    supplier_name VARCHAR(255) NOT NULL,
    status po_status DEFAULT 'AWAITING_SC',
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE po_line_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES purchase_orders(id) ON DELETE CASCADE,
    product_code VARCHAR(100) NOT NULL,
    description TEXT,
    expected_qty INTEGER NOT NULL,
    expected_price DECIMAL(12, 2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'SGD',
    expected_delivery_date DATE
);

CREATE TABLE supplier_confirmations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES purchase_orders(id) ON DELETE CASCADE,
    sc_reference VARCHAR(100) NOT NULL,
    encrypted_raw_payload TEXT, -- This is where your Wasm KEK+DEK encrypted raw JSON goes
    encrypted_dek VARCHAR(255), -- The encrypted DEK for the payload above
    received_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sc_line_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sc_id UUID REFERENCES supplier_confirmations(id) ON DELETE CASCADE,
    product_code VARCHAR(100) NOT NULL,
    description TEXT,
    confirmed_qty INTEGER NOT NULL,
    confirmed_price DECIMAL(12, 2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'SGD',
    confirmed_delivery_date DATE
);

CREATE TABLE exceptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID REFERENCES purchase_orders(id) ON DELETE CASCADE,
    po_line_item_id UUID REFERENCES po_line_items(id) ON DELETE CASCADE, -- Can be NULL if it's an EXTRA_ITEM
    sc_line_item_id UUID REFERENCES sc_line_items(id) ON DELETE CASCADE, -- Can be NULL if it's a MISSING_ITEM
    error_type exception_type NOT NULL,
    severity exception_severity NOT NULL,
    status exception_status DEFAULT 'PENDING',
    resolved_by UUID REFERENCES users(id),
    resolved_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

--- Indexes

-- User & Role Management
CREATE INDEX idx_users_role_id ON users(role_id);
CREATE INDEX idx_role_permissions_role_id ON role_permissions(role_id);
CREATE INDEX idx_role_permissions_permission_id ON role_permissions(permission_id);

-- Observability
CREATE INDEX idx_audit_logs_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX idx_audit_logs_resource ON audit_logs(resource_table, resource_id);
CREATE INDEX idx_audit_logs_user_id ON audit_logs(user_id);

CREATE INDEX idx_clickstream_session ON clickstream_events(session_id);
CREATE INDEX idx_clickstream_timestamp ON clickstream_events(timestamp DESC);

-- Exception Report
CREATE INDEX idx_po_line_items_po_id ON po_line_items(po_id);
CREATE INDEX idx_supplier_confirmations_po_id ON supplier_confirmations(po_id);
CREATE INDEX idx_sc_line_items_sc_id ON sc_line_items(sc_id);

CREATE INDEX idx_po_line_items_product_code ON po_line_items(product_code);
CREATE INDEX idx_sc_line_items_product_code ON sc_line_items(product_code);

CREATE INDEX idx_exceptions_po_status ON exceptions(po_id, status);