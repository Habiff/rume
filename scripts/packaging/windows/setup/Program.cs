using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

static class Program {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandle(IntPtr file, StringBuilder path, uint length, uint flags);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr file);

    static string FinalPath(string path) {
        var handle = CreateFile(Path.GetFullPath(path), 0, 1 | 2 | 4, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (handle == new IntPtr(-1)) throw new IOException();
        try {
            var text = new StringBuilder(32768);
            var length = GetFinalPathNameByHandle(handle, text, (uint)text.Capacity, 0);
            if (length == 0 || length > text.Capacity) throw new IOException();
            var result = text.ToString();
            if (result.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + result.Substring(8);
            if (result.StartsWith(@"\\?\", StringComparison.Ordinal)) return result.Substring(4);
            return result;
        } finally { CloseHandle(handle); }
    }

    static bool SameDirectory(string left, string right) => string.Equals(FinalPath(left), FinalPath(right), StringComparison.OrdinalIgnoreCase);

    static bool DirectChild(string parent, string candidate) {
        var full = Path.GetFullPath(candidate);
        if (!Guid.TryParseExact(Path.GetFileName(full), "N", out _)) return false;
        var canonicalParent = FinalPath(parent);
        var canonical = FinalPath(full);
        return string.Equals(canonical, Path.Combine(canonicalParent, Path.GetFileName(full)), StringComparison.OrdinalIgnoreCase);
    }

    static void Shortcut(string file, string dir) {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic shortcut = shell.CreateShortcut(file);
        shortcut.TargetPath = Path.Combine(dir,"Rume.exe");
        shortcut.WorkingDirectory = dir;
        shortcut.Save();
    }

    [STAThread] static int Main(string[] args) {
        bool silent = args.SequenceEqual(new[]{"/VERYSILENT","/SUPPRESSMSGBOXES","/NORESTART","/CURRENTUSER"}, StringComparer.OrdinalIgnoreCase);
        bool restore = args.Length == 3 && args[0] == "--restore-preview";
        bool test = args.SequenceEqual(new[]{"--test-install"}) || args.SequenceEqual(new[]{"--test-room"});
        if (args.Length != 0 && !test && !silent && !restore) return 2;
        try {
            var fixture = Path.GetFullPath(Environment.CurrentDirectory);
            var marker = Path.Combine(fixture,".rume-qa");
            var marked = File.Exists(marker) && File.ReadAllText(marker).Trim() == "synthetic";
            var isolated = marked && Path.GetFileName(FinalPath(fixture)).StartsWith("RumeQA-", StringComparison.OrdinalIgnoreCase) &&
                SameDirectory(Path.GetDirectoryName(fixture), Path.GetFullPath(Path.GetTempPath()));
            if ((test || Environment.GetEnvironmentVariable("RUME_REQUIRE_FIXTURE") == "1") && !isolated) return 2;
            // The old updater deliberately strips QA environment variables.
            // The isolated synthetic marker restores the boundary without
            // copying any owner or harness environment.
            bool qa = isolated && (test || Environment.GetEnvironmentVariable("RUME_REQUIRE_FIXTURE") == "1" || marked);
            var local = qa ? fixture : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var home = Path.Combine(local,"RumePreview","data");
            var baseRoot = Path.Combine(local,"Programs","RumePreview");
            Directory.CreateDirectory(baseRoot);
            var root = baseRoot;
            var pointer = Path.Combine(root,"current.txt");
            var existingText = File.Exists(pointer) ? File.ReadAllText(pointer).Trim() : null;
            if (existingText != null) {
                var existingDir = Path.GetFullPath(existingText);
                var existingParent = Directory.GetParent(existingDir)?.FullName;
                if (existingParent == null || !DirectChild(existingParent, existingDir) || !SameDirectory(existingParent, baseRoot)) throw new IOException();
                root = existingParent;
                pointer = Path.Combine(root,"current.txt");
            }
            bool upgrade = existingText != null;
            using var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("Rume.zip");
            var dir = Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);
            if (payload != null) {
                if (test && args[0] != "--test-install") return 2;
                using var guard = File.Open(Path.Combine(baseRoot,"update.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None);
                if (restore) {
                    var restoreFrom = Path.GetFullPath(args[2]);
                    var restoreTo = Path.GetFullPath(args[1]);
                    if (!string.Equals(File.ReadAllText(pointer).Trim(), args[1], StringComparison.Ordinal) ||
                        !DirectChild(root, restoreFrom) || !DirectChild(root, restoreTo) || !SameDirectory(restoreFrom, args[2]) ||
                        !SameDirectory(File.ReadAllText(Path.Combine(restoreTo,"previous.txt")).Trim(), args[2])) return 2;
                    dir = args[2];
                } else {
                    dir = Path.Combine(root, Guid.NewGuid().ToString("N"));
                    if (!Directory.Exists(dir)) ZipFile.ExtractToDirectory(payload,dir);
                }
                foreach (var path in new[]{"Rume.exe",@"runtime\node.exe",@"app\bin\habiff-rume.mjs",@"app\package.json"})
                    if (!File.Exists(Path.Combine(dir,path))) throw new IOException();
                var menu = qa ? root : Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                var link = Path.Combine(menu,"Rume Preview.lnk");
                var nextLink = Path.Combine(menu,Guid.NewGuid()+".lnk");
                Shortcut(nextLink,dir);
                if (upgrade && !restore) File.Copy(pointer,Path.Combine(dir,"previous.txt"));
                // Overwrite the existing pointer in place so the genuine
                // 0.4.0 updater sees the exact spelling it read, including
                // a Windows short-alias parent.
                File.WriteAllText(pointer, dir);
                try {
                    if (qa && File.Exists(Path.Combine(fixture,"fail-activation"))) throw new IOException();
                    File.Move(nextLink,link,true);
                } catch {
                    // Restore the exact pre-install pointer spelling and
                    // content; never leave a half-applied activation.
                    if (upgrade) File.WriteAllText(pointer, existingText);
                    else if (File.Exists(pointer)) File.Delete(pointer);
                    throw;
                }
                if (silent || test || restore) return 0;
            } else if (restore || silent || (test && (args[0] != "--test-room" || !dir.Equals(File.ReadAllText(Path.Combine(root,"current.txt")),StringComparison.OrdinalIgnoreCase)))) return 2;
            var launch = new ProcessStartInfo(Path.Combine(dir,"runtime","node.exe")) { UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=dir };
            foreach (var key in launch.Environment.Keys.ToArray())
                if (key.StartsWith("HABIFF_RUME_",StringComparison.OrdinalIgnoreCase) || key.StartsWith("WEBVIEW2_",StringComparison.OrdinalIgnoreCase) || key.Equals("NODE_OPTIONS",StringComparison.OrdinalIgnoreCase)) launch.Environment.Remove(key);
            launch.Environment["HABIFF_RUME_HOME"] = home;
            launch.Environment["HABIFF_RUME_HOST"] = "127.0.0.1";
            if (qa) {
                launch.Environment["RUME_REQUIRE_FIXTURE"] = "1";
                launch.Environment["HABIFF_RUME_QA"] = fixture;
                launch.Environment["HABIFF_RUME_PROFILE"] = Path.Combine(fixture,"RumePreview");
            }
            launch.ArgumentList.Add(Path.Combine(dir,"app","bin","habiff-rume.mjs"));
            launch.ArgumentList.Add("desktop");
            using var child = Process.Start(launch);
            child.WaitForExit();
            return child.ExitCode;
        } catch (Exception e) {
            if (!restore && !test && !silent && Environment.GetEnvironmentVariable("CI") != "true") MessageBox.Show("Rume Preview could not start. (" + e.GetType().Name + ")", "Rume Preview");
            return 1;
        }
    }
}
