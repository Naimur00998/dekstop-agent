// Shared helpers for the check scripts. No secrets are printed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => {
    const i = a.indexOf(k);
    return i >= 0 && a[i + 1] ? a[i + 1] : d;
  };
  return { url: get("--url", "http://127.0.0.1:7373").replace(/\/+$/, ""), data: get("--data", dataDir()) };
}

export function dataDir() {
  if (process.env.DESKTOPAGENT_DATA) return process.env.DESKTOPAGENT_DATA;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, "DesktopAgent-Max");
  return path.join(os.homedir(), ".desktopagent-max");
}

export class Checker {
  constructor(title) {
    this.title = title;
    this.results = [];
    console.log(`== ${title} ==`);
  }
  pass(name, evidence = "") { this.results.push("PASS"); console.log(`PASS  ${name}${evidence ? `  | ${evidence}` : ""}`); }
  fail(name, evidence = "") { this.results.push("FAIL"); console.log(`FAIL  ${name}${evidence ? `  | ${evidence}` : ""}`); }
  skip(name, why) { this.results.push("SKIP"); console.log(`SKIP  ${name}  | ${why}`); }
  check(name, cond, evidence = "") { cond ? this.pass(name, evidence) : this.fail(name, evidence); }
  done() {
    const f = this.results.filter((r) => r === "FAIL").length;
    const s = this.results.filter((r) => r === "SKIP").length;
    console.log(`-- ${this.results.length - f - s} passed, ${f} failed, ${s} skipped`);
    process.exit(f ? 1 : 0);
  }
}

export async function http(url, { method = "GET", token, cookie, body, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  if (token) h.authorization = `Bearer ${token}`;
  if (cookie) h.cookie = cookie;
  const res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

export async function login(url, password) {
  const res = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
  if (!res.ok) return null;
  const sc = res.headers.getSetCookie().find((c) => c.startsWith("dam_session="));
  return sc ? sc.split(";")[0] : null;
}

/**
 * Prepare API access for the checks.
 * With AGENT_CHECK_PASSWORD (typed by the user in their own shell): signs in, turns API access ON
 * if needed, and restores every setting it touched in restore().
 * Without it: reads the token file under the data dir (works only if the user turned the API ON).
 */
export async function prepare(url, data) {
  const password = process.env.AGENT_CHECK_PASSWORD || "";
  const ctx = { url, token: null, cookie: null, console: !!password, restore: async () => {}, original: null };
  if (password) {
    ctx.cookie = await login(url, password);
    if (!ctx.cookie) throw new Error("console sign-in failed (AGENT_CHECK_PASSWORD wrong?)");
    const s = (await http(`${url}/api/settings`, { cookie: ctx.cookie })).json;
    ctx.original = { mcpEnabled: s.settings.mcpEnabled, alwaysApprove: s.settings.alwaysApprove, model: s.settings.model, failover: s.settings.failover };
    ctx.setSetting = (patch) => http(`${url}/api/settings`, { method: "PUT", cookie: ctx.cookie, body: patch });
    if (!s.settings.mcpEnabled) await ctx.setSetting({ mcpEnabled: true });
    const s2 = (await http(`${url}/api/settings`, { cookie: ctx.cookie })).json;
    ctx.token = s2.mcp.token;
    ctx.restore = async () => {
      await ctx.setSetting(ctx.original);
    };
  } else {
    try { ctx.token = fs.readFileSync(path.join(data, "mcp.token"), "utf8").trim(); } catch { ctx.token = null; }
    if (ctx.token) {
      // a token file can outlive the toggle: only treat the API as available if it really answers
      const probe = await http(`${url}/api/ext/tools`, { token: ctx.token });
      if (probe.status !== 200) ctx.token = null;
    }
  }
  ctx.call = async (tool, a = {}, waitSec) => {
    const r = await http(`${url}/api/ext/call`, { method: "POST", token: ctx.token, body: { tool, args: a, waitSec } });
    return { status: r.status, ...(r.json || {}) };
  };
  ctx.approvals = async () => (await http(`${url}/api/approvals`, { cookie: ctx.cookie })).json?.pending ?? [];
  ctx.decide = (id, decision, value) => http(`${url}/api/approvals/${id}`, { method: "POST", cookie: ctx.cookie, body: { decision, value } });
  /** auto-approve ONLY the listed kinds (never shell unless asked) while the returned stop() is not called */
  ctx.autoApprove = (kinds) => {
    let on = true;
    (async () => {
      while (on) {
        try {
          for (const a of await ctx.approvals()) if (kinds.includes(a.kind)) await ctx.decide(a.id, "approve");
        } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    return () => { on = false; };
  };
  /** Start run_shell for `command`, wait for its pending approval, and return { id, pending, finish(decision) }. */
  ctx.shellAsk = async (command, cwd) => {
    const callP = ctx.call("run_shell", { command, ...(cwd ? { cwd } : {}) }, 30);
    const pending = await waitFor(async () => (await ctx.approvals()).find((a) => a.kind === "shell" && a.command === command && (!cwd || a.cwd === cwd)), 8000);
    return {
      pending,
      id: pending?.id,
      finish: async (decision) => {
        if (pending) await ctx.decide(pending.id, decision);
        return callP;
      },
    };
  };
  return ctx;
}

export async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}
