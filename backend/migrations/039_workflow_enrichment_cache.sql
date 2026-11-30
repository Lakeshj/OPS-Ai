-- Durable workspace-scoped Data Enrichment cache (M13.2).
-- Stores provider enrichment payloads only — never API secrets.
-- Key lengths sized for utf8mb4 InnoDB index limit (3072 bytes).

CREATE TABLE IF NOT EXISTS workflow_enrichment_cache (
  id CHAR(36) PRIMARY KEY,
  workspace_id CHAR(36) NOT NULL,
  provider VARCHAR(64) NOT NULL,
  kind VARCHAR(32) NOT NULL,
  identity_key VARCHAR(255) NOT NULL,
  fields_key VARCHAR(191) NOT NULL DEFAULT '',
  payload_json MEDIUMTEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_enrichment_cache_lookup (
    workspace_id,
    provider,
    kind,
    identity_key,
    fields_key
  ),
  INDEX idx_enrichment_cache_expires (expires_at),
  CONSTRAINT fk_enrichment_cache_workspace
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
