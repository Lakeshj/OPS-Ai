-- M13.2.14A — Per-destination spreadsheet display sequences (tab-local Sr. No.).
-- Independent of workflow_lead_records.serial_no / leadId.
-- Never stores credentials or sheet cell contents.

CREATE TABLE IF NOT EXISTS workflow_sheet_sequences (
  id CHAR(36) PRIMARY KEY,
  workspace_id CHAR(36) NOT NULL,
  spreadsheet_id VARCHAR(128) NOT NULL,
  sheet_key VARCHAR(255) NOT NULL,
  next_value BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sheet_seq_dest (workspace_id, spreadsheet_id, sheet_key),
  CONSTRAINT fk_sheet_seq_workspace
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

-- Optional shared Apify spend reservations across concurrent workflow branches.
-- Estimated reservations only — not a provider hard guarantee.
CREATE TABLE IF NOT EXISTS workflow_provider_budget_reservations (
  id CHAR(36) PRIMARY KEY,
  workspace_id CHAR(36) NOT NULL,
  credential_id CHAR(36) NOT NULL,
  workflow_run_id VARCHAR(64) NOT NULL DEFAULT '',
  provider VARCHAR(32) NOT NULL DEFAULT 'apify',
  reserved_usd DECIMAL(12, 6) NOT NULL DEFAULT 0,
  consumed_usd DECIMAL(12, 6) NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'reserved',
  expires_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_provider_budget_active (workspace_id, credential_id, provider, status),
  INDEX idx_provider_budget_run (workflow_run_id, status),
  CONSTRAINT fk_provider_budget_workspace
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
