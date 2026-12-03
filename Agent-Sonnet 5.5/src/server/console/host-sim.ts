/**
 * SIMULATED native host. Used only when not on Windows (or DESKTOPAGENT_SIMULATE=1)
 * so the tool layer, approvals and checks can run anywhere. Every result is
 * labelled simulated:true - it is NEVER evidence of a live PC result (section 0, rule 7).
 */
type Rect = { x: number; y: number; w: number; h: number };
type Win = { id: number; title: string; class: string; pid: number; rect: Rect; minimized: boolean; typed: string };

const G = globalThis as typeof globalThis & { __damSim?: { wins: Win[]; fg: number; seq: number } };

function st() {
  if (!G.__damSim) {
    G.__damSim = {
      fg: 1001,
      seq: 0,
      wins: [
        { id: 1, title: "Program Manager", class: "Progman", pid: 4, rect: { x: 0, y: 0, w: 2560, h: 1600 }, minimized: false, typed: "" },
        { id: 1001, title: "Untitled - Notepad", class: "Notepad", pid: 100, rect: { x: 100, y: 100, w: 800, h: 600 }, minimized: false, typed: "" },
        { id: 1002, title: "Calculator", class: "ApplicationFrameWindow", pid: 101, rect: { x: 950, y: 100, w: 400, h: 600 }, minimized: false, typed: "" },
        { id: 1003, title: "DesktopAgent", class: "WindowsForms10.Window", pid: 102, rect: { x: 50, y: 50, w: 1100, h: 750 }, minimized: false, typed: "" },
      ],
    };
  }
  return G.__damSim;
}

const isDesktop = (w: Win) => w.class === "Progman" || w.class === "WorkerW" || w.title === "Program Manager";
const isSelf = (w: Win) => w.title === "DesktopAgent";
const info = (w: Win) => ({
  id: w.id,
  title: w.title,
  class: w.class,
  pid: w.pid,
  rect: { ...w.rect },
  foreground: st().fg === w.id,
  minimized: w.minimized,
  desktop: isDesktop(w),
  self: isSelf(w),
});

function resolve(a: Record<string, unknown>): Win {
  const s = st();
  if (a.id !== undefined && a.id !== null) {
    const w = s.wins.find((x) => x.id === Number(a.id));
    if (!w) throw new Error(`no window with id ${a.id} (it may have closed - call list_windows)`);
    return w;
  }
  const t = String(a.title ?? "").toLowerCase();
  if (!t) throw new Error("window id (preferred) or title is required");
  const vis = s.wins.filter((w) => !isDesktop(w));
  const exact = vis.filter((w) => w.title.toLowerCase() === t);
  const pick = exact.length ? exact : vis.filter((w) => w.title.toLowerCase().includes(t));
  if (pick.length === 0) throw new Error(`no visible window matches title "${a.title}" (call list_windows)`);
  if (pick.length > 1) throw new Error(`ambiguous: ${pick.length} windows match "${a.title}". Use the window id.`);
  return pick[0];
}

function refuse(w: Win, input: boolean) {
  if (isDesktop(w)) {
    throw new Error(
      "refused: the desktop / Program Manager / Progman / WorkerW is not a valid target. Pick a real application window (call list_windows).",
    );
  }
  if (input && isSelf(w)) throw new Error("refused: this is the DesktopAgent console window. The agent never drives its own window.");
}

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function simCall(cmd: string, a: Record<string, unknown>): Record<string, unknown> {
  const s = st();
  try {
    const out = run(cmd, a, s);
    return { ok: true, simulated: true, ms: 1, ...out };
  } catch (e) {
    return { ok: false, simulated: true, ms: 1, error: e instanceof Error ? e.message : String(e) };
  }
}

function run(cmd: string, a: Record<string, unknown>, s: NonNullable<typeof G.__damSim>): Record<string, unknown> {
  switch (cmd) {
    case "ping":
      return {};
    case "screen_info":
      return {
        width: 2560, height: 1600, x: 0, y: 0, dpiAware: true, dpiMethod: "simulated", scale: 1.5, dpiMismatch: false,
        physicalWidth: 2560, physicalHeight: 1600, virtual: { x: 0, y: 0, w: 2560, h: 1600 }, monitors: 1,
      };
    case "list_windows":
      return { windows: s.wins.filter((w) => !isDesktop(w) && !w.minimized).map(info) };
    case "info":
      return { window: info(resolve(a)) };
    case "focus": {
      const w = resolve(a);
      refuse(w, true);
      w.minimized = false;
      s.fg = w.id;
      return { title: w.title, foreground: true, focusMs: 1, rect: { ...w.rect } };
    }
    case "place": {
      const w = resolve(a);
      refuse(w, true);
      const r = { ...w.rect };
      if (a.x !== undefined) r.x = Number(a.x);
      if (a.y !== undefined) r.y = Number(a.y);
      if (a.w !== undefined) r.w = Number(a.w);
      if (a.h !== undefined) r.h = Number(a.h);
      const minW = 200, minH = 150;
      const nw = Math.max(minW, r.w), nh = Math.max(minH, r.h);
      const clamped = nw !== r.w || nh !== r.h;
      w.rect = { x: r.x, y: r.y, w: nw, h: nh };
      return { rect: { ...w.rect }, clamped, title: w.title };
    }
    case "control": {
      const w = resolve(a);
      refuse(w, true);
      const act = String(a.action);
      if (act === "close") s.wins = s.wins.filter((x) => x.id !== w.id);
      else if (act === "minimize") w.minimized = true;
      else if (act === "maximize") w.rect = { x: 0, y: 0, w: 2560, h: 1560 };
      else if (act === "restore") w.minimized = false;
      else throw new Error(`unknown action "${act}"`);
      return { title: w.title, action: act };
    }
    case "click":
    case "hover": {
      const w = resolve(a);
      refuse(w, true);
      const dx = Number(a.dx), dy = Number(a.dy);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error("dx and dy (window-relative offsets) are required");
      s.fg = w.id;
      const r = w.rect;
      if (dx < 0 || dy < 0 || dx >= r.w || dy >= r.h) {
        throw new Error(`point (${dx},${dy}) is outside window "${w.title}" rect {x:${r.x},y:${r.y},w:${r.w},h:${r.h}}`);
      }
      return {
        changed: cmd === "click" ? dy > 40 : false, rect: { ...r }, abs: { x: r.x + dx, y: r.y + dy }, title: w.title,
        state: cmd === "hover" ? "hovered (simulated)" : undefined,
      };
    }
    case "type": {
      const w = resolve(a);
      refuse(w, true);
      s.fg = w.id;
      const text = String(a.text ?? "");
      w.typed = (a.clear ? "" : w.typed) + text;
      return { changed: text.length > 0, method: "type", chars: text.length, title: w.title };
    }
    case "keys": {
      const w = resolve(a);
      refuse(w, true);
      if (!String(a.keys ?? "")) throw new Error("keys is required");
      return { changed: true, title: w.title };
    }
    case "read": {
      const w = resolve(a);
      refuse(w, false);
      const items = [{ type: "Edit", name: "Text editor", value: w.typed, dx: 10, dy: 60, w: w.rect.w - 20, h: 400 }];
      return {
        kind: "uia", title: w.title, rect: { ...w.rect }, count: items.length, truncated: false, items,
        text: `[Edit] Text editor = ${w.typed}\n`,
      };
    }
    case "shot": {
      const w = resolve(a);
      refuse(w, false);
      const dx = Number(a.dx ?? 0), dy = Number(a.dy ?? 0);
      const cw = Number(a.w ?? w.rect.w - dx), ch = Number(a.h ?? w.rect.h - dy);
      if (dx < 0 || dy < 0 || dx + cw > w.rect.w || dy + ch > w.rect.h) {
        const r = w.rect;
        throw new Error(`region (${dx},${dy},${cw}x${ch}) is outside window "${w.title}" rect {x:${r.x},y:${r.y},w:${r.w},h:${r.h}}`);
      }
      if (cw * ch > 4_000_000) throw new Error(`region too large: ${cw * ch} px > limit 4000000 px`);
      const out: Record<string, unknown> = {
        captureId: `c${++s.seq}`, width: cw, height: ch, title: w.title, rect: { ...w.rect }, origin: { dx, dy }, captureMs: 1,
      };
      if (a.locate) {
        out.locate = {
          found: true, threshold: Number(a.threshold ?? 200), mode: a.dark ? "dark" : "bright", pixels: 24,
          centroid: { dx: dx + cw / 2, dy: dy + ch / 2 }, bbox: { dx: dx + cw / 2 - 4, dy: dy + ch / 2 - 4, w: 9, h: 9 },
          aim: { dx: Math.round(dx + cw / 2), dy: Math.round(dy + ch / 2 - 2) }, fill: 0.2, ascii: "  #  \n  #  \n#####\n  #  \n  #  \n",
        };
      }
      if (a.ascii) out.ascii = "(simulated brightness map)\n";
      if (a.image) {
        out.zoom = Number(a.zoom ?? 1);
        out.imageBase64 = PNG_1X1;
      }
      if (a.save) out.path = "/dev/null";
      return out;
    }
    case "find":
      resolve(a);
      return { matches: [], count: 0, findMs: 1, note: "simulated: no pixels exist" };
    case "ocr":
      return { text: "", words: [] };
    default:
      throw new Error(`unknown host command "${cmd}"`);
  }
}
