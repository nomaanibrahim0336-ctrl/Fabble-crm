#!/usr/bin/env bash
# =============================================================================
# Fabble CRM — installs the pre-built worker bundle onto the Oracle VM.
#
# Pairs with setup-oracle-vm.sh, which must run FIRST (creates the `fabble`
# user, /opt/fabble-crm, and the systemd unit). This script only extracts
# fabble-crm-worker-bundle.tar.gz into place and installs its production
# dependencies -- it does not touch Redis, stunnel, or the firewall.
#
# The bundle contains compiled JS only (apps/worker + packages/shared +
# packages/couriers dist output, no node_modules) -- built once from the
# repo and portable to any architecture, since it's plain JavaScript. This
# script's `npm ci` step is what actually resolves architecture-specific
# native deps for THIS machine, which is why it must run on the VM itself
# rather than being bundled in from elsewhere.
#
# USAGE (on the VM, after scp'ing both files up):
#   sudo bash install-worker-bundle.sh
# =============================================================================
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run this as root (sudo bash install-worker-bundle.sh)." >&2
  exit 1
fi

BUNDLE="$(dirname "$0")/fabble-crm-worker-bundle.tar.gz"
if [[ ! -f "$BUNDLE" ]]; then
  echo "Expected fabble-crm-worker-bundle.tar.gz next to this script — not found." >&2
  exit 1
fi

if ! id -u fabble >/dev/null 2>&1; then
  echo "The 'fabble' user doesn't exist yet — run setup-oracle-vm.sh first." >&2
  exit 1
fi

echo "--- Extracting bundle into /opt/fabble-crm ---"
mkdir -p /opt/fabble-crm
tar -xzf "$BUNDLE" -C /opt/fabble-crm
chown -R fabble:fabble /opt/fabble-crm

echo "--- Installing production dependencies (architecture-specific, must run here) ---"
cd /opt/fabble-crm
sudo -u fabble npm ci --omit=dev --ignore-scripts

echo
echo "============================================================================="
echo " Bundle installed. Two things left:"
echo "   1. Create /opt/fabble-crm/.env with real secrets (see setup-oracle-vm.sh's"
echo "      final output for the template)."
echo "   2. sudo systemctl enable --now fabble-worker"
echo "      journalctl -u fabble-worker -f   (watch it come up)"
echo "============================================================================="
echo
echo "To deploy a future update: rebuild the bundle, scp it up again, and"
echo "re-run this script -- it's safe to run repeatedly, then:"
echo "  sudo systemctl restart fabble-worker"
