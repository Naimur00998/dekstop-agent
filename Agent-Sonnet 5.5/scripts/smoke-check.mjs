#!/usr/bin/env node
// First-run health: screenInfo sane (dpiMismatch === false), window list non-empty, verified focus works.
// Skips cleanly when the driver is simulated. Uses the guarded API (see README: set AGENT_CHECK_PASSWORD
// in your own shell, or turn API access ON in Settings first).
import { Checker, args, http, prepare } from "./lib/check-lib.mjs";

const { url, data } = args();
const c = new Checker("smoke-check");

const health = await http(`${url}/api/health`).catch(() => null);
if (!health || health.status !== 200) {
  c.fail("server health", `no answer from ${url}/api/health - is DesktopAgent running?`);
  c.done();
}
c.pass("server health", JSON.stringify(health.json));

const ctx = await prepare(url, data).catch((e) => {
  c.fail("prepare", e.message);
  c.done();
});
if (!ctx.token) {
  c.skip("screen/windows/focus", "API access is OFF and no AGENT_CHECK_PASSWORD given. Turn on Settings > API access, or set AGENT_CHECK_PASSWORD in your shell.");
  c.done();
}
const stopAuto = ctx.console ? ctx.autoApprove(["ui"]) : () => {};
try {
  const si = await ctx.call("screen_info");
  if (si.data?.simulated) {
    c.skip("screen_info / windows / focus", "driver is SIMULATED (not Windows) - this is not evidence of a live PC");
  } else {
    c.check("screen_info ok", si.ok === true, JSON.stringify(si.data));
    c.check("dpiMismatch === false", si.data?.dpiMismatch === false, `scale ${si.data?.scale}, ${si.data?.width}x${si.data?.height}, dpiMethod ${si.data?.dpiMethod}`);
    const lw = await ctx.call("list_windows");
    const wins = lw.data?.windows ?? [];
    c.check("window list non-empty", wins.length > 0, `${wins.length} windows`);
    const target = wins.find((w) => w.title !== "DesktopAgent" && !w.minimized);
    if (!target) c.skip("verified focus", "no other visible window to focus");
    else if (!ctx.console) c.skip("verified focus", "needs UI approval - set AGENT_CHECK_PASSWORD so the check can approve it");
    else {
      const f = await ctx.call("focus_window", { window: String(target.id) }, 20);
      c.check("verified focus", f.ok === true && f.data?.foreground === true, `title "${f.data?.title}" foreground=${f.data?.foreground} in ${f.data?.focusMs}ms`);
    }
  }
} finally {
  stopAuto();
  await ctx.restore();
}
c.done();
