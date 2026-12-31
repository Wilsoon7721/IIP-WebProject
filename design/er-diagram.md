# ER diagram

Generated from `schema.sql` by `npm run er-diagram`. Don't edit it by hand: change `schema.sql`, and the pre-commit hook regenerates this file.

Each schema has its own diagram. Tables from another schema appear with only the columns its foreign keys point at. Types are shortened (no lengths or time zones); `schema.sql` has the exact ones.

## auth

```mermaid
erDiagram
  auth_roles["auth.roles"] {
    uuid id PK
    varchar name UK
    text description
    integer priority
  }
  auth_permissions["auth.permissions"] {
    uuid id PK
    varchar action_name UK
    text description
  }
  auth_users["auth.users"] {
    uuid id PK
    varchar name
    varchar email_blind_index UK
    text email_ciphertext
    varchar email_encrypted_dek
    varchar password_hash
    boolean is_active
    timestamp created_at
  }
  auth_user_roles["auth.user_roles"] {
    uuid user_id PK, FK
    uuid role_id PK, FK
  }
  auth_role_permissions["auth.role_permissions"] {
    uuid role_id PK, FK
    uuid permission_id PK, FK
  }
  auth_user_permissions["auth.user_permissions"] {
    uuid user_id PK, FK
    uuid permission_id PK, FK
  }
  auth_sessions["auth.sessions"] {
    uuid id PK
    char token_hash UK
    uuid user_id FK
    uuid flow_id FK
    timestamp created_at
    timestamp expires_at
  }
  auth_user_invites["auth.user_invites"] {
    uuid id PK
    uuid user_id FK
    char token_hash UK
    uuid created_by FK
    timestamp created_at
    timestamp expires_at
    timestamp used_at
    uuid flow_id FK
  }
  auth_ratelimiter["auth.ratelimiter"] {
    varchar key PK
    integer failures
    timestamp window_started_at
    timestamp locked_until
    uuid flow_id FK
  }
  observatory_flows["observatory.flows"] {
    uuid id PK
  }
  auth_users ||--o{ auth_user_roles : "user_id"
  auth_roles ||--o{ auth_user_roles : "role_id"
  auth_roles ||--o{ auth_role_permissions : "role_id"
  auth_permissions ||--o{ auth_role_permissions : "permission_id"
  auth_users ||--o{ auth_user_permissions : "user_id"
  auth_permissions ||--o{ auth_user_permissions : "permission_id"
  auth_users ||--o{ auth_sessions : "user_id"
  observatory_flows |o--o{ auth_sessions : "flow_id"
  auth_users ||--o{ auth_user_invites : "user_id"
  auth_users |o--o{ auth_user_invites : "created_by"
  observatory_flows |o--o{ auth_user_invites : "flow_id"
  observatory_flows |o--o{ auth_ratelimiter : "flow_id"
```

## observatory

```mermaid
erDiagram
  observatory_flows["observatory.flows"] {
    uuid id PK
    varchar type
    varchar origin
    uuid user_id
    uuid parent_flow_id FK
    varchar status
    timestamp started_at
    timestamp ended_at
  }
  observatory_audit_logs["observatory.audit_logs"] {
    uuid id PK
    bigint seq
    uuid flow_id FK
    timestamp timestamp
    uuid user_id
    varchar action
    varchar outcome
    varchar resource_table
    uuid resource_id
    jsonb diff
  }
  observatory_clickstream_events["observatory.clickstream_events"] {
    uuid id PK
    bigint seq
    uuid flow_id FK
    timestamp timestamp
    varchar session_id
    uuid user_id FK
    varchar event_type
    varchar target_element
    jsonb metadata
  }
  auth_users["auth.users"] {
    uuid id PK
  }
  observatory_flows |o--o{ observatory_flows : "parent_flow_id"
  observatory_flows |o--o{ observatory_audit_logs : "flow_id"
  observatory_flows |o--o{ observatory_clickstream_events : "flow_id"
  auth_users |o--o{ observatory_clickstream_events : "user_id"
```

## reports

```mermaid
erDiagram
  reports_orders["reports.orders"] {
    uuid id PK
    varchar po_number UK
    varchar supplier_code
    varchar supplier_name
    order_status status
    uuid created_by FK
    timestamp created_at
    timestamp updated_at
  }
  reports_documents["reports.documents"] {
    uuid id PK
    uuid order_id FK
    document_kind kind
    integer revision
    varchar reference
    date issued_on
    varchar seller_name
    varchar currency
    varchar shipment_text
    date shipment_month
    text variation_text
    text notes
    varchar file_name
    text raw_ciphertext
    varchar raw_encrypted_dek
    uuid uploaded_by FK
    timestamp uploaded_at
    timestamp superseded_at
  }
  reports_document_lines["reports.document_lines"] {
    uuid id PK
    uuid document_id FK
    integer line_no
    text description
    varchar stock_code
    varchar grade
    numeric gsm
    numeric width_mm
    numeric length_mm
    numeric quantity
    varchar unit
    numeric unit_price
    varchar currency
    uuid matched_line_id FK
  }
  reports_item_aliases["reports.item_aliases"] {
    uuid id PK
    varchar alias
    varchar grade
    varchar supplier_code
    uuid created_by FK
    timestamp created_at
  }
  reports_checks["reports.checks"] {
    uuid id PK
    uuid order_id FK
    uuid flow_id FK
    uuid reorder_document_id FK
    uuid po_document_id FK
    uuid sc_document_id FK
    uuid run_by FK
    timestamp ran_at
    integer blocking_count
    integer info_count
  }
  reports_exceptions["reports.exceptions"] {
    uuid id PK
    uuid check_id FK
    uuid order_id FK
    exception_type type
    exception_severity severity
    varchar field
    uuid reorder_line_id FK
    uuid po_line_id FK
    uuid sc_line_id FK
    text expected
    text actual
    text message
    exception_status status
    text resolution_note
    uuid resolved_by FK
    timestamp resolved_at
    timestamp created_at
  }
  reports_uploads["reports.uploads"] {
    uuid id PK
    document_kind kind
    varchar file_name
    varchar content_type
    integer size_bytes
    varchar storage_key UK
    uuid uploaded_by FK
    timestamp uploaded_at
    uuid upload_flow_id FK
    read_status read_status
    uuid read_flow_id FK
    varchar textract_job_id
    integer page_count
    timestamp read_at
    boolean has_text
    jsonb reading
    uuid document_id FK
  }
  auth_users["auth.users"] {
    uuid id PK
  }
  observatory_flows["observatory.flows"] {
    uuid id PK
  }
  auth_users |o--o{ reports_orders : "created_by"
  reports_orders ||--o{ reports_documents : "order_id"
  auth_users |o--o{ reports_documents : "uploaded_by"
  reports_documents ||--o{ reports_document_lines : "document_id"
  reports_document_lines |o--o{ reports_document_lines : "matched_line_id"
  auth_users |o--o{ reports_item_aliases : "created_by"
  reports_orders ||--o{ reports_checks : "order_id"
  observatory_flows |o--o{ reports_checks : "flow_id"
  reports_documents |o--o{ reports_checks : "reorder_document_id"
  reports_documents |o--o{ reports_checks : "po_document_id"
  reports_documents |o--o{ reports_checks : "sc_document_id"
  auth_users |o--o{ reports_checks : "run_by"
  reports_checks ||--o{ reports_exceptions : "check_id"
  reports_orders ||--o{ reports_exceptions : "order_id"
  reports_document_lines |o--o{ reports_exceptions : "reorder_line_id"
  reports_document_lines |o--o{ reports_exceptions : "po_line_id"
  reports_document_lines |o--o{ reports_exceptions : "sc_line_id"
  auth_users |o--o{ reports_exceptions : "resolved_by"
  auth_users |o--o{ reports_uploads : "uploaded_by"
  observatory_flows |o--o{ reports_uploads : "upload_flow_id"
  observatory_flows |o--o{ reports_uploads : "read_flow_id"
  reports_documents |o--o{ reports_uploads : "document_id"
```

## claims

```mermaid
erDiagram
  claims_runs["claims.runs"] {
    uuid id PK
    integer number UK
    run_status status
    uuid created_by FK
    uuid flow_id FK
    varchar report_file_name
    varchar report_storage_key
    integer claim_count
    integer receipt_count
    integer paid_pages
    numeric ocr_cost_usd
    timestamp started_at
    timestamp checked_at
    timestamp closed_at
    uuid closed_by FK
  }
  claims_claim_items["claims.claim_items"] {
    uuid id PK
    uuid run_id FK
    integer row_number
    varchar staff_id
    varchar staff_name
    varchar claim_name
    varchar claim_code
    varchar claim_ref
    date receipt_date
    date approval_date
    numeric amount
    numeric gst_amount
    varchar attachment_name
  }
  claims_receipts["claims.receipts"] {
    uuid id PK
    uuid run_id FK
    varchar file_name
    varchar content_type
    integer size_bytes
    varchar storage_key UK
    char content_hash
    varchar claim_ref
    varchar staff_id
    date file_date
    varchar item_name
    read_route read_route
    read_status read_status
    jsonb reading
    jsonb corrections
    integer page_count
    numeric ocr_cost_usd
    uuid claim_item_id FK
    uuid uploaded_by FK
    timestamp uploaded_at
    uuid upload_flow_id FK
    uuid read_flow_id FK
    varchar textract_job_id
    timestamp read_at
  }
  claims_checks["claims.checks"] {
    uuid id PK
    uuid run_id FK
    uuid flow_id FK
    uuid run_by FK
    timestamp ran_at
    integer blocking_count
    integer warning_count
    integer info_count
  }
  claims_flags["claims.flags"] {
    uuid id PK
    uuid check_id FK
    uuid run_id FK
    uuid claim_item_id FK
    uuid receipt_id FK
    varchar claim_ref
    flag_type type
    flag_severity severity
    varchar field
    text expected
    text actual
    text message
    flag_status status
    text resolution_note
    uuid resolved_by FK
    timestamp resolved_at
    timestamp created_at
  }
  claims_gst_rules["claims.gst_rules"] {
    uuid id PK
    varchar claim_code
    varchar vendor_pattern
    gst_treatment treatment
    text note
    uuid updated_by FK
    timestamp updated_at
  }
  claims_settings["claims.settings"] {
    varchar key PK
    numeric value
    uuid updated_by FK
    timestamp updated_at
  }
  claims_fx_rates["claims.fx_rates"] {
    date rate_date PK
    char currency PK
    numeric sgd_per_unit
    varchar source
    timestamp fetched_at
  }
  auth_users["auth.users"] {
    uuid id PK
  }
  observatory_flows["observatory.flows"] {
    uuid id PK
  }
  auth_users |o--o{ claims_runs : "created_by"
  observatory_flows |o--o{ claims_runs : "flow_id"
  auth_users |o--o{ claims_runs : "closed_by"
  claims_runs ||--o{ claims_claim_items : "run_id"
  claims_runs ||--o{ claims_receipts : "run_id"
  claims_claim_items |o--o{ claims_receipts : "claim_item_id"
  auth_users |o--o{ claims_receipts : "uploaded_by"
  observatory_flows |o--o{ claims_receipts : "upload_flow_id"
  observatory_flows |o--o{ claims_receipts : "read_flow_id"
  claims_runs ||--o{ claims_checks : "run_id"
  observatory_flows |o--o{ claims_checks : "flow_id"
  auth_users |o--o{ claims_checks : "run_by"
  claims_checks ||--o{ claims_flags : "check_id"
  claims_runs ||--o{ claims_flags : "run_id"
  claims_claim_items |o--o{ claims_flags : "claim_item_id"
  claims_receipts |o--o{ claims_flags : "receipt_id"
  auth_users |o--o{ claims_flags : "resolved_by"
  auth_users |o--o{ claims_gst_rules : "updated_by"
  auth_users |o--o{ claims_settings : "updated_by"
```

## delivery_extraction

```mermaid
erDiagram
  delivery_extraction_documents["delivery_extraction.documents"] {
    uuid id PK
    varchar file_name
    varchar content_type
    integer size_bytes
    text storage_key UK
    char content_sha256
    source_type source_type
    document_status status
    varchar do_number
    text customer_name
    text delivery_address
    numeric total_weight
    varchar weight_unit
    integer pallet_quantity
    text delivery_remarks
    boolean is_sd
    uuid uploaded_by FK
    timestamptz uploaded_at
    timestamptz updated_at
    uuid reviewed_by FK
    timestamptz reviewed_at
  }
  delivery_extraction_document_lines["delivery_extraction.document_lines"] {
    uuid id PK
    uuid document_id FK
    integer line_no
    varchar product_code
    text description
    varchar unit
    numeric ordered_quantity
    numeric supplied_quantity
    numeric backorder_quantity
    numeric width_mm
    numeric length_mm
    numeric gsm
    varchar location_code
    boolean is_sd
  }
  delivery_extraction_extraction_attempts["delivery_extraction.extraction_attempts"] {
    uuid id PK
    uuid document_id FK, UK
    integer attempt_no
    extraction_method method
    attempt_status status
    varchar textract_job_id UK
    uuid flow_id FK
    uuid started_by FK
    timestamptz started_at
    timestamptz finished_at
    varchar error_code
    text error_message
    numeric confidence
    jsonb original_reading
    jsonb provenance
  }
  delivery_extraction_issues["delivery_extraction.issues"] {
    uuid id PK
    uuid document_id FK
    integer attempt_no FK
    text field_path
    varchar code
    issue_severity severity
    issue_status status
    boolean source_missing
    text message
    text resolution_note
    uuid resolved_by FK
    timestamptz resolved_at
    timestamptz created_at
  }
  delivery_extraction_review_events["delivery_extraction.review_events"] {
    uuid id PK
    uuid document_id FK
    uuid actor_id FK
    uuid flow_id FK
    varchar action
    text field_path
    jsonb old_value
    jsonb new_value
    text note
    timestamptz created_at
  }
  auth_users["auth.users"] {
    uuid id PK
  }
  observatory_flows["observatory.flows"] {
    uuid id PK
  }
  auth_users |o--o{ delivery_extraction_documents : "uploaded_by"
  auth_users |o--o{ delivery_extraction_documents : "reviewed_by"
  delivery_extraction_documents ||--o{ delivery_extraction_document_lines : "document_id"
  delivery_extraction_documents ||--o| delivery_extraction_extraction_attempts : "document_id"
  observatory_flows |o--o{ delivery_extraction_extraction_attempts : "flow_id"
  auth_users |o--o{ delivery_extraction_extraction_attempts : "started_by"
  delivery_extraction_documents ||--o{ delivery_extraction_issues : "document_id"
  auth_users |o--o{ delivery_extraction_issues : "resolved_by"
  delivery_extraction_extraction_attempts |o--o{ delivery_extraction_issues : "document_id, attempt_no"
  delivery_extraction_documents ||--o{ delivery_extraction_review_events : "document_id"
  auth_users |o--o{ delivery_extraction_review_events : "actor_id"
  observatory_flows |o--o{ delivery_extraction_review_events : "flow_id"
```
