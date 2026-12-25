#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

# ChromeOS (Crostini) setup for:
# 1. Verifying ChromeOS + Tailscale connectivity to CHAMPC (100.82.93.43)
# 2. Installing git, openssh-client, curl, and Antigravity CLI (agy)
# 3. Generating an ed25519 SSH key + ~/.ssh/config entry for champc
# 4. Auto-exporting the public key to the shared Google Drive folder (if mounted)
# 5. Creating ~/projects workspace

CHAMPC_IP="${CHAMPC_IP:-100.82.93.43}"
CHAMPC_USER="${CHAMPC_USER:-chase}"
SHARED_DRIVE_DIR="/mnt/chromeos/GoogleDrive/MyDrive/Antigravity/Projects/Tailscale/chromebook"
EXPORTED_PUBKEY="${SHARED_DRIVE_DIR}/chromebook.pub"

echo "=== 0. Checking ChromeOS & Tailscale connectivity ==="
if [[ -f /dev/.cros_milestone ]] || [[ -d /mnt/chromeos ]]; then
  echo "Detected ChromeOS Linux (Crostini) environment."
else
  echo "Warning: ChromeOS Crostini markers not found; continuing anyway."
fi

if timeout 3 bash -c "</dev/tcp/${CHAMPC_IP}/22" 2>/dev/null; then
  echo "Reachable: ${CHAMPC_IP}:22 (CHAMPC SSH over Tailscale)"
else
  echo "Warning: Could not reach ${CHAMPC_IP}:22 right now."
  echo "  Make sure the Tailscale Android app is Active on ChromeOS and CHAMPC is awake."
fi

echo "=== 1. Installing git, openssh-client, curl, and ca-certificates ==="
sudo apt-get update
sudo apt-get install -y git openssh-client curl ca-certificates

echo "=== 2. Installing Antigravity CLI (agy) ==="
if ! command -v agy >/dev/null 2>&1; then
  curl -fsSL https://antigravity.google/cli/install.sh | bash
else
  echo "agy is already installed: $(command -v agy)"
fi

if ! grep -q 'HOME/.local/bin' "${HOME}/.bashrc" 2>/dev/null; then
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "${HOME}/.bashrc"
fi
export PATH="${HOME}/.local/bin:${PATH}"

echo "=== 3. Setting up SSH key and ~/.ssh/config for champc ==="
mkdir -p "${HOME}/.ssh"
chmod 700 "${HOME}/.ssh"

KEY_PATH="${HOME}/.ssh/id_ed25519"
if [[ ! -f "${KEY_PATH}" ]]; then
  ssh-keygen -t ed25519 -f "${KEY_PATH}" -N "" -C "chromebook-tailscale"
else
  echo "SSH key already exists at ${KEY_PATH}"
fi

SSH_CONFIG="${HOME}/.ssh/config"
touch "${SSH_CONFIG}"
chmod 600 "${SSH_CONFIG}"

if ! grep -q '^Host champc$' "${SSH_CONFIG}"; then
  cat <<EOF >> "${SSH_CONFIG}"

Host champc
  HostName ${CHAMPC_IP}
  User ${CHAMPC_USER}
  IdentityFile ${KEY_PATH}
  ServerAliveInterval 60
  StrictHostKeyChecking accept-new
EOF
  echo "Added Host champc (${CHAMPC_IP}) to ${SSH_CONFIG}"
else
  echo "Host champc already exists in ${SSH_CONFIG}"
fi

echo "=== 4. Exporting public key for CHAMPC ==="
if [[ -d "${SHARED_DRIVE_DIR}" ]] && [[ -w "${SHARED_DRIVE_DIR}" ]]; then
  cp "${KEY_PATH}.pub" "${EXPORTED_PUBKEY}"
  echo "Exported public key to shared Google Drive: ${EXPORTED_PUBKEY}"
  echo "On CHAMPC, run .\\add-chromebook-key.ps1 in an Administrator PowerShell window."
else
  echo "Shared Google Drive folder not mounted/writable at ${SHARED_DRIVE_DIR}; skipping auto-export."
fi

echo "=== 5. Creating local projects folder ==="
mkdir -p "${HOME}/projects"

echo ""
echo "=== DONE! ==="
echo "Antigravity CLI version: $(agy --version 2>/dev/null || echo 'run: source ~/.bashrc && agy --version')"
echo ""
echo "Your Chromebook SSH public key:"
echo "--------------------------------------------------------------------------------"
cat "${KEY_PATH}.pub"
echo "--------------------------------------------------------------------------------"
echo ""
echo "Next steps:"
echo "  1. On CHAMPC (Admin PowerShell): .\\add-chromebook-key.ps1"
echo "  2. In this ChromeOS terminal:    source ~/.bashrc && ssh champc"
echo "  3. Launch Antigravity CLI:       agy"
