import re
import getpass
import sqlite3
import time
import uuid

from app.auth import db, hash_password

print("=== יצירת חשבון הבעלים של VYBEX ===")

username = input("בחר שם משתמש: ").strip()
email = input("הכנס אימייל: ").strip().lower()

if not re.fullmatch(r"[A-Za-z0-9_.-]{3,24}", username):
    raise SystemExit("שם המשתמש חייב להכיל 3–24 תווים באנגלית, מספרים או . _ -")

if "@" not in email or "." not in email.rsplit("@", 1)[-1]:
    raise SystemExit("כתובת אימייל לא תקינה")

password = getpass.getpass("בחר סיסמה (לפחות 12 תווים): ")
confirm = getpass.getpass("הקלד שוב את הסיסמה: ")

if len(password) < 12:
    raise SystemExit("הסיסמה קצרה מדי")
if password != confirm:
    raise SystemExit("הסיסמאות אינן תואמות")

with db() as conn:
    conn.execute("BEGIN IMMEDIATE")
    if conn.execute("SELECT 1 FROM users WHERE role='owner'").fetchone():
        raise SystemExit("כבר קיים חשבון בעלים. לא נוצר חשבון נוסף.")

    try:
        conn.execute("""
            INSERT INTO users
            (id, username, email, password_hash, role, created_at)
            VALUES (?, ?, ?, ?, 'owner', ?)
        """, (uuid.uuid4().hex, username, email,
              hash_password(password), int(time.time())))
    except sqlite3.IntegrityError:
        raise SystemExit("שם המשתמש או האימייל כבר קיימים.")

print("חשבון הבעלים נוצר בהצלחה.")
