#!/bin/zsh
# Chạy bản web cục bộ của app "Từ Vựng" và tự mở trình duyệt.
set -euo pipefail

DIR="${0:A:h}"
PORT="${1:-4173}"
URL="http://127.0.0.1:${PORT}"

echo "Đang mở Từ Vựng (Web) tại ${URL} — bấm Ctrl+C để dừng."
(sleep 0.6 && open "${URL}" >/dev/null 2>&1 || true) &
exec python3 -m http.server "${PORT}" --bind 127.0.0.1 --directory "${DIR}"
