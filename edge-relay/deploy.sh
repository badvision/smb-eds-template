#!/usr/bin/env bash
#
# EDS Edge Relay — one-command deploy (docs/day1-acceptance-runbook.md §4,
# edge-relay/README.md "Deploy").
#
# Gate: Cloudflare auth via `npx wrangler login` (interactive, one-time).
# After that, this script is the entire deploy:
#
#   1. verifies `wrangler whoami` — fails fast with the exact login command
#      if you are not authenticated;
#   2. guards the one-time HUMAN D1 step (placeholder database_id in
#      wrangler.toml → `npx wrangler d1 create leads-db`, paste the id);
#   3. applies schema.sql to D1 `leads-db` — the step the README documents
#      (`wrangler d1 execute --file`; idempotent: CREATE TABLE/INDEX IF NOT
#      EXISTS, so re-runs are safe). No migrations_dir is configured, so this
#      is the documented schema path, not `d1 migrations apply`;
#   4. `wrangler deploy`s the Worker;
#   5. prints the exact `wrangler secret put` commands for the delivery
#      secrets (never stored in the repo).
#
# Idempotent and non-destructive: safe to re-run at any time. It never
# deletes, rotates, or overwrites anything beyond re-applying the idempotent
# schema.

set -euo pipefail
cd "$(dirname "$0")"

# --- 1. Auth gate ----------------------------------------------------------
whoami_out="$(npx --yes wrangler whoami 2>&1)" || {
  printf '%s\n' "$whoami_out" >&2
  echo "" >&2
  echo "ERROR: not authenticated with Cloudflare." >&2
  echo "Run \`npx wrangler login\` first (opens a browser), then re-run:" >&2
  echo "  bash edge-relay/deploy.sh" >&2
  exit 1
}
printf '%s\n' "$whoami_out"

# --- 2. One-time human D1 step (README Deploy step 2) ------------------------
if grep -q 'database_id = "00000000-0000-0000-0000-000000000000"' wrangler.toml; then
  echo "" >&2
  echo "ERROR: wrangler.toml still carries the placeholder database_id." >&2
  echo "One-time human step (edge-relay/README.md → Deploy, step 2):" >&2
  echo "  npx wrangler d1 create leads-db" >&2
  echo "Then paste the emitted database_id into wrangler.toml ([[d1_databases]]) and re-run:" >&2
  echo "  bash edge-relay/deploy.sh" >&2
  exit 1
fi

# --- 3. D1 schema (idempotent) ------------------------------------------------
echo ""
echo "==> Applying D1 schema (schema.sql → leads-db; IF NOT EXISTS, safe to re-run)"
npx --yes wrangler d1 execute leads-db --remote --file schema.sql

# --- 4. Deploy ------------------------------------------------------------------
echo ""
echo "==> Deploying Worker (edge-relay)"
npx --yes wrangler deploy

# --- 5. Secrets reminder ----------------------------------------------------------
cat <<'EOF'

============================================================
 Edge Relay deployed. Set the delivery secrets (one-time):
============================================================

  npx wrangler secret put RESEND_API_KEY          # Resend API key (e.g. re_xxx)
  npx wrangler secret put RESEND_FROM             # e.g. "EDS Relay <noreply@yourdomain.com>"
  npx wrangler secret put TURNSTILE_SECRET_KEY    # optional — from the Turnstile dashboard;
                                                  # without it the relay runs in dev mode
                                                  # (Turnstile verification skipped)

Secrets are never stored in the repo. After the first
deploy, point the smart-form blocks' relay target at the
Worker URL wrangler printed above (e.g.
https://edge-relay.<account>.workers.dev) — runbook §4.
EOF