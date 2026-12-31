#!/usr/bin/env bash
# Build command for Vercel (see vercel.json and docs/DEPLOY_VERCEL_SUPABASE.md).
set -euo pipefail

if [ "${VERCEL_ENV:-}" = "production" ]; then
  if [ -z "${DIRECT_URL:-}" ]; then
    echo "DIRECT_URL is not set. Use Supabase's session pooler string (port 5432)." >&2
    exit 1
  fi
  # Migrations take a session-level advisory lock, which the transaction pooler cannot hold.
  DATABASE_URL="$DIRECT_URL" pnpm exec prisma migrate deploy
else
  # Preview builds must never migrate the production database.
  echo "Skipping migrations: VERCEL_ENV is '${VERCEL_ENV:-unset}', not 'production'."
fi

pnpm build
