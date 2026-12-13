import hashlib
import hmac
import os
import secrets
import sqlite3
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

DB_PATH = Path(os.getenv("DATABASE_PATH", "data/app.db"))
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

router = APIRouter(prefix="/api/auth", tags=["accounts"])
SESSION_DAYS = 30


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_auth_db():
    with db() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL COLLATE NOCASE UNIQUE,
            email TEXT NOT NULL COLLATE NOCASE UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            created_at INTEGER NOT NULL,
            active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS user_sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS user_blocks (
            blocker_id TEXT NOT NULL,
            blocked_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(blocker_id, blocked_id)
        );
        CREATE TABLE IF NOT EXISTS password_resets (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0
        );
        """)


init_auth_db()


def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    result = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), salt, 310000
    )
    return salt.hex() + ":" + result.hex()


def verify_password(password, stored):
    try:
        salt, expected = stored.split(":")
        actual = hash_password(password, bytes.fromhex(salt)).split(":")[1]
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def current_user(request: Request):
    token = request.cookies.get("vybex_session")
    if not token:
        return None
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    now = int(time.time())
    with db() as conn:
        row = conn.execute("""
            SELECT users.id, users.username, users.email, users.role
            FROM user_sessions
            JOIN users ON users.id = user_sessions.user_id
            WHERE user_sessions.token_hash = ?
              AND user_sessions.expires_at > ?
              AND users.active = 1
        """, (token_hash, now)).fetchone()
    return dict(row) if row else None


class RegisterInput(BaseModel):
    username: str = Field(min_length=3, max_length=24, pattern=r"^[a-zA-Z0-9_.-]+$")
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=10, max_length=128)


class LoginInput(BaseModel):
    username: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)


@router.post("/register")
def register(data: RegisterInput):
    email = data.email.strip().lower()
    if "@" not in email or "." not in email.rsplit("@", 1)[-1]:
        raise HTTPException(400, "כתובת אימייל לא תקינה")
    user_id = uuid.uuid4().hex
    try:
        with db() as conn:
            conn.execute("""
                INSERT INTO users(id, username, email, password_hash, created_at)
                VALUES(?,?,?,?,?)
            """, (user_id, data.username.strip(),
                  email, hash_password(data.password), int(time.time())))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "שם המשתמש או האימייל כבר קיימים")
    return {"ok": True, "message": "החשבון נוצר. אפשר להתחבר."}


@router.post("/login")
def login(data: LoginInput, request: Request, response: Response):
    with db() as conn:
        user = conn.execute("""
            SELECT * FROM users
            WHERE username = ? COLLATE NOCASE
               OR email = ? COLLATE NOCASE
        """, (data.username.strip(), data.username.strip())).fetchone()

    if not user or not user["active"] or not verify_password(
        data.password, user["password_hash"]
    ):
        raise HTTPException(401, "שם משתמש או סיסמה שגויים")

    token = secrets.token_urlsafe(48)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    expires = int(time.time()) + SESSION_DAYS * 86400

    with db() as conn:
        conn.execute(
            "INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",
            (token_hash, user["id"], expires)
        )

    response.set_cookie(
        "vybex_session", token,
        httponly=True, secure=request.url.scheme == "https",
        samesite="lax", max_age=SESSION_DAYS * 86400, path="/"
    )
    return {
        "ok": True,
        "user": {
            "id": user["id"],
            "username": user["username"],
            "role": user["role"]
        }
    }


@router.post("/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get("vybex_session")
    if token:
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with db() as conn:
            conn.execute(
                "DELETE FROM user_sessions WHERE token_hash=?", (token_hash,)
            )
    response.delete_cookie("vybex_session", path="/")
    return {"ok": True}


@router.get("/me")
def me(request: Request):
    user = current_user(request)
    if not user:
        raise HTTPException(401, "צריך להתחבר")
    return {"ok": True, "user": user}
