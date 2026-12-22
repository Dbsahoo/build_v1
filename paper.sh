#!/usr/bin/env bash
# Paper trading without the dashboard: ./paper.sh [status|tick intraday|run|reset RESET]
set -e
cd "$(dirname "$0")"
[ -d node_modules ] || npm install --omit=dev
exec node src/cli.js paper "$@"
