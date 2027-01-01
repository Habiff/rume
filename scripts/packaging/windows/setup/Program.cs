using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;

static class Program {
    [STAThread] static int Main(string[] args) {
        bool test = args.SequenceEqual(new[]{"--test-install"});
        try {
            using var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("Rume.zip");
            var dir = AppContext.BaseDirectory;
            if (payload != null) {
                var root = test ? Path.Combine(Environment.CurrentDirectory, "installed") : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "RumePreview");
                dir = Path.Combine(root, Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                ZipFile.ExtractToDirectory(payload, dir);
                if (!File.Exists(Path.Combine(dir,"Rume.exe"))) throw new IOException();
                if (test) { File.WriteAllText(Path.Combine(root,"current.txt"),dir); return 0; }
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
                dynamic shortcut = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"Rume Preview.lnk"));
                shortcut.TargetPath = Path.Combine(dir,"Rume.exe"); shortcut.WorkingDirectory = dir; shortcut.Save();
            }
            var launch = new ProcessStartInfo(Path.Combine(dir,"runtime","node.exe")) { UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=dir };
            launch.ArgumentList.Add(Path.Combine(dir,"app","bin","habiff-rume.mjs"));
            launch.ArgumentList.Add("desktop");
            if (!launch.Environment.ContainsKey("HABIFF_RUME_HOME")) launch.Environment["HABIFF_RUME_HOME"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"RumePreview","data");
            using var child = Process.Start(launch);
            child.WaitForExit();
            if (child.ExitCode != 0) throw new InvalidOperationException();
            return 0;
        } catch (Exception e) {
            if (!test && Environment.GetEnvironmentVariable("CI") != "true") MessageBox.Show("Rume could not start. Check that Microsoft Edge WebView2 Runtime is installed. (" + e.GetType().Name + ")", "Rume");
            return 1;
        }
    }
}
