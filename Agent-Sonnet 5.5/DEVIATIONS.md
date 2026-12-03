# Deviations, judgment calls, and open decisions

Format: *changed X to Y because Z*. Items marked **[needs user decision]** are the simpler option, flagged.
No deviation weakens section 0; where one touches it, it says so.

## Not verified here (no Windows access)
- `agent/windows/agent.ps1`, `agent/launcher/*.cs` and `scripts/build-exe.ps1` were **never compiled or executed** in
  this chat. They were written to C# 5 / PowerShell 5.1 rules (no `?.`, no `$""`, no `await` in catch) and
  ASCII-only. Expect to paste compiler/runtime errors back for small fixes.
- Every PASS in this repo's history came from the simulated driver (`simulated:true`). It is not live evidence.

## Stack / structure
- Changed SQLite driver choice to **`node:sqlite`** (built into Node 22.13+) because it needs no native module and no
  download. It prints an "experimental" warning in the server log.
- The Postgres/Drizzle scaffold of the starting template (`src/db`, `drizzle.config.json`) is **left in place but
  unused**; the app stores everything in SQLite on the PC. (Kept only because the hosting platform bootstraps it.)
- The win32 host is one C# class compiled by `Add-Type` inside `agent.ps1`; PowerShell only runs the JSON-line loop
  and the WinRT OCR call. Reason: fewer moving parts, faster, easier to keep correct.
- Locator: the glyph centroid is computed at native resolution (a nearest-neighbour 4x upscale gives the identical
  centroid). The **4x zoom is applied to the image returned to vision models** (`zoom` 1-4). The `aim` point is 2 px
  above the centroid (clicks land low on this PC).
- `changed:false` returns `ok:true` plus a `warning` (the action executed) and the loop treats it as a **failed
  step** (never repeated identically).
- `screenshot_region` for text-only models returns an ASCII brightness map (+ locate result) instead of pixels.

## Security-relevant (strengthening)
- The agent **refuses input to its own `DesktopAgent` window** (so it can never click its own approve button), in
  addition to the Progman/WorkerW/Program Manager hard-block (enforced in TS and again in the host).
- Hit-test failure (point belongs to another top-level window) is a refusal, never a silent click.
- Shell child processes do not inherit any `DESKTOPAGENT_*` environment variable (brain secret etc.).
- Provider keys: **AES-256-GCM with a random `master.key` file** in the data dir. This protects against casual reading
  and backups of `secrets.json`, **not** against other software running as the same Windows user (DPAPI would not
  either, without extra work). **[needs user decision: DPAPI via the host]**
- API/MCP callers get a read-only approval status route; there is **no** decide route for them. UI scope for API
  callers lasts 15 minutes and is revoked when the API is switched off or the token regenerated.

## Section 0 / Part 9.5 / 9.6 touchpoints (explicit)
- **Rule 1 (direct only)**: the only non-UI listeners are (a) the guarded MCP/HTTP API (toggle OFF by default, token,
  loopback Host check) and (b) the **launcher's loopback web-brain listener** on a random port, protected by a
  per-launch random secret passed to the server through its process environment (never written to disk). (b) is
  internal plumbing between the launcher and its own server; it exposes no tool, no plan and no desktop control, only
  "send this prompt to the logged-in page and return the text".
- **Remote API access** (9.5 "only if the user explicitly enables it") is **not implemented**: loopback only.
  **[needs user decision]**
- **Autostart** ("optional, OFF by default") is **not implemented**: it needs registry persistence, which conflicts
  with the "Defender-friendly: no registry persistence" rule. **[needs user decision]**
- Web brain provider selectors are **unverified starting points** (editable JSON); screenshots are never sent to a
  web brain (`acceptsImages:false`).

## Build
- WebView2 assemblies come from a `vendor\` folder or the NuGet package downloaded **at build time** (not at launch).
- The template's `package-lock.json` exists in the repo; it is not copied into the package and `npm install` (not `ci`)
  is used. Delete it if you want the tree lock-free.
- Single-file mode ships a small stub exe with the whole staged app as an embedded zip; the real launcher runs from a
  versioned cache folder under `%LOCALAPPDATA%\DesktopAgent-Max\cache\<id>`, reused until the exe changes; stale
  folders are removed. The mutex check runs before any extraction.

## Checks
- With no control API the checks reach the tools through the guarded API; full coverage needs your console password in
  the `AGENT_CHECK_PASSWORD` env var for the run (used only to sign in locally, approve the checks' own requests and
  restore settings). Without it they print `SKIP` with the reason.
- Live clicking is deliberately not done by the scripts (it would click your real windows): it is the live checklist.
