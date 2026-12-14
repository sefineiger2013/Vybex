from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).resolve().parent
STATIC = BASE / "static"
DB_PATH = Path(os.getenv("DATABASE_PATH", "data/app.db"))
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Stranger Connect", version="1.1.0")
from app.auth import router as auth_router, current_user
app.include_router(auth_router)
app.mount("/static", StaticFiles(directory=STATIC), name="static")
security = HTTPBasic()


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db():
    with db() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS bans (
            client_id TEXT PRIMARY KEY,
            reason TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER,
            active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reporter_id TEXT NOT NULL,
            reported_id TEXT NOT NULL,
            reason TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'open'
        );
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            action TEXT NOT NULL,
            actor TEXT NOT NULL,
            target TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        """)


init_db()


def admin_auth(request: Request):
    user = current_user(request)
    if not user or user.get("role") not in ("owner", "admin"):
        raise HTTPException(403, "אין הרשאה לעמוד הניהול")
    return user["username"]



class AdminRoleIn(BaseModel):
    role: str = Field(pattern="^(user|admin)$")



class ReportIn(BaseModel):
    reporter_id: str = Field(min_length=8, max_length=80)
    reported_id: str = Field(min_length=8, max_length=80)
    reason: str = Field(min_length=2, max_length=80)
    details: str = Field(default="", max_length=1000)


class BanIn(BaseModel):
    client_id: str = Field(min_length=8, max_length=80)
    reason: str = Field(min_length=2, max_length=500)
    duration_hours: int | None = Field(default=None, ge=1, le=87600)


class ReportStatusIn(BaseModel):
    status: str = Field(pattern="^(open|reviewed|dismissed)$")


@app.get("/")
def home():
    return FileResponse(STATIC / "index.html")


@app.get("/health")
def health():
    return {"status": "ok", "version": app.version}


@app.get("/api/config")
def config():
    ice_servers: list[dict[str, Any]] = [{"urls": ["stun:stun.l.google.com:19302"]}]
    turn_url = os.getenv("TURN_URL", "").strip()
    if turn_url:
        ice_servers.append({
            "urls": [turn_url],
            "username": os.getenv("TURN_USERNAME", ""),
            "credential": os.getenv("TURN_PASSWORD", ""),
        })
    return {"iceServers": ice_servers}


@app.get("/api/check/{client_id}")
def check_ban(client_id: str):
    now = int(time.time())
    with db() as conn:
        row = conn.execute(
            "SELECT reason, expires_at FROM bans WHERE client_id=? AND active=1",
            (client_id,)
        ).fetchone()
        if row and (row["expires_at"] is None or row["expires_at"] > now):
            return {"banned": True, "reason": row["reason"], "expires_at": row["expires_at"]}
        if row:
            conn.execute("UPDATE bans SET active=0 WHERE client_id=?", (client_id,))
    return {"banned": False}


@app.post("/api/reports")
def submit_report(report: ReportIn):
    if report.reporter_id == report.reported_id:
        raise HTTPException(400, "You cannot report yourself.")
    with db() as conn:
        conn.execute(
            """INSERT INTO reports(reporter_id,reported_id,reason,details,created_at)
               VALUES(?,?,?,?,?)""",
            (report.reporter_id, report.reported_id, report.reason,
             report.details, int(time.time()))
        )
    return {"ok": True}


@app.get("/admin")
def admin_page(_: str = Depends(admin_auth)):
    return FileResponse(STATIC / "admin.html")


@app.get("/api/admin/reports")
def admin_reports(_: str = Depends(admin_auth)):
    with db() as conn:
        rows = conn.execute("SELECT * FROM reports ORDER BY created_at DESC LIMIT 300").fetchall()
    return [dict(row) for row in rows]


@app.get("/api/admin/bans")
def admin_bans(_: str = Depends(admin_auth)):
    with db() as conn:
        rows = conn.execute("SELECT * FROM bans ORDER BY created_at DESC LIMIT 300").fetchall()
    return [dict(row) for row in rows]


@app.post("/api/admin/bans")
def create_ban(payload: BanIn, request: Request, actor: str = Depends(admin_auth)):
    now = int(time.time())
    expires = now + payload.duration_hours * 3600 if payload.duration_hours else None
    with db() as conn:
        conn.execute("""
            INSERT INTO bans(client_id,reason,created_at,expires_at,active)
            VALUES(?,?,?,?,1)
            ON CONFLICT(client_id) DO UPDATE SET
              reason=excluded.reason, created_at=excluded.created_at,
              expires_at=excluded.expires_at, active=1
        """, (payload.client_id, payload.reason, now, expires))
        conn.execute(
            "INSERT INTO audit_log(action,actor,target,details,created_at) VALUES(?,?,?,?,?)",
            ("ban", actor, payload.client_id, payload.reason, now)
        )
    return {"ok": True, "expires_at": expires}


@app.delete("/api/admin/bans/{client_id}")
def lift_ban(client_id: str, actor: str = Depends(admin_auth)):
    with db() as conn:
        conn.execute("UPDATE bans SET active=0 WHERE client_id=?", (client_id,))
        conn.execute(
            "INSERT INTO audit_log(action,actor,target,details,created_at) VALUES(?,?,?,?,?)",
            ("unban", actor, client_id, "", int(time.time()))
        )
    return {"ok": True}


@app.patch("/api/admin/reports/{report_id}")
def update_report(report_id: int, payload: ReportStatusIn, actor: str = Depends(admin_auth)):
    with db() as conn:
        cur = conn.execute("UPDATE reports SET status=? WHERE id=?", (payload.status, report_id))
        if cur.rowcount == 0:
            raise HTTPException(404, "Report not found")
        conn.execute(
            "INSERT INTO audit_log(action,actor,target,details,created_at) VALUES(?,?,?,?,?)",
            ("report_status", actor, str(report_id), payload.status, int(time.time()))
        )
    return {"ok": True}



def owner_auth(request: Request):
    user = current_user(request)
    if not user or user.get("role") != "owner":
        raise HTTPException(403, "הפעולה מותרת לבעלים בלבד")
    return user["username"]


@app.get("/api/admin/users")
def admin_users(_: str = Depends(admin_auth)):
    with db() as conn:
        rows = conn.execute(
            """SELECT id, username, role, active, created_at
               FROM users ORDER BY created_at DESC LIMIT 500"""
        ).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/admin/audit")
def admin_audit(_: str = Depends(admin_auth)):
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 500"
        ).fetchall()
    return [dict(row) for row in rows]


@app.patch("/api/admin/users/{user_id}/role")
def set_user_role(
    user_id: str,
    payload: AdminRoleIn,
    actor: str = Depends(owner_auth)
):
    now = int(time.time())
    with db() as conn:
        target = conn.execute(
            "SELECT id, username, role FROM users WHERE id=?",
            (user_id,)
        ).fetchone()

        if not target:
            raise HTTPException(404, "המשתמש לא נמצא")
        if target["role"] == "owner":
            raise HTTPException(403, "אי אפשר לשנות את הרשאות הבעלים")
        if target["username"] == actor:
            raise HTTPException(400, "אי אפשר לשנות לעצמך הרשאות")

        conn.execute(
            "UPDATE users SET role=? WHERE id=?",
            (payload.role, user_id)
        )
        conn.execute(
            """INSERT INTO audit_log(action,actor,target,details,created_at)
               VALUES(?,?,?,?,?)""",
            ("role_change", actor, target["username"], payload.role, now)
        )

    return {"ok": True, "username": target["username"], "role": payload.role}


def users_blocked(account_a: str | None, account_b: str | None) -> bool:
    if not account_a or not account_b:
        return False
    with db() as conn:
        rows = conn.execute(
            """SELECT 1 FROM user_blocks
               WHERE (blocker_id=? AND blocked_id=?)
                  OR (blocker_id=? AND blocked_id=?)
               LIMIT 1""",
            (account_a, account_b, account_b, account_a)
        ).fetchone()
    return rows is not None


def websocket_account(ws: WebSocket) -> tuple[str | None, str | None]:
    token = ws.cookies.get("vybex_session")
    if not token:
        return None, None
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    with db() as conn:
        row = conn.execute(
            """SELECT users.id, users.username FROM user_sessions
               JOIN users ON users.id=user_sessions.user_id
               WHERE user_sessions.token_hash=?
                 AND user_sessions.expires_at>?
                 AND users.active=1""",
            (token_hash, int(time.time()))
        ).fetchone()
    return (row["id"], row["username"]) if row else (None, None)

class Peer:
    def __init__(self, websocket: WebSocket, peer_id: str, client_id: str, account_id: str | None = None, username: str | None = None):
        self.websocket = websocket
        self.peer_id = peer_id
        self.client_id = client_id
        self.account_id = account_id
        self.username = username
        self.room: str | None = None


class Matchmaker:
    def __init__(self):
        self.peers: dict[str, Peer] = {}
        self.waiting: list[str] = []
        self.rooms: dict[str, tuple[str, str]] = {}
        import asyncio
        self.lock = asyncio.Lock()

    async def send(self, peer_id: str, data: dict):
        peer = self.peers.get(peer_id)
        if peer:
            try:
                await peer.websocket.send_json(data)
            except Exception:
                pass

    async def add(self, ws: WebSocket, client_id: str, account_id: str | None = None, username: str | None = None) -> Peer:
        peer = Peer(ws, uuid.uuid4().hex, client_id, account_id, username)
        async with self.lock:
            self.peers[peer.peer_id] = peer
            self.waiting.append(peer.peer_id)
        return peer

    async def match(self, peer_id: str):
        pair = None
        async with self.lock:
            current = self.peers.get(peer_id)
            if not current or current.room:
                return
            partner_id = None
            skipped = []
            while self.waiting:
                candidate = self.waiting.pop(0)
                other = self.peers.get(candidate)
                if candidate == peer_id or not other or other.room:
                    continue
                if current.account_id and other.account_id and current.account_id == other.account_id:
                    skipped.append(candidate)
                    continue
                if users_blocked(current.account_id, other.account_id):
                    skipped.append(candidate)
                    continue
                partner_id = candidate
                break
            self.waiting.extend(x for x in skipped if x in self.peers and not self.peers[x].room)
            if partner_id:
                room_id = uuid.uuid4().hex
                self.rooms[room_id] = (partner_id, peer_id)
                self.peers[partner_id].room = room_id
                current.room = room_id
                pair = (partner_id, peer_id, room_id)
            elif peer_id not in self.waiting:
                self.waiting.append(peer_id)
        if pair:
            a, b, room = pair
            import asyncio
            await asyncio.gather(
                self.send(a, {"type": "matched", "room": room, "initiator": True,
                              "partner_client_id": self.peers[b].client_id,
                              "partner_account_id": self.peers[b].account_id,
                              "partner_username": self.peers[b].username}),
                self.send(b, {"type": "matched", "room": room, "initiator": False,
                              "partner_client_id": self.peers[a].client_id,
                              "partner_account_id": self.peers[a].account_id,
                              "partner_username": self.peers[a].username})
            )

    async def partner(self, peer_id: str) -> str | None:
        peer = self.peers.get(peer_id)
        if not peer or not peer.room:
            return None
        pair = self.rooms.get(peer.room)
        if not pair:
            return None
        return pair[1] if pair[0] == peer_id else pair[0]

    async def relay(self, peer_id: str, msg: dict):
        allowed = {"offer", "answer", "ice", "chat"}
        if msg.get("type") not in allowed:
            return
        target = await self.partner(peer_id)
        if not target:
            return
        kind = msg["type"]
        if kind == "chat":
            text = str(msg.get("text", "")).strip()[:1000]
            if not text:
                return
            data = {"type": "chat", "text": text}
        elif kind == "ice":
            data = {"type": "ice", "candidate": msg.get("candidate")}
        else:
            data = {"type": kind, "sdp": msg.get("sdp")}
        await self.send(target, data)

    async def next(self, peer_id: str):
        partner_id = None
        async with self.lock:
            peer = self.peers.get(peer_id)
            if not peer:
                return
            if peer.room:
                pair = self.rooms.pop(peer.room, None)
                if pair:
                    partner_id = pair[1] if pair[0] == peer_id else pair[0]
                    partner = self.peers.get(partner_id)
                    if partner:
                        partner.room = None
                        self.waiting.append(partner_id)
                peer.room = None
            self.waiting = [p for p in self.waiting if p != peer_id]
            self.waiting.append(peer_id)
        if partner_id:
            await self.send(partner_id, {"type": "partner_left"})
        await self.match(peer_id)
        if partner_id:
            await self.match(partner_id)

    async def remove(self, peer_id: str):
        partner_id = None
        async with self.lock:
            peer = self.peers.pop(peer_id, None)
            if not peer:
                return
            self.waiting = [p for p in self.waiting if p != peer_id]
            if peer.room:
                pair = self.rooms.pop(peer.room, None)
                if pair:
                    partner_id = pair[1] if pair[0] == peer_id else pair[0]
                    partner = self.peers.get(partner_id)
                    if partner:
                        partner.room = None
                        self.waiting.append(partner_id)
        if partner_id:
            await self.send(partner_id, {"type": "partner_left"})
            await self.match(partner_id)


matcher = Matchmaker()


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    client_id = ws.query_params.get("client_id", "")
    if not (8 <= len(client_id) <= 80):
        await ws.send_json({"type": "error", "message": "Invalid client identifier"})
        await ws.close(code=1008)
        return
    check = check_ban(client_id)
    if check["banned"]:
        await ws.send_json({"type": "banned", "reason": check["reason"],
                            "expires_at": check["expires_at"]})
        await ws.close(code=1008)
        return
    account_id, username = websocket_account(ws)
    peer = await matcher.add(ws, client_id, account_id, username)
    await ws.send_json({"type": "ready", "peer_id": peer.peer_id})
    await matcher.match(peer.peer_id)
    try:
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            if msg.get("type") == "next":
                await matcher.next(peer.peer_id)
            elif msg.get("type") in {"offer", "answer", "ice", "chat"}:
                await matcher.relay(peer.peer_id, msg)
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        await matcher.remove(peer.peer_id)
