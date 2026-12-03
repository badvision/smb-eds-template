-- EDS Edge Relay — D1 schema.
-- Apply with: npx wrangler d1 execute leads-db --file schema.sql

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT,
  org TEXT,
  block_id TEXT,
  payload TEXT,
  email TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Recent-leads-per-site lookups (operator dashboards, dedupe, audits).
CREATE INDEX IF NOT EXISTS idx_leads_site_block_created
  ON leads (site, org, block_id, created_at);
