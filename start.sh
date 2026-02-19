#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$SCRIPT_DIR/lol-coach-app"
RUN_DIR="/tmp/lol-coach-app"
SERVER_PID_FILE="$RUN_DIR/server.pid"
SERVER_LOG="$RUN_DIR/server.log"
# Evite les collisions avec une variable d'environnement globale HOST.
APP_HOST="${APP_HOST:-127.0.0.1}"
SERVER_PORT="${SERVER_PORT:-3000}"
VITE_PORT="${VITE_PORT:-5173}"

mkdir -p "$RUN_DIR"

if [[ ! -f "$APP_DIR/package.json" ]]; then
  echo "Erreur: package.json introuvable dans $APP_DIR"
  exit 1
fi

cd "$APP_DIR"

if [[ ! -d node_modules ]]; then
  echo "Installation des dépendances..."
  npm install
fi

if [[ -f "$SERVER_PID_FILE" ]]; then
  OLD_PID="$(cat "$SERVER_PID_FILE" 2>/dev/null || true)"
  if [[ -n "${OLD_PID:-}" ]] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Server déjà actif (PID $OLD_PID)."
  else
    rm -f "$SERVER_PID_FILE"
  fi
fi

if [[ ! -f "$SERVER_PID_FILE" ]]; then
  echo "Démarrage du server (background)..."
  nohup env HOST="$APP_HOST" PORT="$SERVER_PORT" npm run server >"$SERVER_LOG" 2>&1 &
  SERVER_PID=$!
  echo "$SERVER_PID" > "$SERVER_PID_FILE"
  sleep 1
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Server démarré (PID $SERVER_PID). Logs: $SERVER_LOG"
  else
    echo "Le server n'a pas démarré. Vérifie: $SERVER_LOG"
    exit 1
  fi
fi

echo "Démarrage du front (vite) sur http://$APP_HOST:$VITE_PORT ..."
echo "Appuie sur Ctrl+C pour arrêter le front."
echo "Le server restera actif en fond (utilise ./stop.sh pour l'arrêter)."
npm run dev -- --host "$APP_HOST" --port "$VITE_PORT"
