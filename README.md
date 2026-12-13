# Stranger Connect — Python + WebRTC starter

A runnable random video-chat prototype with:
- FastAPI backend and WebSocket signaling
- Browser WebRTC audio/video calls
- Microphone mute and camera toggle
- Screen sharing (browser support required)
- Random one-to-one matchmaking and Next
- Text chat
- SQLite moderation: reports, admin ban/unban, report review
- Basic-auth protected admin panel

## Requirements
- Python 3.11+
- Chrome, Edge, Firefox, or Safari with WebRTC support
- Camera and microphone
- HTTPS in production. `localhost` is allowed for local testing.

## Run locally

```bash
python -m venv .venv
# Windows:
.venv\\Scripts\\activate
# macOS/Linux:
source .venv/bin/activate

pip install -r requirements.txt
```

Copy `.env.example` to `.env`, set a long unique `ADMIN_PASSWORD`, and export the variables.
For macOS/Linux:
```bash
set -a; source .env; set +a
```
For PowerShell:
```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^([^#][^=]+)=(.*)$') {
    [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process')
  }
}
```

Start:
```bash
uvicorn app.main:app --reload
```
Open http://127.0.0.1:8000 in two separate browser profiles/devices to test matchmaking.
Admin panel: http://127.0.0.1:8000/admin. Browser prompts for the username/password configured in environment variables.

## Tests
```bash
pytest -q
```

## TURN server (important for real-world reliability)
STUN alone does not work on every network. Configure a TURN service, then set:
```env
TURN_URL=turn:your-turn-host:3478
TURN_USERNAME=your-turn-username
TURN_PASSWORD=your-turn-password
```
Restart the server. Use a reputable managed TURN provider or deploy coturn. Use TLS TURN (turns:) where appropriate.

## Production checklist — do not skip
This is a prototype, not a production-ready public Omegle replacement.

1. Put it behind HTTPS/WSS using a reverse proxy (Caddy or Nginx).
2. Replace in-memory matchmaking with Redis and a distributed queue before running multiple workers.
3. Replace the browser-generated client ID with real accounts or signed, server-issued identities. Current client IDs are editable and can be reset; bans are a prototype deterrent, not robust identity enforcement.
4. Add rate limiting, CAPTCHA/abuse controls, age gating and a documented moderation/escalation process.
5. Add report evidence handling only with a clear privacy policy, user notice, access controls and retention limits. This demo deliberately does not record calls.
6. Do not store admin credentials in source code. Use environment secrets, rotate them, and restrict `/admin` at the proxy/VPN layer.
7. Set up monitoring, backups, database migrations, audit-log review and incident response.
8. Screen sharing is explicit and user-initiated. The browser displays its own sharing permission UI; the app cannot silently capture a screen.
9. Publish privacy terms, community rules, block/report flows, and emergency procedures before public launch.
10. Check local laws and platform store policies, especially for random video chat and minors.

## Architecture notes
- Python is the signaling server; audio/video flows peer-to-peer through WebRTC.
- The backend pairs two open WebSocket sessions and relays SDP/ICE messages.
- Admin routes use HTTP Basic authentication and SQLite persistence.
- The current matching queue is in process memory and is suitable only for a single development server.
