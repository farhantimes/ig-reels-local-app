#!/bin/bash
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=8765
PROTO="http"
(sleep 1.2 && open "${PROTO}://127.0.0.1:${PORT}") &
exec node server.mjs
