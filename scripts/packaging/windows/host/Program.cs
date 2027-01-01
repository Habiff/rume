using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

static class Program {
    static void Emit(object value) { Console.WriteLine(JsonSerializer.Serialize(value)); Console.Out.Flush(); }
    [STAThread] static void Main() {
        ApplicationConfiguration.Initialize();
        using var form = new Form { Text = "Rume", Width = 1100, Height = 760, StartPosition = FormStartPosition.CenterScreen, Opacity = 0, ShowInTaskbar = false };
        var view = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(view);
        form.FormClosed += (_, _) => Emit(new { @event = "closed" });
        form.Shown += async (_, _) => {
            Emit(new { @event = "ready" });
            int id = 0;
            try {
                using var input = new StreamReader(Console.OpenStandardInput());
                while (await input.ReadLineAsync() is string line) {
                    if (line.Length > 32768) break;
                    using var doc = JsonDocument.Parse(line);
                    var msg = doc.RootElement;
                    id = msg.GetProperty("id").GetInt32();
                    switch (msg.GetProperty("method").GetString()) {
                        case "create":
                            var home = Environment.GetEnvironmentVariable("HABIFF_RUME_HOME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".habiff-rume");
                            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(home, "WebView2"));
                            await view.EnsureCoreWebView2Async(env);
                            view.CoreWebView2.Settings.AreDevToolsEnabled = false;
                            view.CoreWebView2.Settings.IsWebMessageEnabled = false;
                            view.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true;
                            view.CoreWebView2.DownloadStarting += (_, e) => e.Cancel = true;
                            Emit(new { id, result = new { id = "room" } });
                            continue;
                        case "load":
                            var target = new Uri(msg.GetProperty("params").GetProperty("url").GetString());
                            if (target.Scheme != "http" || !target.IsLoopback || target.UserInfo.Length != 0) throw new InvalidOperationException();
                            view.CoreWebView2.NavigationStarting += (_, e) => {
                                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var next) || next.UserInfo.Length != 0 || next.GetLeftPart(UriPartial.Authority) != target.GetLeftPart(UriPartial.Authority)) e.Cancel = true;
                            };
                            var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                            view.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
                            view.Source = target;
                            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(10))) throw new InvalidOperationException();
                            for (int n=0; n<80; n++) {
                                if (await view.ExecuteScriptAsync("!!document.querySelector('#composer-input')?.getClientRects().length") == "true") break;
                                if (n==79) throw new InvalidOperationException();
                                await Task.Delay(50);
                            }
                            break;
                        case "show": form.ShowInTaskbar = true; form.Opacity = 1; form.Show(); form.Activate(); break;
                        case "hide": form.Hide(); break;
                        case "close": Emit(new { id, result = true }); return;
                        default: throw new InvalidOperationException();
                    }
                    Emit(new { id, result = true });
                }
            } catch (Exception ex) { Emit(new { id, error = new { message = "WebView2: " + ex.GetType().Name } }); }
            finally { if (!form.IsDisposed) form.Close(); }
        };
        Application.Run(form);
    }
}
