# Changelog

## 1.0.0 - fresh build (Agent-Max)
- New project from scratch: Next.js 16 / React 19 chat UI, in-process 14-tool layer, direct agent loop.
- Native host `agent.ps1`: DPI v2 first, verified focus, observed-rect placement, window-relative guarded
  clicks with scene-signature `changed`, UIA + OCR perception, glyph locator, template matching, desktop hard-block.
- Approvals: per-command, exact-match, single-use shell approval; one-per-task UI approval; destructive confirmation;
  user-typed secrets via handle; redactor on every output path.
- Models: OpenRouter + custom OpenAI-compatible providers; defensive pricing; per-model usage; vision gating;
  empty-reply retry; fail-over across ALL free models.
- Optional API/MCP (OFF by default, token on this PC, loopback only).
- Optional web brain via hidden WebView2 pages (provider config is editable JSON).
- Launcher: WebView2 window, tray, single instance, job object, DPI PerMonitorV2 manifest.
- Build: folder build + `-SingleFile` exe, hygiene + ASCII guards on the payload.
- Checks: `smoke-check`, `direct-check`, `approval-check` (all PASS against the simulated driver; live PC pending).
