#!/data/data/com.termux/files/usr/bin/bash
set -e
cd "$(dirname "$0")/.."

echo "=== VYBEX UPGRADE CHECK ==="

python -m py_compile app/main.py app/auth.py

python - <<'PY'
from pathlib import Path

main = Path("app/main.py").read_text()
auth = Path("app/auth.py").read_text()

checks = {
    "Account router": "include_router(auth_router)" in main,
    "Owner/admin protection": '("owner", "admin")' in main,
    "Account sessions": "user_sessions" in auth,
    "User block table": "user_blocks" in auth,
    "Video matchmaking": "class Matchmaker" in main,
    "WebSocket endpoint": '@app.websocket("/ws")' in main,
    "Reports": '@app.post("/api/reports")' in main,
}

for name, ok in checks.items():
    print(("OK      " if ok else "MISSING ") + name)

if not all(checks.values()):
    raise SystemExit("בדיקה נכשלה. לא בוצעו שינויים.")

print("בדיקות המבנה עברו. עדיין לא בוצעו שינויים בקוד.")
PY
