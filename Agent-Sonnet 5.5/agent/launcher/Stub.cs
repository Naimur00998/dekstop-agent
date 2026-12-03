// Single-file bootstrapper (C# 5 / csc.exe). ASCII ONLY.
// Contains the whole staged app as an embedded zip. At launch:
//   1. the single-instance mutex is checked FIRST - a second launch just focuses the open window;
//   2. the payload is extracted once into %LOCALAPPDATA%\DesktopAgent-Max\cache\<id> (marker file = reuse);
//   3. the real launcher inside the cache is started; stale cache folders are removed.
// No network, no registry, no system-dir writes. Data/credentials are never part of the payload.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

namespace DesktopAgentStub
{
    static class Program
    {
        const string MutexName = "Global\\DesktopAgent.Max.SingleInstance.v1";
        const string ShowEventName = "Global\\DesktopAgent.Max.Show.v1";

        static string ReadResource(Assembly a, string name)
        {
            using (Stream s = a.GetManifestResourceStream(name))
            using (StreamReader r = new StreamReader(s)) { return r.ReadToEnd().Trim(); }
        }

        [STAThread]
        static int Main()
        {
            // 1. is a copy already running? (never extract over a running copy)
            bool running = false;
            try { using (Mutex m = Mutex.OpenExisting(MutexName)) { running = true; } } catch (Exception) { }
            if (running)
            {
                try { EventWaitHandle.OpenExisting(ShowEventName).Set(); } catch (Exception) { }
                return 0;
            }

            Assembly asm = Assembly.GetExecutingAssembly();
            string id = ReadResource(asm, "payload.id");
            string root = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(root)) root = Path.GetTempPath();
            string cache = Path.Combine(Path.Combine(root, "DesktopAgent-Max"), "cache");
            string dir = Path.Combine(cache, id);
            string marker = Path.Combine(dir, ".extracted");
            string exe = Path.Combine(dir, "DesktopAgent.exe");

            if (!File.Exists(marker) || !File.Exists(exe))
            {
                Exception failure = null;
                Form splash = new Form();
                splash.Text = "DesktopAgent";
                splash.FormBorderStyle = FormBorderStyle.FixedDialog;
                splash.ControlBox = false;
                splash.StartPosition = FormStartPosition.CenterScreen;
                splash.ClientSize = new Size(360, 70);
                Label l = new Label();
                l.Text = "Preparing DesktopAgent (first start of this version)...";
                l.Dock = DockStyle.Fill;
                l.TextAlign = ContentAlignment.MiddleCenter;
                splash.Controls.Add(l);
                Thread worker = new Thread(delegate ()
                {
                    try
                    {
                        Directory.CreateDirectory(cache);
                        string tmp = dir + ".tmp";
                        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
                        if (Directory.Exists(dir)) Directory.Delete(dir, true);
                        using (Stream s = asm.GetManifestResourceStream("payload.zip"))
                        using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
                        {
                            foreach (ZipArchiveEntry e in zip.Entries)
                            {
                                string rel = e.FullName.Replace('/', Path.DirectorySeparatorChar);
                                string target = Path.GetFullPath(Path.Combine(tmp, rel));
                                if (!target.StartsWith(Path.GetFullPath(tmp) + Path.DirectorySeparatorChar)) continue; // zip-slip guard
                                if (e.FullName.EndsWith("/") || e.FullName.EndsWith("\\") || e.Name.Length == 0) { Directory.CreateDirectory(target); continue; }
                                Directory.CreateDirectory(Path.GetDirectoryName(target));
                                using (Stream o = File.Create(target)) using (Stream i = e.Open()) { i.CopyTo(o); }
                            }
                        }
                        Directory.Move(tmp, dir);
                        File.WriteAllText(marker, id);
                    }
                    catch (Exception ex) { failure = ex; }
                    splash.Invoke(new Action(delegate { splash.Close(); }));
                });
                splash.Shown += delegate { worker.Start(); };
                Application.EnableVisualStyles();
                Application.Run(splash);
                if (failure != null)
                {
                    MessageBox.Show("DesktopAgent could not prepare its files:\n" + failure.Message + "\n\nTarget: " + dir, "DesktopAgent", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }

            // stale extractions from older builds
            try
            {
                foreach (string d in Directory.GetDirectories(cache))
                {
                    if (!string.Equals(Path.GetFileName(d), id, StringComparison.OrdinalIgnoreCase)) { try { Directory.Delete(d, true); } catch (Exception) { } }
                }
            }
            catch (Exception) { }

            ProcessStartInfo psi = new ProcessStartInfo(exe);
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            Process.Start(psi);
            return 0;
        }
    }
}
