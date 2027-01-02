# Rume desktop webview preview

This increment adds a **platform-neutral desktop shell** around the existing
Rume server and production owner-room UI. It is not a browser shortcut.

## What is implemented

- `src/desktop-shell.mjs`: owns an optional background Rume service and a
  platform-webview adapter.
- `src/desktop-webview.mjs`: defines the WebView2, WKWebView, and WebKitGTK
  adapter boundary and safe navigation policy.
- `desktop/preview-manifest.json`: records the runtime, UI entry, native
  platform requirements, and truthful wake capability.
- Focused tests cover service start/reuse, no browser fallback, token
  redaction, external-service preservation, and stop behavior.

## What is not claimed

- No native WebView2, WKWebView, or WebKitGTK binary has been built here.
- No installer, auto-update, OS service registration, or native lifecycle
  acceptance is claimed.
- The existing CLI `open` command remains a browser action. The desktop shell
  does not use it.
- Supported wake means a supported task callback. Polling remains available;
  there is no universal wake claim.

## Native launcher contract

The platform launcher creates the appropriate webview and passes it to
`createDesktopShell({ home, servePath, webview, ... })`. The launcher must not
open `http://127.0.0.1` in a browser. It must load the production room into
the platform webview and call `shell.start()`.

The managed lane currently has Node/npm but no C/C++ compiler, GTK/WebKitGTK
development packages, or macOS/Windows SDKs. A native preview therefore needs
an existing authorized platform toolchain route; the manifest does not pretend
that artifact exists.
