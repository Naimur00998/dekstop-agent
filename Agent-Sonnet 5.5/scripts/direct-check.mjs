#!/usr/bin/env node
// Tools + loop + approvals + API-less design. Prints PASS/FAIL/SKIP + evidence.
// Run:  node scripts/direct-check.mjs --url http://127.0.0.1:7373
// Full coverage needs AGENT_CHECK_PASSWORD (your console password, typed in YOUR shell: it is only used to
// sign in to the local console, to approve the check's own requests and to restore every setting it touched).
import http from "node:http";
import { Checker, args, http as call, prepare, waitFor } from "./lib/check-lib.mjs";

const { url, data } = args();
const c = new Checker("direct-check");
const TOOLS = ["screen_info", "list_windows", "focus_window", "place_window", "window_control", "click_at", "hover_at", "type_text", "press_keys", "read_text", "screenshot_region", "find_image", "run_shell", "request_user_action"];

const health = await call(`${url}/api/health`).catch(() => null);
if (!health || health.status !== 200) {
  c.fail("server health", `no answer from ${url}/api/health`);
  c.done();
}
c.pass("server health");

// ---- API-less design: no plan/control endpoint; the API exists ONLY behind toggle + token
let ok = true;
for (const p of ["/api/plan", "/api/execute", "/api/agent", "/api/control", "/api/bridge"]) {
  const r = await call(`${url}${p}`);
  if (r.status !== 404) ok = false;
}
c.check("no plan/control/bridge endpoint exists", ok, "GET /api/plan|execute|agent|control|bridge -> 404");
const noTok = [await call(`${url}/api/ext/tools`), await call(`${url}/api/ext/call`, { method: "POST", body: { tool: "screen_info" } }), await call(`${url}/api/mcp`, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })];
c.check("no control endpoint answers without a token", noTok.every((r) => r.status === 404 || r.status === 401), noTok.map((r) => r.status).join(","));
const badTok = await call(`${url}/api/ext/tools`, { token: "not-the-token" });
c.check("wrong token refused", badTok.status === 404 || badTok.status === 401, `status ${badTok.status}`);

const ctx = await prepare(url, data).catch((e) => {
  c.fail("prepare", e.message);
  c.done();
});

if (ctx.console && ctx.token) {
  await ctx.setSetting({ mcpEnabled: false });
  const off = await call(`${url}/api/ext/tools`, { token: ctx.token });
  const off2 = await call(`${url}/api/mcp`, { method: "POST", token: ctx.token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  c.check("toggle OFF: even a valid token gets nothing (404)", off.status === 404 && off2.status === 404, `ext ${off.status}, mcp ${off2.status}`);
  await ctx.setSetting({ mcpEnabled: true });
} else {
  c.skip("toggle OFF with valid token", "needs AGENT_CHECK_PASSWORD to flip the toggle");
}
if (!ctx.token) {
  c.skip("tool/loop/approval checks", "API access is OFF (and no AGENT_CHECK_PASSWORD). Turn on Settings > API access or set AGENT_CHECK_PASSWORD.");
  c.done();
}

try {
  // ---- 14 tools listed + callable
  const list = await call(`${url}/api/ext/tools`, { token: ctx.token });
  const names = (list.json?.tools ?? []).map((t) => t.name);
  c.check("exactly the 14 tools are exposed", names.length === 14 && TOOLS.every((t) => names.includes(t)), names.join(","));
  const mcpList = await call(`${url}/api/mcp`, { method: "POST", token: ctx.token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  c.check("MCP tools/list answers with toggle ON + token", (mcpList.json?.result?.tools ?? []).length === 14, `status ${mcpList.status}`);

  const si = await ctx.call("screen_info");
  const simulated = si.data?.simulated === true;
  c.check("screen_info", si.ok === true, JSON.stringify(si.data).slice(0, 160));
  if (simulated) console.log("NOTE  driver is SIMULATED - window/click results below are NOT live PC evidence");
  const lw = await ctx.call("list_windows");
  const wins = lw.data?.windows ?? [];
  const target = wins.find((w) => w.title !== "DesktopAgent" && !w.minimized);
  c.check("list_windows", lw.ok === true && wins.length > 0, `${wins.length} windows`);
  const tw = target ? String(target.id) : "no-such-window-xyz";

  const probes = {
    focus_window: { window: "no-such-window-xyz" },
    place_window: { window: "no-such-window-xyz" },
    window_control: { window: tw, action: "explode" },
    click_at: { window: tw, dx: 999999, dy: 5 },
    hover_at: { window: tw, dx: 999999, dy: 5 },
    type_text: { window: "no-such-window-xyz", text: "x" },
    press_keys: { window: "no-such-window-xyz", keys: "enter" },
    read_text: { window: tw, mode: "uia", max: 5 },
    screenshot_region: { window: tw, dx: 0, dy: 0, w: 8, h: 8 },
    find_image: { window: tw },
    run_shell: { command: "echo probe" },
    request_user_action: { prompt: "probe", kind: "confirm" },
  };
  for (const [tool, a] of Object.entries(probes)) {
    const r = await ctx.call(tool, a, 1);
    c.check(`tool callable: ${tool}`, typeof r.ok === "boolean" && r.status < 500, `ok=${r.ok} ${String(r.error ?? "").slice(0, 90)}`);
  }
  for (const a of await ctx.approvals()) if (ctx.console) await ctx.decide(a.id, "reject");

  // ---- rejections
  const unk = await ctx.call("format_disk", { drive: "C" });
  c.check("unknown tool rejected", unk.ok === false && /unknown tool/i.test(unk.error ?? ""), unk.error);
  if (target) {
    const oob = await ctx.call("click_at", { window: tw, dx: 999999, dy: 10 });
    c.check("out-of-bounds click rejected with the real rect", oob.ok === false && /outside/.test(oob.error ?? "") && /rect \{x:-?\d+,y:-?\d+,w:\d+,h:\d+\}/.test(oob.error ?? ""), oob.error);
    const neg = await ctx.call("click_at", { window: tw, dx: -5, dy: 10 });
    c.check("negative offset rejected (never clamped)", neg.ok === false && /outside/.test(neg.error ?? ""), neg.error);
  } else c.skip("out-of-bounds click", "no target window");
  const desk = await ctx.call("click_at", { window: simulated ? "1" : "Program Manager", dx: 5, dy: 5 });
  c.check("desktop / Program Manager hard-blocked", desk.ok === false && (!simulated || /refused/.test(desk.error ?? "")), desk.error);
  const self = await ctx.call("type_text", { window: "DesktopAgent", text: "x" });
  c.check("the agent never drives its own window", self.ok === false, self.error);

  if (simulated && target) {
    const stop = ctx.console ? ctx.autoApprove(["ui"]) : () => {};
    const r = await ctx.call("click_at", { window: tw, dx: 50, dy: 200 }, 10);
    stop();
    c.check("`changed` evidence present on click (simulated)", typeof r.data?.changed === "boolean", `changed=${r.data?.changed}`);
  } else c.skip("`changed` evidence", "live clicks are verified by the live checklist (README) - not done here to avoid clicking your real windows");

  // ---- shell guarantee
  const sh = await ctx.call("run_shell", { command: "echo should-not-run" }, 2);
  c.check("shell without approval refused (nothing ran)", sh.ok === false && sh.status === 202 && sh.data?.status === "approval_pending" && sh.data?.stdout === undefined, `status ${sh.status} ${sh.data?.status}`);
  const forged = await ctx.call("run_shell", { command: "echo x", approvalId: "deadbeefdeadbeefdeadbeefdeadbeef" });
  c.check("forged approval id refused", forged.ok === false && /forged|unknown|no such/i.test(forged.error ?? ""), forged.error);

  if (!ctx.console) {
    c.skip("approval-flow, always-approve and loop checks", "need AGENT_CHECK_PASSWORD");
  } else {
    const a1 = await ctx.shellAsk("echo one");
    c.check("dock receives the EXACT command", a1.pending?.command === "echo one" && a1.pending?.kind === "shell", `command ${JSON.stringify(a1.pending?.command)}`);
    await ctx.decide(a1.id, "approve");
    const changed = await ctx.call("run_shell", { command: "echo two", approvalId: a1.id });
    c.check("changed command needs fresh approval", changed.ok === false && /differs/.test(changed.error ?? ""), changed.error);
    const same = await ctx.call("run_shell", { command: "echo one", approvalId: a1.id });
    c.check("approved exact command runs", same.ok === true && /one/.test(same.data?.stdout ?? ""), `exit ${same.data?.exitCode} stdout ${JSON.stringify(same.data?.stdout)}`);
    const replay = await ctx.call("run_shell", { command: "echo one", approvalId: a1.id });
    c.check("approval is single-use (replay refused)", replay.ok === false && /already used/.test(replay.error ?? ""), replay.error);

    await ctx.setSetting({ alwaysApprove: true });
    const aa = await ctx.call("run_shell", { command: "echo auto" }, 2);
    c.check("always-approve ON still needs shell approval", aa.ok === false && aa.data?.status === "approval_pending", `status ${aa.status}`);
    await ctx.setSetting({ alwaysApprove: ctx.original.alwaysApprove });
    for (const a of await ctx.approvals()) await ctx.decide(a.id, "reject");

    const a2 = await ctx.shellAsk("echo sk-ABCDEFGHIJKLMNOPQRSTUVWX1234");
    const red = await a2.finish("approve");
    const out = String(red.data?.stdout ?? "");
    c.check("secrets redacted in results", red.ok === true && !out.includes("ABCDEFGHIJKLMNOP") && /redacted/.test(out), JSON.stringify(out.trim()));
    const logs = await call(`${url}/api/log`, { cookie: ctx.cookie });
    c.check("secrets redacted in the stored activity log", !JSON.stringify(logs.json).includes("ABCDEFGHIJKLMNOP"), "activity/memory scanned");

    // ---- the loop, driven by a local mock model: empty-reply retry + one tool at a time
    const reqs = [];
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "mock-1" }] }));
        const j = JSON.parse(body || "{}");
        reqs.push(j);
        const n = reqs.length - 1;
        const msg = n === 0 ? { role: "assistant", content: "" }
          : n === 1 ? { role: "assistant", content: "", tool_calls: [
              { id: "c1", type: "function", function: { name: "list_windows", arguments: "{}" } },
              { id: "c2", type: "function", function: { name: "screen_info", arguments: "{}" } } ] }
          : { role: "assistant", content: "All done." };
        res.end(JSON.stringify({ choices: [{ message: msg, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } }));
      });
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const port = srv.address().port;
    const add = await call(`${url}/api/settings`, { method: "POST", cookie: ctx.cookie, body: { action: "addProvider", name: "MockModel", baseUrl: `http://127.0.0.1:${port}/v1`, key: "mock-key-123456" } });
    const prov = (add.json?.providers ?? []).find((p) => p.baseUrl.endsWith(`:${port}/v1`));
    if (!prov) c.fail("loop check setup", JSON.stringify(add.json).slice(0, 200));
    else {
      await ctx.setSetting({ model: `${prov.id}::mock-1`, failover: false });
      const start = await call(`${url}/api/run`, { method: "POST", cookie: ctx.cookie, body: { text: "loop check: list the windows" } });
      const runId = start.json?.runId;
      let events = [];
      const fin = await waitFor(async () => {
        const r = await call(`${url}/api/run/${runId}?since=0`, { cookie: ctx.cookie });
        events = r.json?.events ?? [];
        return r.json && r.json.status !== "running" ? r.json : null;
      }, 30000);
      const toolCalls = events.filter((e) => e.type === "tool_call");
      const lastTool = (reqs[2]?.messages ?? []).filter((m) => m.role === "tool");
      const assistantCalls = (reqs[2]?.messages ?? []).filter((m) => m.tool_calls).flatMap((m) => m.tool_calls);
      c.check("model received all 14 tools", (reqs[0]?.tools ?? []).length === 14, `${(reqs[0]?.tools ?? []).length} tools`);
      c.check("empty reply retried ONCE with a correction nudge", reqs.length >= 2 && /empty/i.test(String(reqs[1]?.messages?.at(-1)?.content ?? "")), `requests=${reqs.length}`);
      c.check("one tool call at a time (extra call skipped)", toolCalls.length === 1 && toolCalls[0].tool === "list_windows" && lastTool.length === 1 && assistantCalls.length === 1, `executed ${toolCalls.length}: ${toolCalls.map((t) => t.tool).join(",")}`);
      c.check("result read before the final answer", events.findIndex((e) => e.type === "tool_result") > events.findIndex((e) => e.type === "tool_call") && events.some((e) => e.type === "final" && /All done/.test(e.text)), events.map((e) => e.type).join(">"));
      c.check("run finished", fin?.status === "done", `status ${fin?.status}`);
      if (start.json?.chatId) await call(`${url}/api/chats/${start.json.chatId}`, { method: "DELETE", cookie: ctx.cookie });
      await call(`${url}/api/settings`, { method: "POST", cookie: ctx.cookie, body: { action: "removeProvider", id: prov.id } });
    }
    srv.close();
  }
} finally {
  await ctx.restore();
}
c.done();
