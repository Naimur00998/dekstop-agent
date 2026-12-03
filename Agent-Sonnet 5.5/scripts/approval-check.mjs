#!/usr/bin/env node
// Approval store + dock rules + the shell guarantee, including replay / forgery attempts.
// Needs AGENT_CHECK_PASSWORD (your console password, typed in your own shell) to play the "user" who
// approves/rejects in the dock; without it only the no-session checks run.
import os from "node:os";
import { Checker, args, http as call, prepare } from "./lib/check-lib.mjs";

const { url, data } = args();
const c = new Checker("approval-check");

const health = await call(`${url}/api/health`).catch(() => null);
if (!health || health.status !== 200) {
  c.fail("server health", `no answer from ${url}/api/health`);
  c.done();
}

const nosess = await call(`${url}/api/approvals/00000000000000000000000000000000`, { method: "POST", body: { decision: "approve" } });
c.check("deciding an approval needs the signed-in console session", nosess.status === 401, `status ${nosess.status}`);

const ctx = await prepare(url, data).catch((e) => {
  c.fail("prepare", e.message);
  c.done();
});
if (!ctx.console) {
  c.skip("approval store checks", "set AGENT_CHECK_PASSWORD in your shell to run the rest");
  c.done();
}

try {
  const viaToken = await call(`${url}/api/approvals/00000000000000000000000000000000`, { method: "POST", token: ctx.token, body: { decision: "approve" } });
  c.check("an API token can NOT approve (callers never approve themselves)", viaToken.status === 401, `status ${viaToken.status}`);
  const unknown = await ctx.decide("00000000000000000000000000000000", "approve");
  c.check("unknown approval id refused", unknown.status === 409, `status ${unknown.status}`);

  // pending (undecided) id cannot be used
  const p = await ctx.shellAsk("echo pending-check");
  const early = await ctx.call("run_shell", { command: "echo pending-check", approvalId: p.id });
  c.check("an undecided approval id is not usable", early.ok === false && /pending, not approved/.test(early.error ?? ""), early.error);
  const rej = await p.finish("reject");
  c.check("rejected command is skipped (nothing ran)", rej.ok === false && /rejected/.test(rej.error ?? "") && rej.data?.stdout === undefined, rej.error);
  const afterRej = await ctx.call("run_shell", { command: "echo pending-check", approvalId: p.id });
  c.check("a rejected id can never be used later", afterRej.ok === false && /rejected/.test(afterRej.error ?? ""), afterRej.error);

  // cwd is part of the approval
  const tmp = os.tmpdir();
  const q = await ctx.shellAsk("echo cwd-check", tmp);
  await ctx.decide(q.id, "approve");
  const wrongCwd = await ctx.call("run_shell", { command: "echo cwd-check", cwd: os.homedir(), approvalId: q.id });
  c.check("a different working directory needs fresh approval", wrongCwd.ok === false && /differs/.test(wrongCwd.error ?? ""), wrongCwd.error);
  const rightCwd = await ctx.call("run_shell", { command: "echo cwd-check", cwd: tmp, approvalId: q.id });
  c.check("exact command + cwd runs once", rightCwd.ok === true && /cwd-check/.test(rightCwd.data?.stdout ?? ""), `exit ${rightCwd.data?.exitCode}`);
  const replay = await ctx.call("run_shell", { command: "echo cwd-check", cwd: tmp, approvalId: q.id });
  c.check("replay of a used approval refused", replay.ok === false && /already used/.test(replay.error ?? ""), replay.error);

  // a UI approval id is not a shell approval
  const wins = (await ctx.call("list_windows")).data?.windows ?? [];
  const target = wins.find((w) => w.title !== "DesktopAgent" && !w.minimized);
  if (!target) c.skip("UI / confirm approval rules", "no target window");
  else {
    await ctx.setSetting({ alwaysApprove: false });
    await ctx.setSetting({ mcpEnabled: false }); // turning the API off revokes its UI scope ...
    await ctx.setSetting({ mcpEnabled: true }); // ... so the next UI action must ask again
    const ui = await ctx.call("click_at", { window: String(target.id), dx: 5, dy: 5 }, 2);
    const uiPending = (await ctx.approvals()).find((a) => a.kind === "ui");
    c.check("UI actions ask once per task (pending, nothing clicked)", ui.ok === false && !!uiPending, `kind ${uiPending?.kind}`);
    if (uiPending) {
      const cross = await ctx.call("run_shell", { command: "echo cross", approvalId: uiPending.id });
      c.check("a UI approval id cannot be used for shell", cross.ok === false && /no such shell approval/.test(cross.error ?? ""), cross.error);
      await ctx.decide(uiPending.id, "reject");
    }
    await ctx.setSetting({ alwaysApprove: true });
    const cf = await ctx.call("window_control", { window: String(target.id), action: "close" }, 2);
    const cfPending = (await ctx.approvals()).find((a) => a.kind === "confirm");
    c.check("always-approve ON still asks to confirm destructive actions (close)", cf.ok === false && !!cfPending, `kind ${cfPending?.kind}`);
    if (cfPending) await ctx.decide(cfPending.id, "reject");
    const sh = await ctx.call("run_shell", { command: "echo auto-check" }, 2);
    c.check("always-approve ON still asks for shell approval", sh.ok === false && sh.data?.status === "approval_pending", `status ${sh.status}`);
    await ctx.setSetting({ alwaysApprove: ctx.original.alwaysApprove });
  }

  // secrets typed by the user never reach the caller
  const secret = "Zq9-secret-VALUE-77";
  const callP = ctx.call("request_user_action", { prompt: "check: type the test value", kind: "secret" }, 20);
  const ua = await (async () => {
    for (let i = 0; i < 60; i++) {
      const a = (await ctx.approvals()).find((x) => x.kind === "user_action");
      if (a) return a;
      await new Promise((r) => setTimeout(r, 120));
    }
    return null;
  })();
  c.check("secret prompt appears in the dock (masked field)", !!ua && ua.secret === true, `kind ${ua?.kind}`);
  if (ua) {
    await ctx.decide(ua.id, "approve", secret);
    const res = await callP;
    c.check("the caller gets a handle, never the value", res.ok === true && !!res.data?.secretHandle && !JSON.stringify(res).includes(secret), JSON.stringify(res.data));
    const pend = JSON.stringify(await ctx.approvals());
    const logs = JSON.stringify((await call(`${url}/api/log`, { cookie: ctx.cookie })).json);
    c.check("the secret is absent from approvals list and activity log", !pend.includes(secret) && !logs.includes(secret), "scanned");
  }
  const st = await call(`${url}/api/ext/approvals/${p.id}`, { token: ctx.token });
  c.check("API callers can read an approval status but not change it", st.status === 200 && st.json?.status === "rejected", `status ${st.json?.status}`);
  const post = await call(`${url}/api/ext/approvals/${p.id}`, { method: "POST", token: ctx.token, body: { decision: "approve" } });
  c.check("no decide route on the API", post.status === 405 || post.status === 404, `status ${post.status}`);
} finally {
  for (const a of await ctx.approvals().catch(() => [])) await ctx.decide(a.id, "reject").catch(() => {});
  await ctx.restore();
}
c.done();
