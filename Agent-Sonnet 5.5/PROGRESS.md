# PROGRESS (resume file for a future chat)

Status: **v1.0.0 delivered, Windows parts unverified.** Update this file after every fix step.

## Done and verified (simulated driver, Linux sandbox)
- `npx tsc`, `npm run lint`, `npm run build` clean.
- Staged standalone (no `.ts`, no `.env`) starts and serves; `direct-check` 41/41, `approval-check` 18/18 PASS,
  `smoke-check` SKIP (simulated). Mock-model loop test proves: empty-reply retry once, one tool per step.

## NOT verified (needs the PC)
- `agent/windows/agent.ps1` (Add-Type compile, DPI, focus, input, UIA, OCR, find).
- `agent/launcher/Launcher.cs` + `Stub.cs` compile with csc 4.x (C# 5) and run; WebView2 window, tray, web brain.
- `scripts/build-exe.ps1` end to end (NuGet fetch, csc, hygiene, single-file).
- Live checks 1-7 in README; web-brain selectors per provider.

## Next steps when the user pastes output
1. Build errors -> fix the file named in the error, one fix per file.
2. `smoke-check` on the PC -> confirm `dpiMismatch === false`, focus works.
3. Live checks -> fix the tool or host function named in the activity log.
4. Update CHANGELOG.md, DEVIATIONS.md (decisions flagged "needs user decision") and this file.

## Key facts
- Data dir `%LOCALAPPDATA%\DesktopAgent-Max`; mutex `Global\DesktopAgent.Max.SingleInstance.v1`; port 7373.
- 14 tools in `src/server/console/tools.ts`; approvals in `approval.ts`; loop in `agent-loop.ts`.
- Host protocol: JSON lines over stdin/stdout of `agent.ps1` (`READY {screenInfo}` first line).
