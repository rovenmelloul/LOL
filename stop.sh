#!/bin/zsh
set -euo pipefail

RUN_DIR="/tmp/lol-coach-app"
SERVER_PID_FILE="$RUN_DIR/server.pid"

if [[ ! -f "$SERVER_PID_FILE" ]]; then
  echo "Aucun server enregistré."
  exit 0
fi

PID="$(cat "$SERVER_PID_FILE" 2>/dev/null || true)"
if [[ -z "${PID:-}" ]]; then
  rm -f "$SERVER_PID_FILE"
  echo "PID invalide. Nettoyage effectué."
  exit 0
fi

if kill -0 "$PID" 2>/dev/null; then
  kill "$PID"
  sleep 1
  if kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null || true
  fi
  echo "Server arrêté (PID $PID)."
else
  echo "Le process server n'était plus actif."
fi

rm -f "$SERVER_PID_FILE"

