#!/usr/bin/env bash
# Starts the dashboard on http://127.0.0.1:8787 (installs packages on first run). PORT=8788 ./start.sh to change the port.
set -e
cd "$(dirname "$0")"
[ -d node_modules ] || npm install --omit=dev
exec node src/cli.js dashboard --port "${PORT:-8787}"
