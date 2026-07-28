#!/usr/bin/env bash
# Promote last READY Git production deployment (5dede96) after clearing ERROR MCP rows.
# Requires: VERCEL_TOKEN with project access, or run equivalent in Vercel Dashboard.
set -euo pipefail

TEAM_ID="${VERCEL_ORG_ID:-team_DVivEEXrOkKNqA5nvFSNpD1b}"
PROJECT_ID="${VERCEL_PROJECT_ID:-prj_KeugTsz1Szorz4H9BXTrOnikIAvV}"
GOOD_DEPLOYMENT="${VERCEL_GOOD_DEPLOYMENT_ID:-dpl_EPTh46GvacfPmvfCjNgz6v5gn2Z4}"

if [[ -z "${VERCEL_TOKEN:-}" ]]; then
  echo "Set VERCEL_TOKEN, then re-run, or promote ${GOOD_DEPLOYMENT} in the Vercel dashboard." >&2
  exit 1
fi

curl -fsS -X POST \
  "https://api.vercel.com/v10/projects/${PROJECT_ID}/promote/${GOOD_DEPLOYMENT}?teamId=${TEAM_ID}" \
  -H "Authorization: Bearer ${VERCEL_TOKEN}" \
  -H "Content-Type: application/json"

echo "Promote requested for ${GOOD_DEPLOYMENT}. Retry Git push to production after aliases settle."
