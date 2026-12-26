#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

# Chromebook (Crostini) interactive TUI & CLI launcher for CHAMPC over Tailscale.
# Usage:
#   ./champc-tui.sh              # Launch interactive menu
#   ./champc-tui.sh status       # Quick SSH + Command Center health check
#   ./champc-tui.sh ssh          # SSH directly into CHAMPC
#   ./champc-tui.sh tunnel-cc    # Forward Command Center (:8085) to localhost
#   ./champc-tui.sh tunnel-ai    # Forward Local Ollama (:11434) to localhost
#   ./champc-tui.sh pull-clip    # Print CHAMPC clipboard via Command Center API

CHAMPC_HOST="${CHAMPC_HOST:-champc}"
CHAMPC_IP="${CHAMPC_IP:-100.82.93.43}"
CC_PORT="${CC_PORT:-8085}"
OLLAMA_PORT="${OLLAMA_PORT:-11434}"
CC_BASE="http://${CHAMPC_IP}:${CC_PORT}"

check_status() {
  echo "=== CHAMPC Connectivity Check (${CHAMPC_IP}) ==="
  if timeout 3 bash -c "</dev/tcp/${CHAMPC_IP}/22" 2>/dev/null; then
    echo "[PASS] SSH port 22 reachable on ${CHAMPC_IP}"
  else
    echo "[FAIL] SSH port 22 unreachable on ${CHAMPC_IP}"
  fi

  if curl -fsS --max-time 3 "${CC_BASE}/api/telemetry" >/dev/null 2>&1; then
    echo "[PASS] Command Center reachable at ${CC_BASE}"
    if command -v python3 >/dev/null 2>&1; then
      curl -fsS --max-time 5 "${CC_BASE}/api/ops/doctor" | python3 -c '
import json, sys
data = json.load(sys.stdin)
s = data.get("summary", {})
print(f"Doctor Summary: {s.get(\"pass\", 0)} PASS / {s.get(\"warn\", 0)} WARN / {s.get(\"fail\", 0)} FAIL")
for c in data.get("checks", []):
    print(f"  [{c.get(\"status\", \"\").upper()}] {c.get(\"title\")}: {c.get(\"detail\")}")
'
    else
      echo "Tip: install python3 for formatted Doctor JSON output."
    fi
  else
    echo "[WARN] Command Center not reachable at ${CC_BASE} (or listening only on 127.0.0.1; use Tunnel option)."
  fi
}

pull_clipboard() {
  local resp
  resp="$(curl -fsS --max-time 4 "${CC_BASE}/api/clipboard/pull" || true)"
  if [[ -z "${resp}" ]]; then
    echo "Could not reach ${CC_BASE}/api/clipboard/pull"
    return 1
  fi
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "${resp}" | python3 -c 'import json, sys; print(json.load(sys.stdin).get("text", ""))'
  else
    printf '%s\n' "${resp}"
  fi
}

push_clipboard() {
  local text="${1:-}"
  if [[ -z "${text}" ]]; then
    read -r -p "Enter text to send to CHAMPC clipboard: " text
  fi
  if [[ -z "${text}" ]]; then
    echo "Aborted: empty text."
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    local payload
    payload="$(python3 -c 'import json, sys; print(json.dumps({"text": sys.argv[1]}))' "${text}")"
    curl -fsS --max-time 4 -X POST -H "Content-Type: application/json" -d "${payload}" "${CC_BASE}/api/clipboard/push"
    echo ""
  else
    echo "python3 is required to safely JSON-encode clipboard text."
    return 1
  fi
}

trigger_action() {
  local action="$1"
  curl -fsS --max-time 5 -X POST -H "Content-Type: application/json" \
    -d "{\"action\":\"${action}\"}" "${CC_BASE}/api/action"
  echo ""
}

trigger_ops_task() {
  local task="$1"
  curl -fsS --max-time 5 -X POST -H "Content-Type: application/json" \
    -d "{\"task\":\"${task}\"}" "${CC_BASE}/api/ops/run"
  echo ""
}

if [[ $# -gt 0 ]]; then
  case "$1" in
    status) check_status ;;
    ssh) exec ssh "${CHAMPC_HOST}" ;;
    tunnel-cc)
      echo "Forwarding http://127.0.0.1:${CC_PORT} -> CHAMPC:${CC_PORT} (Ctrl+C to stop)"
      exec ssh -N -L "${CC_PORT}:127.0.0.1:${CC_PORT}" "${CHAMPC_HOST}"
      ;;
    tunnel-ai)
      echo "Forwarding http://127.0.0.1:${OLLAMA_PORT} -> CHAMPC:${OLLAMA_PORT} (Ctrl+C to stop)"
      exec ssh -N -L "${OLLAMA_PORT}:127.0.0.1:${OLLAMA_PORT}" "${CHAMPC_HOST}"
      ;;
    pull-clip) pull_clipboard ;;
    *)
      echo "Usage: $0 [status|ssh|tunnel-cc|tunnel-ai|pull-clip]"
      exit 1
      ;;
  esac
  exit 0
fi

while true; do
  echo ""
  echo "=========================================="
  echo "  CHAMPC Chromebook Launcher (${CHAMPC_IP})"
  echo "=========================================="
  echo "  1) SSH into CHAMPC (${CHAMPC_HOST})"
  echo "  2) Tunnel Command Center (localhost:${CC_PORT})"
  echo "  3) Tunnel Local Ollama   (localhost:${OLLAMA_PORT})"
  echo "  4) Run Health & Doctor Check"
  echo "  5) Pull CHAMPC Clipboard"
  echo "  6) Push Text to CHAMPC Clipboard"
  echo "  7) Launch Steam Big Picture on CHAMPC"
  echo "  8) Sync Steam Games to Sunshine"
  echo "  9) Turn Off CHAMPC Monitor"
  echo "  0) Quit"
  echo "------------------------------------------"
  read -r -p "Select an option [0-9]: " choice

  case "${choice}" in
    1) ssh "${CHAMPC_HOST}" || true ;;
    2)
      echo "Tunneling http://127.0.0.1:${CC_PORT} -> CHAMPC (Ctrl+C to return)..."
      ssh -N -L "${CC_PORT}:127.0.0.1:${CC_PORT}" "${CHAMPC_HOST}" || true
      ;;
    3)
      echo "Tunneling http://127.0.0.1:${OLLAMA_PORT} -> CHAMPC Ollama (Ctrl+C to return)..."
      ssh -N -L "${OLLAMA_PORT}:127.0.0.1:${OLLAMA_PORT}" "${CHAMPC_HOST}" || true
      ;;
    4) check_status || true ;;
    5) pull_clipboard || true ;;
    6) push_clipboard || true ;;
    7) trigger_action "launch-steam-bp" || true ;;
    8) trigger_ops_task "sync-steam" || true ;;
    9) trigger_action "monitor-off" || true ;;
    0) echo "Bye!"; exit 0 ;;
    *) echo "Invalid selection: ${choice}" ;;
  esac
done
