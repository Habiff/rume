using System.Diagnostics;

// Stable Rume launcher. Equivalent to launcher.go for the versioned stable
// installer, built with the same verified .NET toolchain as the native host.
// Console mode is the CLI/MCP entry; WinExe mode is the shortcut entry.
static class Program {
    static int Fail(string message) {
        Console.Error.WriteLine(message);
        return 1;
    }

    [STAThread] static int Main(string[] args) {
        try {
            var exe = Environment.ProcessPath;
            if (string.IsNullOrEmpty(exe)) return Fail("Rume could not locate its launcher.");
            var dir = Path.GetDirectoryName(exe);
            if (string.IsNullOrEmpty(dir)) return Fail("Rume could not locate its launcher.");
            var root = string.Equals(Path.GetFileName(dir), "bin", StringComparison.OrdinalIgnoreCase)
                ? Path.GetDirectoryName(dir)
                : dir;
            if (string.IsNullOrEmpty(root)) return Fail("Rume could not locate its launcher.");
            var node = Path.Combine(root, "runtime", "node.exe");
            var cli = Path.Combine(root, "app", "bin", "habiff-rume.mjs");
            if (!File.Exists(node)) return Fail($"Rume's bundled Node.js runtime is missing: {node}");
            if (!File.Exists(cli)) return Fail($"Rume's CLI is missing: {cli}");
            var childArgs = args.Length == 0 ? new[] { "desktop" } : args;
            var launch = new ProcessStartInfo(node) {
                UseShellExecute = false,
                WorkingDirectory = root,
            };
            // Do not leak stale launcher identity into the child. The Go
            // launcher removes these case-insensitively before setting them.
            foreach (var key in launch.Environment.Keys.Cast<string>().ToArray()) {
                if (key.Equals("HABIFF_RUME_LAUNCHER", StringComparison.OrdinalIgnoreCase) ||
                    key.Equals("HABIFF_RUME_BUNDLED_NODE", StringComparison.OrdinalIgnoreCase)) {
                    launch.Environment.Remove(key);
                }
            }
            launch.Environment["HABIFF_RUME_LAUNCHER"] = exe;
            launch.Environment["HABIFF_RUME_BUNDLED_NODE"] = node;
            launch.ArgumentList.Add(cli);
            foreach (var arg in childArgs) launch.ArgumentList.Add(arg);
            using var child = Process.Start(launch);
            if (child == null) return Fail("Could not start Rume.");
            child.WaitForExit();
            return child.ExitCode;
        } catch (Exception ex) {
            return Fail("Could not start Rume: " + ex.Message);
        }
    }
}
