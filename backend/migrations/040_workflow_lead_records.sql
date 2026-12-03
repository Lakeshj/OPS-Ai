-- M13.2.8 — Persistent workspace-scoped lead identity + serial numbers.
-- Supports post-level and company-level dedupe policies without altering Sheets.
-- Never stores credentials. Payload is lead snapshot JSON only.

CREATE TABLE IF NOT EXISTS workflow_lead_records (
  id CHAR(36) PRIMARY KEY,
  workspace_id CHAR(36) NOT NULL,
  -- Empty string = workspace-global scope when workflow is unknown (tests / ad-hoc).
  workflow_id CHAR(36) NOT NULL DEFAULT '',
  lead_id VARCHAR(64) NOT NULL,
  serial_no BIGINT NOT NULL,
  source_platform VARCHAR(32) NOT NULL DEFAULT 'linkedin',
  dedupe_policy VARCHAR(32) NOT NULL DEFAULT 'post',
  post_identity_key VARCHAR(255) NULL,
  company_identity_key VARCHAR(255) NULL,
  requirement_fingerprint VARCHAR(64) NULL,
  source_post_url VARCHAR(512) NULL,
  source_post_urls_json JSON NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'active',
  review_flag VARCHAR(64) NULL,
  payload_json MEDIUMTEXT NULL,
  first_seen_at DATETIME NOT NULL,
  last_seen_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lead_records_workspace_lead (workspace_id, lead_id),
  UNIQUE KEY uq_lead_records_workspace_workflow_serial (workspace_id, workflow_id, serial_no),
  INDEX idx_lead_records_company (workspace_id, company_identity_key),
  INDEX idx_lead_records_post (workspace_id, post_identity_key),
  CONSTRAINT fk_lead_records_workspace
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
