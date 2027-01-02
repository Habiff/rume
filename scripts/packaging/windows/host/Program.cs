using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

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
            var length = GetFinalPathNameByHandle(handle,text,(uint)text.Capacity,0);
            if (length == 0 || length > text.Capacity) throw new IOException();
            var result = text.ToString();
            if (result.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase)) return @"\" + result.Substring(8);
            if (result.StartsWith(@"\\?\",StringComparison.Ordinal)) return result.Substring(4);
            return result;
        } finally { CloseHandle(handle); }
    }
    static bool SameDirectory(string left, string right) => string.Equals(FinalPath(left),FinalPath(right),StringComparison.OrdinalIgnoreCase);
    static void Emit(object value) { Console.WriteLine(JsonSerializer.Serialize(value)); Console.Out.Flush(); }
    // Fixed synthetic actions only. Never expose a debug port or accept scripts from disk.
    static async Task Smoke(WebView2 view, Form form, string qa) {
        try {
            if (!form.Visible || form.Opacity != 1 || !File.Exists(Path.Combine(qa,".rume-qa")) ||
                Environment.GetEnvironmentVariable("HABIFF_RUME_HOME") != Path.Combine(qa,"RumePreview","data") ||
                !AppContext.BaseDirectory.StartsWith(Path.Combine(qa,"Programs","RumePreview")+"\\",StringComparison.OrdinalIgnoreCase)) throw new IOException();
            async Task Wait(string expr) {
                for (int i=0;i<250;i++) {
                    if (await view.ExecuteScriptAsync(expr) == "true") return;
                    await Task.Delay(100);
                }
                throw new TimeoutException();
            }
            async Task Click(string selector) {
                var find = $"document.querySelector('{selector}')";
                await Wait($"!!{find}?.getClientRects().length && !{find}.disabled");
                var json = await view.ExecuteScriptAsync("(()=>{const e="+find+"; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return e.contains(document.elementFromPoint(x,y))?[x,y]:null})()");
                var xy = JsonSerializer.Deserialize<double[]>(json) ?? throw new IOException();
                foreach (var type in new[]{"mousePressed","mouseReleased"})
                    await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new {type,x=xy[0],y=xy[1],button="left",clickCount=1}));
            }
            async Task Type(string selector,string text) {
                var target = await view.ExecuteScriptAsync($"(()=>{{const el=document.querySelector({System.Text.Json.JsonSerializer.Serialize(selector)}); if(!el) return false; el.value={System.Text.Json.JsonSerializer.Serialize(text)}; el.dispatchEvent(new Event('input',{{bubbles:true}})); return true}})()");
                if (target != "true") throw new IOException();
            }
            async Task Send(string field,string button,string text) {
                await Click(field);
                await Wait($"document.activeElement===document.querySelector('{field}')");
                await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText",JsonSerializer.Serialize(new {text}));
                await Wait($"document.querySelector('{field}').value==='{text}'");
                await Click(button);
                await Wait($"[...document.querySelectorAll('.msg-text')].some(e=>e.getClientRects().length && e.innerText==='{text}')");
            }
            async Task StableMigrationSmoke(string qa) {
                for (int i=0;i<250;i++) {
                    if (await view.ExecuteScriptAsync("!!document.querySelector('#composer-input')?.getClientRects().length") == "true") break;
                    if (i==249) throw new TimeoutException();
                    await Task.Delay(100);
                }
                if (await view.ExecuteScriptAsync("!!document.querySelector('#tour-skip')?.getClientRects().length") == "true") {
                    await view.ExecuteScriptAsync("document.querySelector('#tour-skip').click()");
                    await Task.Delay(500);
                }
                if (await view.ExecuteScriptAsync("!document.title.toLowerCase().includes('rume') || !document.body.innerText.includes('preserve this stable message')") != "false") throw new IOException();
                File.WriteAllText(Path.Combine(qa,"stable-ui.ok"),"visible");
            }
            await Wait("document.body.innerText.includes('legacy fixture')");
            await Task.Delay(900);
            if (await view.ExecuteScriptAsync("!!document.querySelector('#tour-skip')?.getClientRects().length") == "true") await Click("#tour-skip");
            var phase = File.ReadAllText(Path.Combine(qa,"phase"));
            if (phase == "send") {
                await Click("#practice-open");
                await Click("#practice-toggle");
                await Wait("document.querySelector('#practice-toggle').innerText==='Disconnect'");
                await Click("#practice-toggle");
                await Wait("document.querySelector('#practice-toggle').innerText==='Reconnect'");
                await Send("#practice-input","#practice-send","Offline note");
                await Wait("document.querySelector('#practice-log').innerText.includes('Queued')");
                await Click("#practice-close");
                await Send("#composer-input","#composer-send","@helper private test");
                await Wait("document.body.innerText.includes('Queued')");
            } else if (phase == "reply") {
                await Wait("document.body.innerText.includes('Synthetic pickup') && document.body.innerText.includes('Delivered to assistant')");
                await Click("#practice-open");
                await Wait("document.querySelector('#practice-log').innerText.includes('Queued')");
                await Click("#practice-toggle");
                await Wait("document.querySelector('#practice-log').innerText.includes('Delivered')");
                await Wait("document.querySelector('#practice-log').innerText.split('Practice helper received: Offline note').length===2");
                await Click("#practice-close");
                await Click(".reply-preview");
                await Send("#reply-input","#reply-send","Owner followup");
            } else if (phase == "resume") {
                await Click("#practice-open");
                const string single = "document.querySelector('#practice-log').innerText.split('Practice helper received: Offline note').length===2 && document.querySelector('#practice-status').innerText.includes('0 queued · 1 delivered')";
                for (int cycle=0;cycle<2;cycle++) {
                    await Wait("document.querySelector('#practice-status').innerText.startsWith('Disconnected') && " + single);
                    await Click("#practice-toggle");
                    await Wait("document.querySelector('#practice-status').innerText.startsWith('Connected') && " + single);
                    if (cycle==0) await Click("#practice-toggle");
                }
                await Click("#practice-close");
            } else if (phase == "connector") {
                await Click("#connector-open");
                await Wait("document.querySelector('#connector-service').innerText.includes('Synthetic test service')");
                await Type("#connector-identity","rakazo-rume");
                await Type("#connector-token",File.ReadAllText(Path.Combine(qa,"agent-mail-token")).Trim());
                await Click("#connector-check");
                await Wait("document.querySelector('#connector-result').innerText.includes('Read-only access verified') && document.querySelector('#connector-token').value === ''");
            } else throw new IOException();
            File.WriteAllText(Path.Combine(qa,phase+".ok"),"visible");
        } catch(Exception e) { File.WriteAllText(Path.Combine(qa,"ui-error"),e.GetType().Name); }
        finally { form.Close(); }
    }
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
                        case "show":
                            form.ShowInTaskbar = true; form.Opacity = 1; form.Show(); form.Activate();
                            if (Environment.GetEnvironmentVariable("HABIFF_RUME_QA_STABLE") == "1") {
                                Emit(new { id, result = true });
                                var stableQa = Path.GetFullPath(Environment.CurrentDirectory);
                                var stableRoot = Environment.GetEnvironmentVariable("HABIFF_RUME_STABLE_APP_ROOT") ?? "";
                                var stableHome = Environment.GetEnvironmentVariable("HABIFF_RUME_HOME") ?? "";
                                var expectedQaParent = Path.GetFullPath(Environment.GetEnvironmentVariable("HABIFF_RUME_STABLE_QA_PARENT") ?? Path.GetTempPath());
                                var stableBoundary = Path.GetFileName(FinalPath(stableQa)).StartsWith("RumeStableMigration-",StringComparison.OrdinalIgnoreCase) &&
                                    SameDirectory(Path.GetDirectoryName(stableQa),expectedQaParent) &&
                                    File.Exists(Path.Combine(stableQa,".rume-qa-stable")) &&
                                    File.ReadAllText(Path.Combine(stableQa,".rume-qa-stable")).Trim() == "synthetic" &&
                                    !string.IsNullOrEmpty(stableRoot) && Directory.Exists(stableRoot) &&
                                    string.Equals(Path.GetFullPath(stableHome),Path.Combine(stableQa,"UserProfile",".habiff-rume"),StringComparison.OrdinalIgnoreCase) &&
                                    string.Equals(Path.GetFullPath(stableRoot),Path.Combine(Path.GetDirectoryName(stableQa),"UserProfile","AppData","Local","Programs","Rume"),StringComparison.OrdinalIgnoreCase) &&
                                    string.Equals(FinalPath(stableRoot),FinalPath(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(stableQa),"UserProfile","AppData","Local","Programs","Rume"))),StringComparison.OrdinalIgnoreCase) &&
                                    string.Equals(FinalPath(AppContext.BaseDirectory),FinalPath(Path.Combine(stableRoot,"app","desktop","native")),StringComparison.OrdinalIgnoreCase);
                                if (!stableBoundary) { form.Close(); return; }
                                await StableMigrationSmoke(stableQa);
                                return;
                            }
                            if (Environment.GetEnvironmentVariable("HABIFF_RUME_QA") is string qa) {
                                Emit(new { id, result = true });
                                await Smoke(view,form,qa);
                                return;
                            }
                            break;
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
