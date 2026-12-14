import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, UploadFile, File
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

        CREATE TABLE IF NOT EXISTS user_profiles (
            user_id TEXT PRIMARY KEY,
            bio TEXT NOT NULL DEFAULT '',
            avatar_url TEXT NOT NULL DEFAULT '',
            banner_url TEXT NOT NULL DEFAULT '',
            banner_type TEXT NOT NULL DEFAULT 'image',
            updated_at INTEGER NOT NULL DEFAULT 0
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
    username: str = Field(min_length=4, max_length=24, pattern=r"^[a-zA-Z0-9_.-]+$")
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


# PROFILE_FEATURES_V1
UPLOAD_DIR = Path(__file__).resolve().parent / "static" / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

with db() as conn:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS user_profiles (
            user_id TEXT PRIMARY KEY,
            bio TEXT NOT NULL DEFAULT '',
            avatar_url TEXT NOT NULL DEFAULT '',
            banner_url TEXT NOT NULL DEFAULT '',
            banner_type TEXT NOT NULL DEFAULT 'image',
            updated_at INTEGER NOT NULL DEFAULT 0
        )
    """)

def ensure_profile(conn, user_id):
    conn.execute(
        "INSERT OR IGNORE INTO user_profiles(user_id) VALUES(?)",
        (user_id,)
    )

@router.get("/search")
def search_users(request: Request, q: str = ""):
    user = current_user(request)
    if not user:
        raise HTTPException(401, "צריך להתחבר")
    q = q.strip().lstrip("@")[:24]
    if len(q) < 2:
        return {"users": []}
    with db() as conn:
        rows = conn.execute("""
            SELECT u.username, p.avatar_url
            FROM users u
            LEFT JOIN user_profiles p ON p.user_id=u.id
            WHERE u.active=1 AND u.id<>?
              AND u.username LIKE ? COLLATE NOCASE
            ORDER BY u.username LIMIT 30
        """, (user["id"], "%" + q + "%")).fetchall()
    return {"users": [dict(r) for r in rows]}

@router.get("/profile/{username}")
def public_profile(username: str, request: Request):
    viewer = current_user(request)
    if not viewer:
        raise HTTPException(401, "צריך להתחבר")
    with db() as conn:
        row = conn.execute("""
            SELECT u.id, u.username, p.bio, p.avatar_url,
                   p.banner_url, p.banner_type
            FROM users u
            LEFT JOIN user_profiles p ON p.user_id=u.id
            WHERE u.username=? COLLATE NOCASE AND u.active=1
        """, (username,)).fetchone()
    if not row:
        raise HTTPException(404, "המשתמש לא נמצא")
    result = dict(row)
    result.pop("id", None)
    result["is_me"] = row["username"].lower() == viewer["username"].lower()
    return {"profile": result}

@router.patch("/profile")
def update_profile(request: Request, data: dict):
    user = current_user(request)
    if not user:
        raise HTTPException(401, "צריך להתחבר")

    bio = str(data.get("bio", ""))[:300] if "bio" in data else None
    username = None

    if "username" in data:
        username = str(data.get("username", "")).strip()
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{4,24}", username):
            raise HTTPException(400, "שם משתמש חייב להכיל 4–24 תווים באנגלית, מספרים או . _ -")

    try:
        with db() as conn:
            ensure_profile(conn, user["id"])
            if username is not None:
                conn.execute(
                    "UPDATE users SET username=? WHERE id=?",
                    (username, user["id"])
                )
            if bio is not None:
                conn.execute(
                    "UPDATE user_profiles SET bio=?, updated_at=? WHERE user_id=?",
                    (bio, int(time.time()), user["id"])
                )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "שם המשתמש כבר תפוס")

    return {"ok": True, "username": username or user["username"], "bio": bio}

@router.post("/profile/image/{kind}")
async def upload_profile_media(
    kind: str, request: Request, file: UploadFile = File(...)
):
    user = current_user(request)
    if not user:
        raise HTTPException(401, "צריך להתחבר")

    settings = {
        "avatar": ({"image/jpeg", "image/png", "image/webp"}, "avatar_url"),
        "background": ({"image/jpeg", "image/png", "image/webp"}, "banner_url"),
        "banner": (
            {"image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"},
            "banner_url"
        ),
    }
    if kind not in settings:
        raise HTTPException(400, "סוג קובץ לא נתמך")

    allowed, column = settings[kind]
    content_type = (file.content_type or "").lower()
    if content_type not in allowed:
        raise HTTPException(400, "סוג הקובץ לא נתמך")

    limit = 25 * 1024 * 1024 if content_type.startswith("video/") else 8 * 1024 * 1024
    content = await file.read(limit + 1)
    if not content or len(content) > limit:
        raise HTTPException(413, "הקובץ גדול מדי או ריק")

    extensions = {
        "image/jpeg": ".jpg", "image/png": ".png",
        "image/webp": ".webp", "video/mp4": ".mp4",
        "video/webm": ".webm"
    }
    filename = user["id"] + "_" + uuid.uuid4().hex + extensions[content_type]
    destination = UPLOAD_DIR / filename
    destination.write_bytes(content)
    url = "/static/uploads/" + filename

    with db() as conn:
        ensure_profile(conn, user["id"])
        conn.execute(
            f"UPDATE user_profiles SET {column}=?, updated_at=? WHERE user_id=?",
            (url, int(time.time()), user["id"])
        )
        if kind == "banner":
            conn.execute(
                "UPDATE user_profiles SET banner_type=? WHERE user_id=?",
                ("video" if content_type.startswith("video/") else "image", user["id"])
            )
    return {"ok": True, "url": url, "type": content_type}
