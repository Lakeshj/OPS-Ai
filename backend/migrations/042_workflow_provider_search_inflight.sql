-- M13.2.14A.1 — Cross-process compatible Apify search coalescing (run-id handoff).
-- Never stores API tokens. Transient failures must not remain as success rows.

CREATE TABLE IF NOT EXISTS workflow_provider_search_inflight (
  search_key CHAR(40) NOT NULL,
  workspace_id VARCHAR(64) NOT NULL DEFAULT '',
  credential_fingerprint VARCHAR(64) NOT NULL DEFAULT '',
  provider VARCHAR(32) NOT NULL DEFAULT 'apify',
  status VARCHAR(32) NOT NULL DEFAULT 'inflight',
  apify_run_id VARCHAR(64) NULL,
  dataset_id VARCHAR(64) NULL,
  error_code VARCHAR(64) NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (search_key),
  INDEX idx_provider_search_ws (workspace_id, provider, status),
  INDEX idx_provider_search_expires (expires_at)
);
