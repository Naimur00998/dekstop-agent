# DesktopAgent (Max) v1.0.0

One Windows `.exe`. Chat-only UI. You describe a task; the chat model works **directly on your PC** through 14 local
tools (cursor, clicks, typing, windows, approved shell commands) - in the same process, with **no control API, no
plan JSON, no screenshot loop**. The console opens in the app's **own native window** (WebView2), never a browser tab.

> **Honesty note (read first).** This delivery was written without access to a Windows PC. The server, tool layer,
> approvals, loop, redaction and the three check scripts were **run and passed here against a simulated driver**
> (clearly labelled `simulated:true`). The PowerShell host (`agent/windows/agent.ps1`), the C# launcher and the
> build script were **never compiled or run here**. Nothing in this repo claims a live-PC result. Run the checks
> below on the PC and paste the output back.

## What is where

| Path | Purpose |
| --- | --- |
| `src/server/console/*` | the 14 tools, agent loop, approvals, model client, storage (SQLite), redactor, login |
| `src/app`, `src/components` | the chat UI (Next.js 16 / React 19) and its API routes |
| `agent/windows/agent.ps1` | native host: DPI v2, capture, UIA, OCR, input, windows (PowerShell 5.1) |
| `agent/launcher/Launcher.cs` | native window (WebView2), tray, single instance, web-brain host |
| `agent/launcher/Stub.cs` | single-file bootstrapper (embeds the whole app) |
| `scripts/` | `build-exe.ps1`, `set-console-password.mjs`, `smoke-check.mjs`, `direct-check.mjs`, `approval-check.mjs` |

Data lives in `%LOCALAPPDATA%\DesktopAgent-Max` (never in the package): `agent.db` (chats, memory, activity, usage),
`console.credentials` (scrypt hash only), `secrets.json` + `master.key` (encrypted provider keys), `mcp.token`,
`webbrain\` (web-brain profile), `webview2-profile\`, `logs\`.

## Setup on the PC (exact steps, in order)

1. **Prerequisites**: Windows 10/11 x64, **Node.js 22.13+** on PATH (https://nodejs.org), the **WebView2 Runtime**
   (ships with Windows 11; otherwise https://developer.microsoft.com/microsoft-edge/webview2/). No .NET SDK needed.
2. **Folder**: copy this project to `E:\Agent-Max`.
3. **Defender exclusion** (the build compiles an unsigned exe and the app drives input, so Defender/SmartScreen may
   prompt). In an **elevated** PowerShell, exclude the project folder - and the folder you run the exe from:
   ```powershell
   Add-MpPreference -ExclusionPath "E:\Agent-Max"
   ```
   (Single-file build: also exclude `%LOCALAPPDATA%\DesktopAgent-Max\cache`.) Or: Windows Security > Virus & threat
   protection > Manage settings > Exclusions > Add folder.
4. **Build** (never run two builds at once - the script refuses if DesktopAgent or port 7373 is in use):
   ```powershell
   cd E:\Agent-Max
   powershell -ExecutionPolicy Bypass -File scripts\build-exe.ps1               # folder: dist\DesktopAgent\
   powershell -ExecutionPolicy Bypass -File scripts\build-exe.ps1 -SingleFile   # + ONE file: dist\DesktopAgent.exe
   ```
   The build needs internet once to fetch the `Microsoft.Web.WebView2` NuGet package (build time only). Offline:
   put the nupkg in `vendor\` or the three DLLs in `vendor\webview2\` (the error message tells you exactly).
   It ends with `HYGIENE OK` and `DONE`; anything else is a failure with a readable reason.
5. **Console password** (hidden prompt, 12+ characters, stored as a scrypt hash only; there is no default login):
   ```powershell
   node scripts\set-console-password.mjs
   ```
6. **Start**: double-click `dist\DesktopAgent\DesktopAgent.exe` (or the single `dist\DesktopAgent.exe`, which you may
   copy alone to the Desktop). Sign in, open **Settings > Providers & keys**, paste your OpenRouter key (stored only
   on this PC, encrypted), pick a model below the composer.

`npm install` is used (never `npm ci`). The template's `package-lock.json` is not part of the package.

## Verification the user runs (paste the output back)

```powershell
npm run typecheck
npm run lint
npm run build
node scripts/smoke-check.mjs --url http://127.0.0.1:7373
node scripts/direct-check.mjs --url http://127.0.0.1:7373
node scripts/approval-check.mjs
```

The checks have **no control API to call** (by design), so they use the guarded API/MCP path. For full coverage
type your own console password into your own shell for the duration of the check (the scripts use it only to sign
in locally, approve their *own* requests, and **restore every setting they touched**):

```powershell
$env:AGENT_CHECK_PASSWORD = Read-Host "console password"   # then run the three node scripts, then:
Remove-Item Env:AGENT_CHECK_PASSWORD
```

Without it the checks run the no-password parts (API-less design, wrong token, health) and print `SKIP` with the
reason for the rest. Under a simulated driver (non-Windows) the live parts print `SKIP`.

### Live checks (real PC - report what actually happened; evidence = Settings > Activity log)

1. **Visible task, direct path** - ask: "Open Calculator, type 2+2 and tell me the result." The log must show direct
   calls (`list_windows` > `focus_window` > `type_text` > `read_text`) and **no** `screenshot_region` loop.
2. **Window task** - "Place Notepad at 100,100 size 800x600, then click 200,150 inside it; move it and click the same
   offset again." Show the observed rect and `changed`.
3. **Visual locate** - ask it to find a small "+" glyph with `screenshot_region` `locate:true` and click the `aim` point.
4. **Rejection checks** - unknown tool, out-of-bounds click, shell without approval: all must be refused (direct-check proves these through the API too).
5. **Shell approval flow** - ask for `echo hello`; the dock shows the exact command + directory; approve; change one
   character via a second request - fresh approval; turn Auto-approve ON - shell still asks.
6. **Speed** - per-tool `ms` is in the activity log. Cursor moves are direct `SetCursorPos`; no curved paths.
7. **Window checks** - own native window (no address bar); X hides to tray; second double-click focuses it; tray >
   Exit frees port 7373; login persists across restart; text is sharp at 150% scaling.

## First-run checklist

- [ ] `HYGIENE OK` printed by the build; `DesktopAgent.exe` + 3 WebView2 DLLs beside it
- [ ] `node scripts\set-console-password.mjs` done; sign-in works
- [ ] OpenRouter key saved in Settings; model list loads; default model is `deepseek/deepseek-v4.1-flash`
- [ ] `smoke-check`: `dpiMismatch === false`, windows listed, verified focus ok
- [ ] Calculator 2+2 live check passes; approval dock shows at the bottom above the composer

## Safety model (short)

Shell/file commands: **per-command approval, always**, bound to the exact command + directory, single use; the
Auto-approve switch (UI actions only) never covers shell or destructive actions (close, delete...). Secrets are typed
by you via `request_user_action`, never seen by the model, and everything passes the redactor. The agent refuses to
touch the desktop/Program Manager and never drives its own window. External AI access (MCP/HTTP) is **off by default**,
needs a token that exists only on this PC, is loopback-only, and callers can never approve for themselves.

See `USAGE.md`, `DEVIATIONS.md`, `CHANGELOG.md`, `PROGRESS.md`.
