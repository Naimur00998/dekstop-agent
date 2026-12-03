# Using DesktopAgent

## Chat
Type a task and press Enter. Your messages are on the right, the agent's on the left. While it works you see each tool
call, its result and timing; "Thinking" text is collapsible. **Stop** cancels the run. A task is capped at N tool
calls (Settings > General, default 24); when the cap or every approach is exhausted the agent reports what it tried.

## Approvals (the dock above the composer)
- **Allow this task to control the desktop?** - one approval per task covers bounded UI actions (focus, place, click,
  hover, type, keys, minimize/maximize/restore).
- **Run this command?** - shows the EXACT command, the working directory and a one-line explanation. "Approve this
  command only" runs that command once. Any change (even one character or another directory) needs a new approval.
- **Confirm a destructive action** - closing a window always asks; Auto-approve never covers it.
- **Secret prompt** - when a password is needed you type it in the dock. The model only receives a handle.

The header switch **Auto-approve UI actions** (default OFF, remembered on this PC) skips only the first kind.

## Models
The picker below the composer lists every model with provider, Free/Paid badge, context size and a real price in
$/million tokens (`Free`, or `price unknown` when the provider gives none). Search, provider filter, Free / Paid /
Vision filters and price sorting are built in. Screenshots are sent only to models that accept images; text-only
models work from text snapshots (UIA/OCR/ASCII brightness maps). If the selected model fails, **every free model is
tried in turn** (Settings > General, default ON); a paid model is never chosen automatically.

## Settings
General - Providers & keys (encrypted on this PC) - Usage (per-model tokens and dollars, resettable) - Web brain -
API access - Activity log - Memory.

## Web brain (optional, experimental)
Settings > Web brain: pick a provider, press **Log in** (a window opens with the provider's page - you log in
yourself), press **Check**, then switch "Use the web brain first" ON. The agent then asks that logged-in web chat
for its next action as text and still runs it through the same planner and approvals; if the page is logged out,
shows a bot check, or breaks, it says so and falls back to your API model. Every answer states which brain
answered. The provider list (URL + selectors) is editable JSON; the shipped selectors were not verified against the
live sites. Nothing is auto-solved (CAPTCHAs) and no credential is stored by this app's code.

## API / MCP for other AIs (optional, OFF by default)
Settings > API access: switch ON, copy the token. Endpoints (loopback only):
- MCP (JSON-RPC over POST): `http://127.0.0.1:7373/api/mcp` (`initialize`, `tools/list`, `tools/call`)
- HTTP: `GET /api/ext/tools`, `POST /api/ext/call {"tool":"...","args":{...},"waitSec":120}`,
  `GET /api/ext/approvals/<id>` (status only)

Send `Authorization: Bearer <token>`. With the switch OFF every one of these answers 404. UI actions from a caller need
your approval in the dock (valid 15 minutes; switching API off revokes it); shell needs per-command approval, and a
pending call returns `approval_pending` with an id - after you approve, call `run_shell` again with the same command
plus that `approvalId`. Every call is logged (tool + redacted args).

## Tray
X hides the window; the server keeps running. Tray menu: Open console / Open action log / Exit (stops the server and
frees port 7373). A second launch just focuses the open window.

## Troubleshooting
- Blank/"could not start" page: read `%LOCALAPPDATA%\DesktopAgent-Max\logs\server.log` and `launcher.log`.
- "Port 7373 is already in use": another DesktopAgent build is running - tray > Exit it.
- WebView2 missing: the console opens in your default browser and the log names the installer.
- `DESKTOPAGENT_BROWSER=1` forces the browser fallback (debug).
