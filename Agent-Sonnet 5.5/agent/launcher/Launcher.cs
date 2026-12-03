// DesktopAgent launcher (C# 5 / csc.exe, .NET Framework 4.x). ASCII ONLY.
// - Starts the bundled Next.js standalone server hidden on 127.0.0.1:7373 and shows it in an embedded
//   WebView2 window (never a browser tab). Tray icon: Open console / Open action log / Exit.
// - Single instance (named mutex); a second launch focuses the existing window and exits.
// - Hosts the optional "web brain": hidden WebView2 pages (separate profile) reached only through a
//   loopback listener with a per-launch random secret that is passed to the server via its environment.
// - No network fetch at launch, no registry writes, no system-dir writes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DesktopAgentMax
{
    static class Program
    {
        public const int Port = 7373;
        public const string MutexName = "Global\\DesktopAgent.Max.SingleInstance.v1";
        public const string ShowEventName = "Global\\DesktopAgent.Max.Show.v1";

        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

        public static string DataDir
        {
            get
            {
                string root = Environment.GetEnvironmentVariable("LOCALAPPDATA");
                if (string.IsNullOrEmpty(root)) root = Path.GetTempPath();
                return Path.Combine(root, "DesktopAgent-Max");
            }
        }

        [STAThread]
        static void Main(string[] argv)
        {
            try { SetProcessDPIAware(); } catch (Exception) { }
            bool created;
            Mutex mutex = new Mutex(true, MutexName, out created);
            if (!created)
            {
                try { EventWaitHandle.OpenExisting(ShowEventName).Set(); } catch (Exception) { }
                return;
            }
            Directory.CreateDirectory(DataDir);
            Directory.CreateDirectory(Path.Combine(DataDir, "logs"));
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            GC.KeepAlive(mutex);
        }
    }

    static class Log
    {
        static readonly object gate = new object();
        public static string Dir { get { return Path.Combine(Program.DataDir, "logs"); } }
        public static void Write(string file, string line)
        {
            try
            {
                lock (gate)
                {
                    File.AppendAllText(Path.Combine(Dir, file), DateTime.Now.ToString("s") + " " + line + Environment.NewLine);
                }
            }
            catch (Exception) { }
        }
    }

    static class Job
    {
        [StructLayout(LayoutKind.Sequential)]
        struct BASIC { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinWs; public UIntPtr MaxWs; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
        [StructLayout(LayoutKind.Sequential)]
        struct IOC { public ulong a, b, c, d, e, f; }
        [StructLayout(LayoutKind.Sequential)]
        struct EXT { public BASIC Basic; public IOC Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        static IntPtr handle = IntPtr.Zero;

        // The server (and everything it starts) dies with the launcher, even after a crash.
        public static void Assign(Process p)
        {
            try
            {
                if (handle == IntPtr.Zero)
                {
                    handle = CreateJobObject(IntPtr.Zero, null);
                    EXT info = new EXT();
                    info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                    int len = Marshal.SizeOf(typeof(EXT));
                    IntPtr ptr = Marshal.AllocHGlobal(len);
                    Marshal.StructureToPtr(info, ptr, false);
                    SetInformationJobObject(handle, 9, ptr, (uint)len);
                    Marshal.FreeHGlobal(ptr);
                }
                AssignProcessToJobObject(handle, p.Handle);
            }
            catch (Exception ex) { Log.Write("launcher.log", "job object: " + ex.Message); }
        }
    }

    class MainForm : Form
    {
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

        readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        readonly string url = "http://127.0.0.1:" + Program.Port + "/";
        WebView2 web;
        NotifyIcon tray;
        Process server;
        BrainHost brain;
        EventWaitHandle showEvent;
        bool exiting;
        bool webOk;
        bool browserMode;

        public MainForm()
        {
            Text = "DesktopAgent";
            Icon = SystemIcons.Application;
            MinimumSize = new Size(800, 550);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1100, 720);
            RestoreBounds_();

            web = new WebView2();
            web.Dock = DockStyle.Fill;
            Controls.Add(web);

            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("Open console", null, delegate { OpenConsole(null); });
            menu.Items.Add("Open action log", null, delegate { OpenConsole("?view=log"); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Exit", null, delegate { ExitApp(); });
            tray = new NotifyIcon();
            tray.Icon = SystemIcons.Application;
            tray.Text = "DesktopAgent";
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
            tray.DoubleClick += delegate { OpenConsole(null); };

            showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ShowEventName);
            Thread t = new Thread(delegate ()
            {
                while (true)
                {
                    showEvent.WaitOne();
                    try { BeginInvoke(new Action(delegate { OpenConsole(null); })); } catch (Exception) { return; }
                }
            });
            t.IsBackground = true;
            t.Start();

            Load += delegate { StartAll(); };
            FormClosing += OnClosing;
        }

        string BoundsFile { get { return Path.Combine(Program.DataDir, "window.txt"); } }

        void RestoreBounds_()
        {
            try
            {
                string[] p = File.ReadAllText(BoundsFile).Split(' ');
                Rectangle r = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
                bool visible = false;
                foreach (Screen s in Screen.AllScreens) if (s.WorkingArea.IntersectsWith(r)) visible = true;
                if (visible && r.Width >= 800 && r.Height >= 550)
                {
                    StartPosition = FormStartPosition.Manual;
                    Bounds = r;
                    if (p.Length > 4 && p[4] == "1") WindowState = FormWindowState.Maximized;
                }
            }
            catch (Exception) { }
        }

        void SaveBounds()
        {
            try
            {
                Rectangle r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                File.WriteAllText(BoundsFile, r.X + " " + r.Y + " " + r.Width + " " + r.Height + " " + (WindowState == FormWindowState.Maximized ? "1" : "0"));
            }
            catch (Exception) { }
        }

        void OnClosing(object sender, FormClosingEventArgs e)
        {
            SaveBounds();
            if (!exiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true; // X hides to the tray; the server keeps running
                Hide();
            }
        }

        void OpenConsole(string query)
        {
            if (!webOk)
            {
                try { Process.Start(url + (query ?? "")); } catch (Exception) { }
                return;
            }
            ShowMain();
            if (query != null) { try { web.CoreWebView2.Navigate(url + query); } catch (Exception) { } }
        }

        void ShowMain()
        {
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
            SetForegroundWindow(Handle);
        }

        static string Html(string title, string body)
        {
            return "<html><body style=\"font-family:Segoe UI,sans-serif;background:#faf9f5;color:#2b2a27;padding:48px\"><h2>" +
                WebUtility.HtmlEncode(title) + "</h2><p>" + body + "</p></body></html>";
        }

        void ShowPage(string title, string body)
        {
            if (webOk) { try { web.NavigateToString(Html(title, body)); } catch (Exception) { } }
        }

        async void StartAll()
        {
            browserMode = Environment.GetEnvironmentVariable("DESKTOPAGENT_BROWSER") == "1";
            if (!browserMode)
            {
                try
                {
                    CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.DataDir, "webview2-profile"));
                    await web.EnsureCoreWebView2Async(env);
                    web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                    web.CoreWebView2.Settings.AreDevToolsEnabled = false;
                    web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                    web.CoreWebView2.NewWindowRequested += delegate (object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; OpenExternal(e.Uri); };
                    web.CoreWebView2.NavigationStarting += delegate (object s, CoreWebView2NavigationStartingEventArgs e)
                    {
                        Uri u;
                        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https") &&
                            !(u.Host == "127.0.0.1" && u.Port == Program.Port))
                        {
                            e.Cancel = true;
                            OpenExternal(e.Uri);
                        }
                    };
                    webOk = true;
                }
                catch (Exception ex)
                {
                    Log.Write("launcher.log", "WebView2 unavailable: " + ex.Message);
                }
            }
            if (webOk) ShowPage("Starting...", "DesktopAgent is starting. This takes a few seconds.");
            else
            {
                Hide();
                string why = browserMode ? "DESKTOPAGENT_BROWSER=1 is set" : "the WebView2 Runtime is missing";
                Log.Write("launcher.log", "browser fallback: " + why + ". Install the runtime: https://developer.microsoft.com/microsoft-edge/webview2/");
                tray.ShowBalloonTip(8000, "DesktopAgent", "Opened in your default browser because " + why + ". WebView2 Runtime: https://developer.microsoft.com/microsoft-edge/webview2/", ToolTipIcon.Info);
            }

            if (webOk)
            {
                try { brain = new BrainHost(this); brain.Start(); }
                catch (Exception ex) { Log.Write("launcher.log", "web brain host: " + ex.Message); brain = null; }
            }

            string err = StartServer();
            if (err != null)
            {
                Log.Write("launcher.log", err);
                ShowPage("DesktopAgent could not start", WebUtility.HtmlEncode(err) + "<br/><br/>Logs: " + WebUtility.HtmlEncode(Log.Dir));
                if (!webOk) tray.ShowBalloonTip(8000, "DesktopAgent", err, ToolTipIcon.Error);
                return;
            }
            bool healthy = await Task.Run(delegate { return WaitHealth(40000); });
            if (!healthy)
            {
                string msg = "The server did not become ready within 40 seconds.";
                Log.Write("launcher.log", msg);
                ShowPage("DesktopAgent could not start", msg + "<br/><br/>Server log: " + WebUtility.HtmlEncode(Path.Combine(Log.Dir, "server.log")));
                return;
            }
            if (webOk) web.CoreWebView2.Navigate(url);
            else { try { Process.Start(url); } catch (Exception) { } }
        }

        static void OpenExternal(string uri)
        {
            Uri u;
            if (Uri.TryCreate(uri, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https"))
            {
                try { Process.Start(u.AbsoluteUri); } catch (Exception) { }
            }
        }

        static bool PortBusy()
        {
            try
            {
                using (TcpClient c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect("127.0.0.1", Program.Port, null, null);
                    if (ar.AsyncWaitHandle.WaitOne(400) && c.Connected) return true;
                }
            }
            catch (Exception) { }
            return false;
        }

        string StartServer()
        {
            string node = Path.Combine(baseDir, "node", "node.exe");
            if (!File.Exists(node)) node = "node";
            string app = Path.Combine(baseDir, "app");
            string serverJs = Path.Combine(app, "server.js");
            if (!File.Exists(serverJs)) return "The app files are missing: " + serverJs;
            if (PortBusy()) return "Port " + Program.Port + " is already in use (another DesktopAgent build or program). Close it and start again.";
            ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + serverJs + "\"");
            psi.WorkingDirectory = app;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.EnvironmentVariables["PORT"] = Program.Port.ToString();
            psi.EnvironmentVariables["HOSTNAME"] = "127.0.0.1";
            psi.EnvironmentVariables["NODE_ENV"] = "production";
            psi.EnvironmentVariables["NEXT_TELEMETRY_DISABLED"] = "1";
            psi.EnvironmentVariables["DESKTOPAGENT_DATA"] = Program.DataDir;
            psi.EnvironmentVariables["DESKTOPAGENT_HOST_SCRIPT"] = Path.Combine(baseDir, "agent", "windows", "agent.ps1");
            if (brain != null)
            {
                psi.EnvironmentVariables["DESKTOPAGENT_BRAIN_PORT"] = brain.Port.ToString();
                psi.EnvironmentVariables["DESKTOPAGENT_BRAIN_SECRET"] = brain.Secret;
            }
            try
            {
                server = Process.Start(psi);
                Job.Assign(server);
                server.OutputDataReceived += delegate (object s, DataReceivedEventArgs e) { if (e.Data != null) Log.Write("server.log", e.Data); };
                server.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e) { if (e.Data != null) Log.Write("server.log", e.Data); };
                server.BeginOutputReadLine();
                server.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                return "Could not start the server (" + ex.Message + "). Is node\\node.exe present next to this exe?";
            }
            return null;
        }

        bool WaitHealth(int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (server == null || server.HasExited) return false;
                try
                {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url + "api/health");
                    req.Timeout = 1500;
                    using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                    {
                        if (res.StatusCode == HttpStatusCode.OK) return true;
                    }
                }
                catch (Exception) { }
                Thread.Sleep(350);
            }
            return false;
        }

        void ExitApp()
        {
            exiting = true;
            try { tray.Visible = false; tray.Dispose(); } catch (Exception) { }
            try { if (brain != null) brain.Stop(); } catch (Exception) { }
            try
            {
                if (server != null && !server.HasExited)
                {
                    ProcessStartInfo k = new ProcessStartInfo("taskkill", "/PID " + server.Id + " /T /F");
                    k.CreateNoWindow = true;
                    k.UseShellExecute = false;
                    Process kp = Process.Start(k);
                    if (kp != null) kp.WaitForExit(4000);
                    if (!server.HasExited) server.Kill();
                }
            }
            catch (Exception) { }
            Application.Exit();
            Environment.Exit(0);
        }
    }

    // ------------------------------------------------------------------------------------------
    // Web brain host: one hidden WebView2 page per provider (profile under <data>\webbrain).
    // The user logs in himself in the shown view; nothing is ever stored by this code.
    // Bot checks stop the brain and show the page - they are never solved automatically.
    // ------------------------------------------------------------------------------------------
    class BrainHost
    {
        public int Port;
        public string Secret;
        readonly MainForm owner;
        readonly JavaScriptSerializer ser = new JavaScriptSerializer();
        HttpListener listener;
        CoreWebView2Environment env;
        readonly Dictionary<string, BrainView> views = new Dictionary<string, BrainView>();

        public BrainHost(MainForm owner)
        {
            this.owner = owner;
            ser.MaxJsonLength = int.MaxValue;
            byte[] b = new byte[24];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) { rng.GetBytes(b); }
            Secret = Convert.ToBase64String(b).Replace("+", "A").Replace("/", "B").Replace("=", "");
        }

        public void Start()
        {
            TcpListener probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            Port = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            listener = new HttpListener();
            listener.Prefixes.Add("http://127.0.0.1:" + Port + "/");
            listener.Start();
            Thread t = new Thread(Loop);
            t.IsBackground = true;
            t.Start();
        }

        public void Stop()
        {
            try { if (listener != null) listener.Stop(); } catch (Exception) { }
        }

        void Loop()
        {
            while (listener != null && listener.IsListening)
            {
                HttpListenerContext ctx;
                try { ctx = listener.GetContext(); } catch (Exception) { return; }
                ThreadPool.QueueUserWorkItem(delegate { Handle(ctx); });
            }
        }

        static Dictionary<string, object> Err(string e)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["error"] = e;
            return d;
        }

        static string S(Dictionary<string, object> d, string k)
        {
            object o;
            if (d != null && d.TryGetValue(k, out o) && o != null) return Convert.ToString(o);
            return "";
        }

        void Handle(HttpListenerContext ctx)
        {
            Dictionary<string, object> result;
            int status = 200;
            try
            {
                string got = ctx.Request.Headers["x-brain-secret"] ?? "";
                if (got != Secret) { status = 403; result = Err("forbidden"); }
                else
                {
                    string body;
                    using (StreamReader r = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) { body = r.ReadToEnd(); }
                    Dictionary<string, object> req = (Dictionary<string, object>)ser.DeserializeObject(body);
                    Dictionary<string, object> prov = req.ContainsKey("provider") ? req["provider"] as Dictionary<string, object> : null;
                    string path = ctx.Request.Url.AbsolutePath;
                    if (prov == null) result = Err("provider missing");
                    else if (path == "/status") result = OnUi(delegate { return DoStatus(prov); }).Result;
                    else if (path == "/login") result = OnUi(delegate { return DoLogin(prov); }).Result;
                    else if (path == "/ask") result = OnUi(delegate { return DoAsk(prov, S(req, "prompt"), req.ContainsKey("fresh") && req["fresh"] is bool && (bool)req["fresh"]); }).Result;
                    else { status = 404; result = Err("not found"); }
                }
            }
            catch (Exception ex)
            {
                Log.Write("launcher.log", "brain request failed: " + ex.GetType().Name);
                status = 500;
                result = Err("internal");
            }
            try
            {
                byte[] bytes = Encoding.UTF8.GetBytes(ser.Serialize(result));
                ctx.Response.StatusCode = status;
                ctx.Response.ContentType = "application/json; charset=utf-8";
                ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
                ctx.Response.Close();
            }
            catch (Exception) { }
        }

        Task<Dictionary<string, object>> OnUi(Func<Task<Dictionary<string, object>>> fn)
        {
            TaskCompletionSource<Dictionary<string, object>> tcs = new TaskCompletionSource<Dictionary<string, object>>();
            owner.BeginInvoke(new Action(async delegate
            {
                try { tcs.SetResult(await fn()); }
                catch (Exception ex) { Log.Write("launcher.log", "brain op failed: " + ex.GetType().Name); tcs.SetResult(Err("internal")); }
            }));
            return tcs.Task;
        }

        async Task<BrainView> GetView(Dictionary<string, object> prov)
        {
            string id = S(prov, "id");
            BrainView v;
            if (!views.TryGetValue(id, out v) || v.IsDisposed)
            {
                if (env == null) env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.DataDir, "webbrain"));
                v = new BrainView(S(prov, "name"));
                views[id] = v;
                await v.Init(env);
            }
            return v;
        }

        static string J(string s) { return new JavaScriptSerializer().Serialize(s); }

        async Task<bool> WaitComposer(BrainView v, string sel, int ms)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < ms)
            {
                object o = await v.Eval("!!document.querySelector(" + J(sel) + ")");
                if (o is bool && (bool)o) return true;
                await Task.Delay(500);
            }
            return false;
        }

        async Task<bool> HasCaptcha(BrainView v, Dictionary<string, object> prov)
        {
            object o = await v.Eval("(document.body?document.body.innerText.slice(0,3000):'').toLowerCase()");
            string t = o as string;
            if (string.IsNullOrEmpty(t)) return false;
            object hints;
            if (prov.TryGetValue("captchaHints", out hints) && hints is System.Collections.IEnumerable)
            {
                foreach (object h in (System.Collections.IEnumerable)hints)
                {
                    string hs = Convert.ToString(h);
                    if (!string.IsNullOrEmpty(hs) && t.Contains(hs.ToLowerInvariant())) return true;
                }
            }
            return false;
        }

        async Task<Dictionary<string, object>> DoStatus(Dictionary<string, object> prov)
        {
            BrainView v = await GetView(prov);
            await v.Navigate(S(prov, "url"), 25000);
            Dictionary<string, object> r = new Dictionary<string, object>();
            if (await WaitComposer(v, S(prov, "composerSelector"), 12000)) { r["state"] = "logged_in"; r["detail"] = ""; return r; }
            if (await HasCaptcha(v, prov)) { v.ShowForUser(); r["state"] = "captcha"; r["detail"] = "a bot check is showing - complete it in the window that opened"; return r; }
            r["state"] = "logged_out"; r["detail"] = "log in first";
            return r;
        }

        async Task<Dictionary<string, object>> DoLogin(Dictionary<string, object> prov)
        {
            BrainView v = await GetView(prov);
            await v.Navigate(S(prov, "url"), 25000);
            v.ShowForUser();
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["ok"] = true;
            return r;
        }

        async Task<Dictionary<string, object>> DoAsk(Dictionary<string, object> prov, string prompt, bool fresh)
        {
            BrainView v = await GetView(prov);
            string composer = S(prov, "composerSelector");
            string answer = S(prov, "answerSelector");
            string busy = S(prov, "busySelector");
            string send = S(prov, "sendSelector");
            int timeoutSec = 150;
            int.TryParse(S(prov, "timeoutSec"), out timeoutSec);
            if (timeoutSec < 20) timeoutSec = 150;
            if (fresh || !v.HasPage) await v.Navigate(S(prov, "url"), 25000);
            if (!await WaitComposer(v, composer, 20000))
            {
                v.ShowForUser();
                return Err(await HasCaptcha(v, prov) ? "captcha" : "logged_out");
            }
            if (await HasCaptcha(v, prov)) { v.ShowForUser(); return Err("captcha"); }

            object o0 = await v.Eval("document.querySelectorAll(" + J(answer) + ").length");
            int n0 = o0 is int ? (int)o0 : 0;

            string setJs = "(function(sel,text){var el=document.querySelector(sel);if(!el)return 'nocomposer';el.focus();" +
                "if(el.tagName==='TEXTAREA'||el.tagName==='INPUT'){var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;" +
                "Object.getOwnPropertyDescriptor(proto,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));}" +
                "else{document.execCommand('selectAll',false,null);document.execCommand('insertText',false,text);}return 'ok';})(" + J(composer) + "," + J(prompt) + ")";
            object setRes = await v.Eval(setJs);
            if (!(setRes is string) || (string)setRes != "ok") return Err("selector");
            await Task.Delay(400);

            bool sent = false;
            if (send.Length > 0)
            {
                Stopwatch sw = Stopwatch.StartNew();
                while (sw.ElapsedMilliseconds < 6000 && !sent)
                {
                    object c = await v.Eval("(function(sel){var b=document.querySelector(sel);if(!b||b.disabled||b.getAttribute('aria-disabled')==='true')return false;b.click();return true;})(" + J(send) + ")");
                    if (c is bool && (bool)c) sent = true; else await Task.Delay(300);
                }
            }
            if (!sent) await v.PressEnter();

            Stopwatch total = Stopwatch.StartNew();
            string last = "";
            int stable = 0;
            int polls = 0;
            string js = "(function(a,b){var els=document.querySelectorAll(a);var l=els.length?els[els.length-1]:null;var busy=b?!!document.querySelector(b):false;return JSON.stringify({n:els.length,t:l?(l.innerText||l.textContent||''):'',busy:busy});})(" + J(answer) + "," + J(busy) + ")";
            while (total.ElapsedMilliseconds < timeoutSec * 1000)
            {
                await Task.Delay(600);
                polls++;
                if (polls % 4 == 0 && await HasCaptcha(v, prov) && last.Length == 0) { v.ShowForUser(); return Err("captcha"); }
                object so = await v.Eval(js);
                string s = so as string;
                if (string.IsNullOrEmpty(s)) continue;
                Dictionary<string, object> st = (Dictionary<string, object>)ser.DeserializeObject(s);
                int n = Convert.ToInt32(st["n"]);
                string t = Convert.ToString(st["t"]);
                bool isBusy = st["busy"] is bool && (bool)st["busy"];
                if (n > n0 && t.Trim().Length > 0)
                {
                    if (t == last && !isBusy) stable++; else stable = 0;
                    last = t;
                    if (stable >= 3) break;
                }
            }
            if (last.Trim().Length == 0) return Err("timeout");
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["text"] = last;
            return r;
        }
    }

    class BrainView
    {
        readonly Form form = new Form();
        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer ser = new JavaScriptSerializer();
        public bool HasPage;
        public bool IsDisposed { get { return form.IsDisposed; } }

        public BrainView(string name)
        {
            form.Text = "Web brain - " + name + " (log in here if asked)";
            form.Icon = SystemIcons.Application;
            form.Size = new Size(1000, 760);
            form.StartPosition = FormStartPosition.Manual;
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            form.Location = new Point(-32000, -32000);
            web.Dock = DockStyle.Fill;
            form.Controls.Add(web);
            form.FormClosing += delegate (object s, FormClosingEventArgs e) { e.Cancel = true; Hide_(); };
        }

        public async Task Init(CoreWebView2Environment env)
        {
            form.Show();
            await web.EnsureCoreWebView2Async(env);
            web.CoreWebView2.NewWindowRequested += delegate (object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; web.CoreWebView2.Navigate(e.Uri); };
        }

        void Hide_()
        {
            form.Opacity = 0;
            form.ShowInTaskbar = false;
            form.Location = new Point(-32000, -32000);
        }

        public void ShowForUser()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            form.Location = new Point(wa.X + Math.Max(0, (wa.Width - form.Width) / 2), wa.Y + Math.Max(0, (wa.Height - form.Height) / 2));
            form.ShowInTaskbar = true;
            form.Opacity = 1;
            form.Activate();
        }

        public async Task Navigate(string url, int timeoutMs)
        {
            TaskCompletionSource<bool> tcs = new TaskCompletionSource<bool>();
            EventHandler<CoreWebView2NavigationCompletedEventArgs> h = null;
            h = delegate (object s, CoreWebView2NavigationCompletedEventArgs e)
            {
                web.CoreWebView2.NavigationCompleted -= h;
                tcs.TrySetResult(true);
            };
            web.CoreWebView2.NavigationCompleted += h;
            web.CoreWebView2.Navigate(url);
            await Task.WhenAny(tcs.Task, Task.Delay(timeoutMs));
            HasPage = true;
        }

        public async Task<object> Eval(string js)
        {
            string r = await web.CoreWebView2.ExecuteScriptAsync(js);
            if (string.IsNullOrEmpty(r) || r == "null") return null;
            return ser.DeserializeObject(r);
        }

        public async Task PressEnter()
        {
            await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyDown\",\"key\":\"Enter\",\"code\":\"Enter\",\"windowsVirtualKeyCode\":13,\"nativeVirtualKeyCode\":13,\"text\":\"\\r\"}");
            await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyUp\",\"key\":\"Enter\",\"code\":\"Enter\",\"windowsVirtualKeyCode\":13,\"nativeVirtualKeyCode\":13}");
        }
    }
}
