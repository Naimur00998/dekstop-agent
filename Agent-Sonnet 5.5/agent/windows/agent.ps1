# DesktopAgent native host (PowerShell 5.1). ASCII ONLY - PS 5.1 reads BOM-less files as ANSI.
# Protocol: one JSON request per stdin line {"rid":N,"cmd":"...","args":{...}}
#           one JSON reply per stdout line. First line out: READY {screenInfo}.
# No network, no listening socket: this process only talks to its parent through stdin/stdout.
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing, System.Windows.Forms, System.Web.Extensions, UIAutomationClient, UIAutomationTypes, WindowsBase
$names = 'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'
$refs = @()
foreach ($n in $names) {
    $asm = [AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $n } | Select-Object -First 1
    if ($asm) { $refs += $asm.Location }
}

$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

public class HostError : Exception { public HostError(string m) : base(m) { } }

public static class DAHost
{
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
    delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool alt);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern uint GetDpiForSystem();
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int v);
    [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr dc, int idx);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);

    static JavaScriptSerializer ser = new JavaScriptSerializer();
    static string dpiMethod = "none";
    static Dictionary<string, Bitmap> caps = new Dictionary<string, Bitmap>();
    static List<string> capOrder = new List<string>();
    static int capSeq = 0;

    // ------------------------------------------------------------ helpers
    static Dictionary<string, object> D() { return new Dictionary<string, object>(); }
    static Dictionary<string, object> RectD(RECT r)
    {
        Dictionary<string, object> d = D();
        d["x"] = r.Left; d["y"] = r.Top; d["w"] = r.Right - r.Left; d["h"] = r.Bottom - r.Top;
        return d;
    }
    static string RectStr(RECT r) { return "{x:" + r.Left + ",y:" + r.Top + ",w:" + (r.Right - r.Left) + ",h:" + (r.Bottom - r.Top) + "}"; }
    static RECT Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
    static string S(Dictionary<string, object> a, string k)
    {
        object o; if (!a.TryGetValue(k, out o) || o == null) return "";
        return Convert.ToString(o, System.Globalization.CultureInfo.InvariantCulture);
    }
    static double N(Dictionary<string, object> a, string k, double def)
    {
        object o; if (!a.TryGetValue(k, out o) || o == null) return def;
        try { return Convert.ToDouble(o, System.Globalization.CultureInfo.InvariantCulture); } catch (Exception) { return def; }
    }
    static bool Has(Dictionary<string, object> a, string k) { object o; return a.TryGetValue(k, out o) && o != null; }
    static bool B(Dictionary<string, object> a, string k)
    {
        object o; if (!a.TryGetValue(k, out o) || o == null) return false;
        if (o is bool) return (bool)o;
        string s = Convert.ToString(o).ToLowerInvariant(); return s == "true" || s == "1";
    }
    static Dictionary<string, object> Sub(Dictionary<string, object> a, string k)
    {
        object o; if (a.TryGetValue(k, out o)) { Dictionary<string, object> d = o as Dictionary<string, object>; if (d != null) return d; }
        return null;
    }
    static string Title(IntPtr h) { StringBuilder sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
    static string ClassName(IntPtr h) { StringBuilder sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }

    static bool IsDesktopWin(IntPtr h)
    {
        if (h == GetDesktopWindow() || h == GetShellWindow()) return true;
        string c = ClassName(h);
        if (c == "Progman" || c == "WorkerW") return true;
        if (Title(h) == "Program Manager") return true;
        return false;
    }
    static bool IsSelf(IntPtr h) { return Title(h) == "DesktopAgent"; }

    static void RefuseTarget(IntPtr h, bool input)
    {
        if (IsDesktopWin(h))
            throw new HostError("refused: the desktop / Program Manager / Progman / WorkerW is not a valid target. Pick a real application window (call list_windows).");
        if (input && IsSelf(h))
            throw new HostError("refused: this is the DesktopAgent console window. The agent never drives its own window.");
    }

    static Dictionary<string, object> WinInfo(IntPtr h)
    {
        uint pid; GetWindowThreadProcessId(h, out pid);
        Dictionary<string, object> d = D();
        d["id"] = h.ToInt64(); d["title"] = Title(h); d["class"] = ClassName(h); d["pid"] = (int)pid;
        d["rect"] = RectD(Rect(h)); d["foreground"] = (GetForegroundWindow() == h); d["minimized"] = IsIconic(h);
        d["desktop"] = IsDesktopWin(h); d["self"] = IsSelf(h);
        return d;
    }

    static List<IntPtr> TopWindows()
    {
        List<IntPtr> l = new List<IntPtr>();
        EnumWindows(delegate (IntPtr h, IntPtr p)
        {
            if (!IsWindowVisible(h)) return true;
            if (IsDesktopWin(h)) return true;
            if (Title(h).Length == 0) return true;
            int cloaked = 0;
            try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch (Exception) { }
            if (cloaked != 0) return true;
            int ex = GetWindowLong(h, -20);
            if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return true;
            l.Add(h);
            return true;
        }, IntPtr.Zero);
        return l;
    }

    static IntPtr Resolve(Dictionary<string, object> a)
    {
        if (Has(a, "id"))
        {
            long id = Convert.ToInt64(N(a, "id", 0));
            IntPtr h = new IntPtr(id);
            if (!IsWindow(h)) throw new HostError("no window with id " + id + " (it may have closed - call list_windows)");
            return h;
        }
        string t = S(a, "title");
        if (t.Length == 0) throw new HostError("window id (preferred) or title is required");
        List<IntPtr> exact = new List<IntPtr>();
        List<IntPtr> part = new List<IntPtr>();
        foreach (IntPtr h in TopWindows())
        {
            string wt = Title(h);
            if (string.Equals(wt, t, StringComparison.OrdinalIgnoreCase)) exact.Add(h);
            else if (wt.IndexOf(t, StringComparison.OrdinalIgnoreCase) >= 0) part.Add(h);
        }
        List<IntPtr> pick = exact.Count > 0 ? exact : part;
        if (pick.Count == 0) throw new HostError("no visible window matches title \"" + t + "\" (call list_windows)");
        if (pick.Count > 1)
        {
            StringBuilder sb = new StringBuilder();
            foreach (IntPtr h in pick) sb.Append(" [" + h.ToInt64() + "] \"" + Title(h) + "\"");
            throw new HostError("ambiguous: " + pick.Count + " windows match \"" + t + "\":" + sb + ". Use the window id.");
        }
        return pick[0];
    }

    // ------------------------------------------------------------ init + screen
    public static string Init()
    {
        ser.MaxJsonLength = int.MaxValue;
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) dpiMethod = "PerMonitorV2"; } catch (Exception) { }
        if (dpiMethod == "none") { try { if (SetProcessDpiAwareness(2) == 0) dpiMethod = "PerMonitor"; } catch (Exception) { } }
        if (dpiMethod == "none") { try { if (SetProcessDPIAware()) dpiMethod = "SystemAware"; } catch (Exception) { } }
        return ser.Serialize(ScreenInfo());
    }

    static Dictionary<string, object> ScreenInfo()
    {
        Rectangle pb = Screen.PrimaryScreen.Bounds;
        Rectangle vs = SystemInformation.VirtualScreen;
        IntPtr dc = GetDC(IntPtr.Zero);
        int realW = GetDeviceCaps(dc, 118);
        int realH = GetDeviceCaps(dc, 117);
        int dpi = GetDeviceCaps(dc, 88);
        ReleaseDC(IntPtr.Zero, dc);
        try { uint d = GetDpiForSystem(); if (d > 0) dpi = (int)d; } catch (Exception) { }
        bool mismatch = realW > 0 && Math.Abs(pb.Width - realW) > realW * 0.02;
        Dictionary<string, object> r = D();
        r["width"] = pb.Width; r["height"] = pb.Height; r["x"] = vs.X; r["y"] = vs.Y;
        r["dpiAware"] = dpiMethod != "none"; r["dpiMethod"] = dpiMethod;
        r["scale"] = Math.Round(dpi / 96.0, 2); r["dpiMismatch"] = mismatch;
        r["physicalWidth"] = realW; r["physicalHeight"] = realH;
        Dictionary<string, object> v = D(); v["x"] = vs.X; v["y"] = vs.Y; v["w"] = vs.Width; v["h"] = vs.Height;
        r["virtual"] = v;
        r["monitors"] = Screen.AllScreens.Length;
        return r;
    }

    // ------------------------------------------------------------ focus
    static bool Focus(IntPtr h)
    {
        if (GetForegroundWindow() == h && !IsIconic(h)) return true;
        if (IsIconic(h)) { ShowWindow(h, 9); Thread.Sleep(150); }
        IntPtr fg = GetForegroundWindow();
        uint fgPid; uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out fgPid);
        uint cur = GetCurrentThreadId();
        bool attached = false;
        if (fgThread != 0 && fgThread != cur) attached = AttachThreadInput(cur, fgThread, true);
        SwitchToThisWindow(h, true);
        BringWindowToTop(h);
        SetForegroundWindow(h);
        if (attached) AttachThreadInput(cur, fgThread, false);
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 600)
        {
            if (GetForegroundWindow() == h) return true;
            Thread.Sleep(50);
        }
        return GetForegroundWindow() == h;
    }

    static void MustFocus(IntPtr h)
    {
        if (!Focus(h))
            throw new HostError("could not verify focus on \"" + Title(h) + "\" (foreground is \"" + Title(GetForegroundWindow()) + "\"). The window may be elevated or blocked.");
    }

    // ------------------------------------------------------------ capture + signature
    static Bitmap Capture(Rectangle rc)
    {
        Bitmap bmp = new Bitmap(rc.Width, rc.Height, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bmp)) { g.CopyFromScreen(rc.Left, rc.Top, 0, 0, rc.Size); }
        return bmp;
    }

    static Rectangle ToRect(RECT r) { return new Rectangle(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top); }

    // Scene signature: sample every 4th pixel, FNV-1a hash.
    static ulong Sig(RECT r)
    {
        Rectangle rc = Rectangle.Intersect(ToRect(r), SystemInformation.VirtualScreen);
        if (rc.Width < 4 || rc.Height < 4) return 0;
        using (Bitmap bmp = Capture(rc))
        {
            BitmapData bd = bmp.LockBits(new Rectangle(0, 0, rc.Width, rc.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                ulong hsh = 14695981039346656037UL;
                byte[] row = new byte[rc.Width * 4];
                for (int y = 0; y < rc.Height; y += 4)
                {
                    Marshal.Copy(new IntPtr(bd.Scan0.ToInt64() + (long)y * bd.Stride), row, 0, row.Length);
                    for (int x = 0; x < rc.Width; x += 4)
                    {
                        int i = x * 4;
                        hsh ^= row[i]; hsh *= 1099511628211UL;
                        hsh ^= row[i + 1]; hsh *= 1099511628211UL;
                        hsh ^= row[i + 2]; hsh *= 1099511628211UL;
                    }
                }
                return hsh;
            }
            finally { bmp.UnlockBits(bd); }
        }
    }

    static bool WaitChanged(RECT r, ulong before, int timeoutMs)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (true)
        {
            Thread.Sleep(80);
            if (Sig(r) != before) return true;
            if (sw.ElapsedMilliseconds >= timeoutMs) return false;
        }
    }

    // ------------------------------------------------------------ input primitives
    static void Send(List<INPUT> list)
    {
        int i = 0;
        while (i < list.Count)
        {
            int n = Math.Min(64, list.Count - i);
            INPUT[] chunk = list.GetRange(i, n).ToArray();
            uint sent = SendInput((uint)n, chunk, Marshal.SizeOf(typeof(INPUT)));
            if (sent != (uint)n) throw new HostError("SendInput delivered " + sent + "/" + n + " events (blocked: the target window may be elevated - UIPI)");
            i += n;
        }
    }
    static INPUT KeyIn(ushort vk, ushort scan, uint flags)
    {
        INPUT inp = new INPUT(); inp.type = 1; inp.u.ki.wVk = vk; inp.u.ki.wScan = scan; inp.u.ki.dwFlags = flags;
        return inp;
    }
    static INPUT MouseIn(uint flags, int x, int y)
    {
        INPUT inp = new INPUT(); inp.type = 0; inp.u.mi.dx = x; inp.u.mi.dy = y; inp.u.mi.dwFlags = flags;
        return inp;
    }

    static ushort VkOf(string k)
    {
        switch (k)
        {
            case "ctrl": case "control": return 0x11;
            case "shift": return 0x10;
            case "alt": return 0x12;
            case "win": case "windows": case "meta": return 0x5B;
            case "enter": case "return": return 0x0D;
            case "tab": return 0x09;
            case "esc": case "escape": return 0x1B;
            case "space": return 0x20;
            case "backspace": return 0x08;
            case "delete": case "del": return 0x2E;
            case "insert": return 0x2D;
            case "home": return 0x24;
            case "end": return 0x23;
            case "pageup": case "pgup": return 0x21;
            case "pagedown": case "pgdn": return 0x22;
            case "left": return 0x25;
            case "up": return 0x26;
            case "right": return 0x27;
            case "down": return 0x28;
            case "plus": case "equals": return 0xBB;
            case "minus": return 0xBD;
            case "comma": return 0xBC;
            case "period": return 0xBE;
            case "slash": return 0xBF;
        }
        if (k.Length == 1)
        {
            char c = k[0];
            if (c >= 'a' && c <= 'z') return (ushort)(c - 'a' + 0x41);
            if (c >= '0' && c <= '9') return (ushort)c;
        }
        if (k.Length >= 2 && k[0] == 'f')
        {
            int n; if (int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 12) return (ushort)(0x6F + n);
        }
        throw new HostError("unknown key \"" + k + "\"");
    }
    static bool IsExt(ushort vk)
    {
        return vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 || vk == 0x24 || vk == 0x23 || vk == 0x21 || vk == 0x22 || vk == 0x2D || vk == 0x2E || vk == 0x5B;
    }
    static bool IsMod(ushort vk) { return vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B; }

    static void Combo(string combo)
    {
        string[] parts = combo.ToLowerInvariant().Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) throw new HostError("empty key combination");
        List<ushort> mods = new List<ushort>();
        List<ushort> main = new List<ushort>();
        foreach (string p in parts) { ushort vk = VkOf(p.Trim()); if (IsMod(vk)) mods.Add(vk); else main.Add(vk); }
        List<INPUT> l = new List<INPUT>();
        foreach (ushort m in mods) l.Add(KeyIn(m, 0, IsExt(m) ? 1u : 0u));
        foreach (ushort k in main) { l.Add(KeyIn(k, 0, IsExt(k) ? 1u : 0u)); l.Add(KeyIn(k, 0, (IsExt(k) ? 1u : 0u) | 2u)); }
        for (int i = mods.Count - 1; i >= 0; i--) l.Add(KeyIn(mods[i], 0, (IsExt(mods[i]) ? 1u : 0u) | 2u));
        Send(l);
    }

    static void TypeUnicode(string text)
    {
        List<INPUT> l = new List<INPUT>();
        foreach (char c in text)
        {
            if (c == '\r') continue;
            if (c == '\n') { l.Add(KeyIn(0x0D, 0, 0)); l.Add(KeyIn(0x0D, 0, 2)); continue; }
            if (c == '\t') { l.Add(KeyIn(0x09, 0, 0)); l.Add(KeyIn(0x09, 0, 2)); continue; }
            l.Add(KeyIn(0, c, 4)); l.Add(KeyIn(0, c, 4 | 2));
        }
        Send(l);
    }

    static void MouseButton(string button, int count, string method, int ax, int ay)
    {
        uint down = button == "right" ? 0x8u : 0x2u;
        uint up = button == "right" ? 0x10u : 0x4u;
        for (int i = 0; i < count; i++)
        {
            if (method == "sendinput")
            {
                Rectangle vs = SystemInformation.VirtualScreen;
                int nx = (int)((ax - vs.X) * 65535.0 / Math.Max(1, vs.Width - 1));
                int ny = (int)((ay - vs.Y) * 65535.0 / Math.Max(1, vs.Height - 1));
                uint basef = 0x8000u | 0x4000u;
                List<INPUT> l = new List<INPUT>();
                l.Add(MouseIn(basef | 0x1u | down, nx, ny));
                Send(l);
                Thread.Sleep(80);
                l = new List<INPUT>();
                l.Add(MouseIn(basef | up, nx, ny));
                Send(l);
            }
            else
            {
                mouse_event(down, 0, 0, 0, UIntPtr.Zero);
                Thread.Sleep(80);
                mouse_event(up, 0, 0, 0, UIntPtr.Zero);
            }
            if (i + 1 < count) Thread.Sleep(60);
        }
    }

    // ------------------------------------------------------------ commands
    static Dictionary<string, object> ListWindows()
    {
        List<object> l = new List<object>();
        foreach (IntPtr h in TopWindows()) l.Add(WinInfo(h));
        Dictionary<string, object> r = D(); r["windows"] = l; return r;
    }

    static Dictionary<string, object> FocusCmd(Dictionary<string, object> a)
    {
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        Stopwatch sw = Stopwatch.StartNew();
        bool ok = Focus(h);
        Dictionary<string, object> r = D();
        r["ok"] = ok; r["title"] = Title(h); r["foreground"] = (GetForegroundWindow() == h); r["focusMs"] = sw.ElapsedMilliseconds;
        r["rect"] = RectD(Rect(h));
        if (!ok) r["error"] = "focus not verified: foreground is \"" + Title(GetForegroundWindow()) + "\"";
        return r;
    }

    static Dictionary<string, object> PlaceCmd(Dictionary<string, object> a)
    {
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        if (IsIconic(h) || IsZoomed(h)) { ShowWindow(h, 9); Thread.Sleep(150); }
        RECT cur = Rect(h);
        bool hasX = Has(a, "x"), hasY = Has(a, "y"), hasW = Has(a, "w"), hasH = Has(a, "h");
        int x = (int)N(a, "x", cur.Left), y = (int)N(a, "y", cur.Top);
        int w = (int)N(a, "w", cur.Right - cur.Left), hh = (int)N(a, "h", cur.Bottom - cur.Top);
        uint flags = 0x10;
        if (!(hasX || hasY)) flags |= 2;
        if (!(hasW || hasH)) flags |= 1;
        IntPtr after = IntPtr.Zero;
        if (Has(a, "topmost")) after = new IntPtr(B(a, "topmost") ? -1 : -2); else flags |= 4;
        SetWindowPos(h, after, x, y, w, hh, flags);
        Thread.Sleep(120);
        RECT obs = Rect(h);
        bool clamped = false;
        if ((hasX || hasY) && (Math.Abs(obs.Left - x) > 2 || Math.Abs(obs.Top - y) > 2)) clamped = true;
        if ((hasW || hasH) && (Math.Abs((obs.Right - obs.Left) - w) > 2 || Math.Abs((obs.Bottom - obs.Top) - hh) > 2)) clamped = true;
        Dictionary<string, object> r = D();
        r["ok"] = true; r["rect"] = RectD(obs); r["clamped"] = clamped; r["title"] = Title(h);
        return r;
    }

    static Dictionary<string, object> ControlCmd(Dictionary<string, object> a)
    {
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        string act = S(a, "action").ToLowerInvariant();
        string title = Title(h);
        if (act == "minimize") ShowWindow(h, 6);
        else if (act == "maximize") ShowWindow(h, 3);
        else if (act == "restore") ShowWindow(h, 9);
        else if (act == "close") PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
        else throw new HostError("unknown action \"" + act + "\" (minimize|maximize|restore|close)");
        Thread.Sleep(150);
        Dictionary<string, object> r = D();
        r["ok"] = true; r["title"] = title; r["action"] = act;
        if (act != "close" && IsWindow(h)) r["rect"] = RectD(Rect(h));
        return r;
    }

    static Dictionary<string, object> Pointer(Dictionary<string, object> a, bool click)
    {
        Stopwatch sw = Stopwatch.StartNew();
        Dictionary<string, object> timings = D();
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        double dx = N(a, "dx", double.NaN), dy = N(a, "dy", double.NaN);
        if (double.IsNaN(dx) || double.IsNaN(dy)) throw new HostError("dx and dy (window-relative offsets) are required");
        MustFocus(h);
        timings["focusMs"] = sw.ElapsedMilliseconds;
        RECT r = Rect(h);
        int w = r.Right - r.Left, hh = r.Bottom - r.Top;
        if (dx < 0 || dy < 0 || dx >= w || dy >= hh)
            throw new HostError("point (" + dx + "," + dy + ") is outside window \"" + Title(h) + "\" rect " + RectStr(r));
        int ax = r.Left + (int)Math.Round(dx), ay = r.Top + (int)Math.Round(dy);
        POINT pt; pt.X = ax; pt.Y = ay;
        IntPtr hit = WindowFromPoint(pt);
        IntPtr root = hit == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hit, 2);
        if (root != h && (root == IntPtr.Zero || GetAncestor(root, 3) != h))
            throw new HostError("hit-test failed: the point belongs to \"" + (root == IntPtr.Zero ? "(nothing)" : Title(root)) + "\", not to \"" + Title(h) + "\" (another window covers it). Refused.");
        ulong before = Sig(r);
        bool changed;
        if (click)
        {
            SetCursorPos(ax, ay);
            Thread.Sleep(120);
            string button = S(a, "button").ToLowerInvariant();
            int count = (int)N(a, "count", 1); if (count < 1) count = 1; if (count > 2) count = 2;
            MouseButton(button == "right" ? "right" : "left", count, S(a, "method").ToLowerInvariant(), ax, ay);
            changed = WaitChanged(r, before, 700);
        }
        else
        {
            Rectangle vs = SystemInformation.VirtualScreen;
            int awayX = (ax + 400 < vs.Right) ? ax + 400 : ax - 400;
            SetCursorPos(awayX, ay);
            Thread.Sleep(250);
            SetCursorPos(ax, ay);
            Thread.Sleep(600);
            changed = Sig(r) != before;
        }
        timings["totalMs"] = sw.ElapsedMilliseconds;
        Dictionary<string, object> res = D();
        res["ok"] = true; res["changed"] = changed; res["rect"] = RectD(r);
        Dictionary<string, object> abs = D(); abs["x"] = ax; abs["y"] = ay; res["abs"] = abs;
        res["title"] = Title(h); res["timings"] = timings;
        if (!click) res["state"] = "hovered; foreground=\"" + Title(GetForegroundWindow()) + "\"";
        return res;
    }

    static Dictionary<string, object> TypeCmd(Dictionary<string, object> a)
    {
        Stopwatch sw = Stopwatch.StartNew();
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        string text = S(a, "text");
        if (text.Length == 0 && !B(a, "clear")) throw new HostError("text is required");
        MustFocus(h);
        RECT r = Rect(h);
        ulong before = Sig(r);
        if (GetForegroundWindow() != h) throw new HostError("focus lost before typing - refused");
        if (B(a, "clear")) { Combo("ctrl+a"); Thread.Sleep(30); }
        string method = S(a, "method").ToLowerInvariant();
        if (method == "") method = text.Length > 200 ? "paste" : "type";
        if (text.Length > 0)
        {
            if (method == "paste")
            {
                bool set = false;
                for (int i = 0; i < 5 && !set; i++)
                {
                    try { Clipboard.SetText(text); set = true; } catch (Exception) { Thread.Sleep(60); }
                }
                if (!set) throw new HostError("clipboard busy - could not paste");
                Combo("ctrl+v");
            }
            else TypeUnicode(text);
        }
        bool changed = WaitChanged(r, before, 700);
        Dictionary<string, object> res = D();
        res["ok"] = true; res["changed"] = changed; res["method"] = method; res["chars"] = text.Length;
        res["title"] = Title(h); res["totalMs"] = sw.ElapsedMilliseconds;
        return res;
    }

    static Dictionary<string, object> KeysCmd(Dictionary<string, object> a)
    {
        IntPtr h = Resolve(a);
        RefuseTarget(h, true);
        string keys = S(a, "keys");
        if (keys.Length == 0) throw new HostError("keys is required (e.g. \"ctrl+a\", \"enter\", \"ctrl+l ctrl+a\")");
        MustFocus(h);
        RECT r = Rect(h);
        ulong before = Sig(r);
        foreach (string combo in keys.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries))
        {
            if (GetForegroundWindow() != h) throw new HostError("focus lost before sending keys - refused");
            Combo(combo);
            Thread.Sleep(30);
        }
        bool changed = WaitChanged(r, before, 500);
        Dictionary<string, object> res = D();
        res["ok"] = true; res["changed"] = changed; res["title"] = Title(h);
        return res;
    }

    static Dictionary<string, object> ReadCmd(Dictionary<string, object> a)
    {
        IntPtr h = Resolve(a);
        RefuseTarget(h, false);
        RECT wr = Rect(h);
        int max = (int)N(a, "max", 300); if (max > 600) max = 600; if (max < 1) max = 1;
        AutomationElement root = AutomationElement.FromHandle(h);
        List<object> items = new List<object>();
        StringBuilder text = new StringBuilder();
        TreeWalker tw = TreeWalker.ControlViewWalker;
        Queue<AutomationElement> q = new Queue<AutomationElement>();
        q.Enqueue(root);
        Stopwatch sw = Stopwatch.StartNew();
        int visited = 0; bool truncated = false;
        while (q.Count > 0)
        {
            if (sw.ElapsedMilliseconds > 4000 || visited >= 2500) { truncated = true; break; }
            AutomationElement el = q.Dequeue();
            visited++;
            try
            {
                AutomationElement.AutomationElementInformation cur = el.Current;
                string name = cur.Name == null ? "" : cur.Name;
                string type = cur.ControlType.ProgrammaticName.Replace("ControlType.", "");
                string val = "";
                if (cur.IsPassword) val = "[password field]";
                else
                {
                    object pat;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) val = ((ValuePattern)pat).Current.Value;
                }
                if (!cur.IsOffscreen && (name.Length > 0 || (val != null && val.Length > 0)) && items.Count < max)
                {
                    System.Windows.Rect br = cur.BoundingRectangle;
                    Dictionary<string, object> it = D();
                    it["type"] = type; it["name"] = name;
                    if (val != null && val.Length > 0) it["value"] = val;
                    if (cur.AutomationId != null && cur.AutomationId.Length > 0) it["autoId"] = cur.AutomationId;
                    if (!br.IsEmpty)
                    {
                        it["dx"] = (int)(br.X - wr.Left); it["dy"] = (int)(br.Y - wr.Top);
                        it["w"] = (int)br.Width; it["h"] = (int)br.Height;
                    }
                    items.Add(it);
                    text.Append("[" + type + "] " + name);
                    if (val != null && val.Length > 0) text.Append(" = " + val);
                    text.Append("\n");
                }
                AutomationElement c = tw.GetFirstChild(el);
                while (c != null) { q.Enqueue(c); c = tw.GetNextSibling(c); }
            }
            catch (Exception) { }
        }
        Dictionary<string, object> res = D();
        res["ok"] = true; res["kind"] = "uia"; res["title"] = Title(h); res["rect"] = RectD(wr);
        res["count"] = items.Count; res["truncated"] = truncated; res["items"] = items;
        string t = text.ToString();
        res["text"] = t.Length > 8000 ? t.Substring(0, 8000) : t;
        if (items.Count == 0) res["hint"] = "no UIA text exposed by this window (custom-drawn / Chromium?). Try mode ocr, then screenshot_region with locate.";
        res["readMs"] = sw.ElapsedMilliseconds;
        return res;
    }

    // ------------------------------------------------------------ screenshot / locate / find
    static string RampChar(double v)
    {
        string ramp = " .:-=+*#%@";
        int i = (int)(v * (ramp.Length - 1) + 0.5); if (i < 0) i = 0; if (i >= ramp.Length) i = ramp.Length - 1;
        return ramp.Substring(i, 1);
    }

    static byte[] Gray(Bitmap bmp, Rectangle area, out int w, out int h)
    {
        w = area.Width; h = area.Height;
        byte[] g = new byte[w * h];
        BitmapData bd = bmp.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            byte[] row = new byte[w * 4];
            for (int y = 0; y < h; y++)
            {
                Marshal.Copy(new IntPtr(bd.Scan0.ToInt64() + (long)y * bd.Stride), row, 0, row.Length);
                for (int x = 0; x < w; x++)
                {
                    int i = x * 4;
                    g[y * w + x] = (byte)((row[i + 2] * 299 + row[i + 1] * 587 + row[i] * 114) / 1000);
                }
            }
        }
        finally { bmp.UnlockBits(bd); }
        return g;
    }

    static string AsciiLuma(byte[] g, int w, int h, int cols, int rows)
    {
        if (cols > w) cols = w; if (rows > h) rows = h;
        StringBuilder sb = new StringBuilder();
        for (int ry = 0; ry < rows; ry++)
        {
            int y0 = ry * h / rows, y1 = Math.Max(y0 + 1, (ry + 1) * h / rows);
            for (int cx = 0; cx < cols; cx++)
            {
                int x0 = cx * w / cols, x1 = Math.Max(x0 + 1, (cx + 1) * w / cols);
                long sum = 0; int n = 0;
                for (int y = y0; y < y1 && y < h; y++) for (int x = x0; x < x1 && x < w; x++) { sum += g[y * w + x]; n++; }
                sb.Append(RampChar(n == 0 ? 0 : (sum / (double)n) / 255.0));
            }
            sb.Append("\n");
        }
        return sb.ToString();
    }

    static Dictionary<string, object> Locate(byte[] g, int w, int h, int thr, bool dark, int offDx, int offDy)
    {
        long count = 0, sx = 0, sy = 0;
        int minX = w, minY = h, maxX = -1, maxY = -1;
        bool[] on = new bool[w * h];
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++)
            {
                int v = g[y * w + x];
                bool hit = dark ? v <= thr : v >= thr;
                if (!hit) continue;
                on[y * w + x] = true; count++; sx += x; sy += y;
                if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
        Dictionary<string, object> r = D();
        r["threshold"] = thr; r["mode"] = dark ? "dark" : "bright";
        if (count == 0)
        {
            r["found"] = false;
            r["hint"] = "no glyph pixels. Widen the region ONCE and lower the threshold ONCE, then declare the element absent.";
            return r;
        }
        double cx0 = sx / (double)count, cy0 = sy / (double)count;
        int bw = maxX - minX + 1, bh = maxY - minY + 1;
        r["found"] = true; r["pixels"] = count;
        Dictionary<string, object> c = D(); c["dx"] = Math.Round(offDx + cx0, 1); c["dy"] = Math.Round(offDy + cy0, 1); r["centroid"] = c;
        Dictionary<string, object> bb = D(); bb["dx"] = offDx + minX; bb["dy"] = offDy + minY; bb["w"] = bw; bb["h"] = bh; r["bbox"] = bb;
        // aim slightly HIGHER than the visual centre (clicks land a bit low on this PC)
        Dictionary<string, object> aim = D(); aim["dx"] = Math.Round(offDx + cx0, 0); aim["dy"] = Math.Round(offDy + cy0 - 2, 0); r["aim"] = aim;
        r["fill"] = Math.Round(count / (double)(bw * bh), 2);
        int cols = Math.Min(bw, 48), rows = Math.Min(bh, 24);
        StringBuilder sb = new StringBuilder();
        for (int ry = 0; ry < rows; ry++)
        {
            int y0 = minY + ry * bh / rows, y1 = Math.Max(y0 + 1, minY + (ry + 1) * bh / rows);
            for (int cx = 0; cx < cols; cx++)
            {
                int x0 = minX + cx * bw / cols, x1 = Math.Max(x0 + 1, minX + (cx + 1) * bw / cols);
                int n = 0, t = 0;
                for (int y = y0; y < y1 && y < h; y++) for (int x = x0; x < x1 && x < w; x++) { t++; if (on[y * w + x]) n++; }
                sb.Append(t == 0 ? " " : RampChar(n / (double)t));
            }
            sb.Append("\n");
        }
        r["ascii"] = sb.ToString();
        return r;
    }

    static string NewCapId(Bitmap bmp)
    {
        capSeq++;
        string id = "c" + capSeq;
        caps[id] = bmp; capOrder.Add(id);
        while (capOrder.Count > 8) { string old = capOrder[0]; capOrder.RemoveAt(0); caps[old].Dispose(); caps.Remove(old); }
        return id;
    }

    static string Png(Bitmap src, int zoom)
    {
        Bitmap use = src; bool own = false;
        if (zoom > 1)
        {
            use = new Bitmap(src.Width * zoom, src.Height * zoom, PixelFormat.Format32bppArgb); own = true;
            using (Graphics g = Graphics.FromImage(use))
            {
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.DrawImage(src, new Rectangle(0, 0, use.Width, use.Height), new Rectangle(0, 0, src.Width, src.Height), GraphicsUnit.Pixel);
            }
        }
        try { using (MemoryStream ms = new MemoryStream()) { use.Save(ms, ImageFormat.Png); return Convert.ToBase64String(ms.ToArray()); } }
        finally { if (own) use.Dispose(); }
    }

    static Rectangle RegionOf(IntPtr h, Dictionary<string, object> a, long maxPixels, out RECT wr)
    {
        wr = Rect(h);
        if (IsIconic(h)) throw new HostError("window \"" + Title(h) + "\" is minimized - restore/focus it first");
        int ww = wr.Right - wr.Left, wh = wr.Bottom - wr.Top;
        int dx = (int)N(a, "dx", 0), dy = (int)N(a, "dy", 0);
        int w = (int)N(a, "w", ww - dx), hh = (int)N(a, "h", wh - dy);
        if (dx < 0 || dy < 0 || w <= 0 || hh <= 0 || dx + w > ww || dy + hh > wh)
            throw new HostError("region (" + dx + "," + dy + "," + w + "x" + hh + ") is outside window \"" + Title(h) + "\" rect " + RectStr(wr));
        if ((long)w * hh > maxPixels) throw new HostError("region too large: " + ((long)w * hh) + " px > limit " + maxPixels + " px");
        Rectangle abs = new Rectangle(wr.Left + dx, wr.Top + dy, w, hh);
        Rectangle vis = Rectangle.Intersect(abs, SystemInformation.VirtualScreen);
        if (vis != abs) throw new HostError("region is partly off-screen (window rect " + RectStr(wr) + "); place_window it on screen first");
        return abs;
    }

    static Dictionary<string, object> ShotCmd(Dictionary<string, object> a)
    {
        Stopwatch sw = Stopwatch.StartNew();
        IntPtr h = Resolve(a);
        RefuseTarget(h, false);
        RECT wr;
        Rectangle abs = RegionOf(h, a, 4000000, out wr);
        int dx = abs.Left - wr.Left, dy = abs.Top - wr.Top;
        Bitmap bmp = Capture(abs);
        string capId = NewCapId(bmp);
        Dictionary<string, object> res = D();
        res["ok"] = true; res["captureId"] = capId; res["width"] = bmp.Width; res["height"] = bmp.Height;
        res["title"] = Title(h); res["rect"] = RectD(wr);
        Dictionary<string, object> org = D(); org["dx"] = dx; org["dy"] = dy; res["origin"] = org;
        res["captureMs"] = sw.ElapsedMilliseconds;
        if (B(a, "locate") || B(a, "ascii"))
        {
            int gw, gh; byte[] g = Gray(bmp, new Rectangle(0, 0, bmp.Width, bmp.Height), out gw, out gh);
            if (B(a, "locate")) res["locate"] = Locate(g, gw, gh, (int)N(a, "threshold", 200), B(a, "dark"), dx, dy);
            if (B(a, "ascii")) res["ascii"] = AsciiLuma(g, gw, gh, 64, 24);
        }
        if (B(a, "image"))
        {
            int zoom = (int)N(a, "zoom", 1); if (zoom < 1) zoom = 1; if (zoom > 4) zoom = 4;
            while (zoom > 1 && (long)bmp.Width * zoom * bmp.Height * zoom > 4000000) zoom--;
            res["zoom"] = zoom; res["imageBase64"] = Png(bmp, zoom);
        }
        if (B(a, "save"))
        {
            string path = Path.Combine(Path.GetTempPath(), "da-ocr-" + Guid.NewGuid().ToString("N") + ".png");
            bmp.Save(path, ImageFormat.Png);
            res["path"] = path;
        }
        res["totalMs"] = sw.ElapsedMilliseconds;
        return res;
    }

    static Dictionary<string, object> FindCmd(Dictionary<string, object> a)
    {
        Stopwatch sw = Stopwatch.StartNew();
        IntPtr h = Resolve(a);
        RefuseTarget(h, false);
        Dictionary<string, object> reg = Sub(a, "region");
        if (reg == null) reg = a;
        RECT wr;
        Rectangle abs = RegionOf(h, reg, 1000000, out wr);
        int offDx = abs.Left - wr.Left, offDy = abs.Top - wr.Top;
        byte[] tg; int tw, th;
        string tid = S(a, "templateCaptureId");
        string tb64 = S(a, "templateBase64");
        if (tid.Length > 0)
        {
            Bitmap src; if (!caps.TryGetValue(tid, out src)) throw new HostError("unknown templateCaptureId \"" + tid + "\" (captures are kept for the last 8 screenshots)");
            Dictionary<string, object> tr = Sub(a, "templateRect");
            if (tr == null) throw new HostError("templateRect {x,y,w,h} (inside that capture) is required");
            Rectangle rc = new Rectangle((int)N(tr, "x", 0), (int)N(tr, "y", 0), (int)N(tr, "w", 0), (int)N(tr, "h", 0));
            if (rc.Width <= 0 || rc.Height <= 0 || rc.Right > src.Width || rc.Bottom > src.Height) throw new HostError("templateRect is outside the capture (" + src.Width + "x" + src.Height + ")");
            tg = Gray(src, rc, out tw, out th);
        }
        else if (tb64.Length > 0)
        {
            using (MemoryStream ms = new MemoryStream(Convert.FromBase64String(tb64)))
            using (Bitmap tb = new Bitmap(ms))
            using (Bitmap t32 = new Bitmap(tb.Width, tb.Height, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(t32)) { g.DrawImage(tb, 0, 0, tb.Width, tb.Height); }
                tg = Gray(t32, new Rectangle(0, 0, t32.Width, t32.Height), out tw, out th);
            }
        }
        else throw new HostError("template required: templateCaptureId + templateRect, or templateBase64");
        if (tw > 200 || th > 200 || tw < 3 || th < 3) throw new HostError("template must be 3..200 px per side (got " + tw + "x" + th + ")");
        int W, H; byte[] rg; using (Bitmap bmp = Capture(abs)) { rg = Gray(bmp, new Rectangle(0, 0, bmp.Width, bmp.Height), out W, out H); }
        if (tw > W || th > H) throw new HostError("template is larger than the region");
        double thr = N(a, "threshold", 0.9);
        int stride = 4;
        int nSamples = ((tw + stride - 1) / stride) * ((th + stride - 1) / stride);
        double coarseAllowed = (1.0 - (thr - 0.1)) * 255.0 * nSamples;
        List<int[]> cand = new List<int[]>();
        for (int y = 0; y <= H - th && cand.Count < 2000; y += 2)
            for (int x = 0; x <= W - tw && cand.Count < 2000; x += 2)
            {
                double sum = 0; bool bad = false;
                for (int ty = 0; ty < th && !bad; ty += stride)
                {
                    int ro = (y + ty) * W + x, to = ty * tw;
                    for (int tx = 0; tx < tw; tx += stride)
                    {
                        sum += Math.Abs(rg[ro + tx] - tg[to + tx]);
                        if (sum > coarseAllowed) { bad = true; break; }
                    }
                }
                if (!bad) cand.Add(new int[] { x, y });
            }
        List<double[]> best = new List<double[]>();
        double fullAllowed = (1.0 - thr) * 255.0 * tw * th;
        foreach (int[] c in cand)
        {
            double bs = -1; int bx = 0, by = 0;
            for (int oy = -2; oy <= 2; oy++)
                for (int ox = -2; ox <= 2; ox++)
                {
                    int x = c[0] + ox, y = c[1] + oy;
                    if (x < 0 || y < 0 || x > W - tw || y > H - th) continue;
                    double sum = 0; bool bad = false;
                    for (int ty = 0; ty < th && !bad; ty++)
                    {
                        int ro = (y + ty) * W + x, to = ty * tw;
                        for (int tx = 0; tx < tw; tx++)
                        {
                            sum += Math.Abs(rg[ro + tx] - tg[to + tx]);
                            if (sum > fullAllowed) { bad = true; break; }
                        }
                    }
                    if (bad) continue;
                    double sc = 1.0 - sum / (255.0 * tw * th);
                    if (sc > bs) { bs = sc; bx = x; by = y; }
                }
            if (bs >= thr) best.Add(new double[] { bx, by, bs });
        }
        best.Sort(delegate (double[] p, double[] q) { return q[2].CompareTo(p[2]); });
        List<object> matches = new List<object>();
        List<double[]> kept = new List<double[]>();
        foreach (double[] m in best)
        {
            bool near = false;
            foreach (double[] k in kept) if (Math.Abs(k[0] - m[0]) < tw / 2.0 && Math.Abs(k[1] - m[1]) < th / 2.0) { near = true; break; }
            if (near) continue;
            kept.Add(m);
            Dictionary<string, object> d = D();
            d["x"] = offDx + (int)m[0]; d["y"] = offDy + (int)m[1]; d["w"] = tw; d["h"] = th; d["score"] = Math.Round(m[2], 3);
            d["centerDx"] = offDx + (int)m[0] + tw / 2; d["centerDy"] = offDy + (int)m[1] + th / 2;
            matches.Add(d);
            if (matches.Count >= 10) break;
        }
        Dictionary<string, object> res = D();
        res["ok"] = true; res["matches"] = matches; res["count"] = matches.Count; res["findMs"] = sw.ElapsedMilliseconds;
        res["note"] = "x,y are window-relative (dx,dy). Scores below 0.95 are fragile.";
        return res;
    }

    // ------------------------------------------------------------ dispatch
    public static string Handle(string json)
    {
        Stopwatch sw = Stopwatch.StartNew();
        Dictionary<string, object> req = (Dictionary<string, object>)ser.DeserializeObject(json);
        object rid = null; req.TryGetValue("rid", out rid);
        string cmd = S(req, "cmd");
        Dictionary<string, object> a = Sub(req, "args");
        if (a == null) a = D();
        Dictionary<string, object> res;
        try
        {
            switch (cmd)
            {
                case "ping": res = D(); break;
                case "screen_info": res = ScreenInfo(); break;
                case "list_windows": res = ListWindows(); break;
                case "info": { IntPtr h = Resolve(a); res = D(); res["window"] = WinInfo(h); break; }
                case "focus": res = FocusCmd(a); break;
                case "place": res = PlaceCmd(a); break;
                case "control": res = ControlCmd(a); break;
                case "click": res = Pointer(a, true); break;
                case "hover": res = Pointer(a, false); break;
                case "type": res = TypeCmd(a); break;
                case "keys": res = KeysCmd(a); break;
                case "read": res = ReadCmd(a); break;
                case "shot": res = ShotCmd(a); break;
                case "find": res = FindCmd(a); break;
                default: throw new HostError("unknown host command \"" + cmd + "\"");
            }
            if (!res.ContainsKey("ok")) res["ok"] = true;
        }
        catch (HostError e) { res = D(); res["ok"] = false; res["error"] = e.Message; }
        catch (Exception e) { res = D(); res["ok"] = false; res["error"] = e.GetType().Name + ": " + e.Message; }
        res["rid"] = rid;
        res["ms"] = sw.ElapsedMilliseconds;
        return ser.Serialize(res);
    }
}
'@

Add-Type -TypeDefinition $src -ReferencedAssemblies $refs -Language CSharp

# ---------------------------------------------------------------- OCR (LAST resort, WinRT)
$script:ocrReady = $false
function Initialize-Ocr {
    if ($script:ocrReady) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    [void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    [void][Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
    [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    [void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    [void][Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
    $script:ocrReady = $true
}
function Wait-Async($op, [Type]$type) {
    $m = $script:asTask.MakeGenericMethod($type)
    $t = $m.Invoke($null, @($op))
    [void]$t.Wait(15000)
    return $t.Result
}
function Invoke-Ocr([string]$path) {
    Initialize-Ocr
    $file = Wait-Async ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Wait-Async ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Wait-Async ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Wait-Async ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (-not $engine) { throw 'no OCR language pack installed' }
    $res = Wait-Async ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    $words = @()
    foreach ($line in $res.Lines) {
        foreach ($w in $line.Words) {
            $r = $w.BoundingRect
            $words += @{ text = $w.Text; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
        }
    }
    return @{ text = $res.Text; words = $words }
}

# ---------------------------------------------------------------- main loop
$utf8 = New-Object System.Text.UTF8Encoding $false
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true
$writer.WriteLine('READY ' + [DAHost]::Init())

while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim().Length -eq 0) { continue }
    try {
        $head = $line.Substring(0, [Math]::Min(48, $line.Length))
        if ($head -like '*"cmd":"ocr"*') {
            $req = $line | ConvertFrom-Json
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            try {
                $o = Invoke-Ocr ([string]$req.args.path)
                $out = @{ rid = $req.rid; ok = $true; text = $o.text; words = $o.words; ms = $sw.ElapsedMilliseconds } | ConvertTo-Json -Compress -Depth 6
            }
            catch {
                $out = @{ rid = $req.rid; ok = $false; error = ('OCR unavailable: ' + $_.Exception.Message) } | ConvertTo-Json -Compress
            }
            finally {
                try { Remove-Item -LiteralPath ([string]$req.args.path) -Force -ErrorAction SilentlyContinue } catch { }
            }
        }
        else {
            $out = [DAHost]::Handle($line)
        }
    }
    catch {
        $out = @{ ok = $false; error = ('host error: ' + $_.Exception.Message) } | ConvertTo-Json -Compress
    }
    $writer.WriteLine($out)
}
