using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;

static class Program {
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
            var isolated = File.Exists(Path.Combine(fixture,".rume-qa")) && Path.GetFileName(fixture).StartsWith("RumeQA-") && Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\').Equals(Path.GetDirectoryName(fixture),StringComparison.OrdinalIgnoreCase);
            if ((test || Environment.GetEnvironmentVariable("RUME_REQUIRE_FIXTURE") == "1") && !isolated) return 2;
            bool qa = isolated && (test || Environment.GetEnvironmentVariable("RUME_REQUIRE_FIXTURE") == "1");
            var local = qa ? fixture : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var home = Path.Combine(local,"RumePreview","data");
            var root = Path.Combine(local,"Programs","RumePreview");
            using var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("Rume.zip");
            var dir = Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);
            if (payload != null) {
                if (test && args[0] != "--test-install") return 2;
                Directory.CreateDirectory(root);
                using var guard = File.Open(Path.Combine(root,"update.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None);
                if (restore) {
                    if (File.ReadAllText(Path.Combine(root,"current.txt")) != args[1] ||
                        args.Skip(1).Any(d => Path.GetDirectoryName(d) != root || !Guid.TryParseExact(Path.GetFileName(d),"N",out _)) ||
                        File.ReadAllText(Path.Combine(args[1],"previous.txt")) != args[2]) return 2;
                    dir = args[2];
                } else {
                    dir = Path.Combine(root, Guid.NewGuid().ToString("N"));
                    ZipFile.ExtractToDirectory(payload,dir);
                }
                foreach (var path in new[]{"Rume.exe",@"runtime\node.exe",@"app\bin\habiff-rume.mjs",@"app\package.json"})
                    if (!File.Exists(Path.Combine(dir,path))) throw new IOException();
                var menu = qa ? root : Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                var link = Path.Combine(menu,"Rume Preview.lnk");
                var pointer = Path.Combine(root,"current.txt");
                var pending = Path.Combine(root,"next.txt");
                var nextLink = Path.Combine(menu,Guid.NewGuid()+".lnk");
                Shortcut(nextLink,dir);
                File.WriteAllText(pending,dir);
                var previous = Path.Combine(root,Guid.NewGuid()+".previous");
                bool upgrade = File.Exists(pointer);
                if (upgrade && !restore) File.Copy(pointer,Path.Combine(dir,"previous.txt"));
                if (upgrade) File.Replace(pending,pointer,previous); else File.Move(pending,pointer);
                try {
                    if (qa && File.Exists(Path.Combine(fixture,"fail-activation"))) throw new IOException();
                    File.Move(nextLink,link,true);
                } catch {
                    if (upgrade) File.Move(previous,pointer,true); else File.Move(pointer,pending);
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
