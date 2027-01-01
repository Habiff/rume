#!/usr/bin/env python3
"""Rume Linux platform webview host (GTK 3 + WebKit2GTK 4.1).

Reads newline-delimited JSON commands from stdin and writes events/results to
stdout. It never opens a browser. The parent Node launcher owns the Rume
service and supplies the local owner-room URL over the pipe.
"""
import json
import sys
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

view = None
window = None
current_url = None


def emit(payload):
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def emit_error(request_id, error):
    emit({"id": request_id, "error": {"message": str(error)}})


def ensure_window():
    global window, view
    if window is not None:
        return
    window = Gtk.Window(title="Rume")
    window.set_default_size(1120, 760)
    view = WebKit2.WebView()
    settings = view.get_settings()
    settings.set_enable_developer_extras(False)
    settings.set_javascript_can_open_windows_automatically(False)
    window.add(view)
    window.connect("destroy", Gtk.main_quit)
    window.show_all()


def handle(message):
    global current_url
    request_id = message.get("id")
    method = message.get("method")
    params = message.get("params") or {}
    try:
        if method == "create":
            ensure_window()
            window.set_title(params.get("title") or "Rume")
            emit({"id": request_id, "result": {"view": "rume-main-window", "title": params.get("title") or "Rume"}})
        elif method == "load":
            ensure_window()
            current_url = params.get("url")
            if not current_url:
                raise ValueError("A webview URL is required.")
            view.load_uri(current_url)
            emit({"id": request_id, "result": {"loaded": current_url}})
        elif method == "show":
            ensure_window()
            window.present()
            emit({"id": request_id, "result": {"visible": True}})
        elif method == "hide":
            if window is not None:
                window.hide()
            emit({"id": request_id, "result": {"visible": False}})
        elif method == "close":
            if window is not None:
                window.destroy()
            emit({"id": request_id, "result": {"closed": True}})
            emit({"event": "closed"})
            GLib.timeout_add(10, Gtk.main_quit)
        else:
            emit_error(request_id, "Unknown method: %s" % method)
    except Exception as error:
        emit_error(request_id, error)


def on_stdin(channel, condition):
    line = channel.readline()
    if not line:
        Gtk.main_quit()
        return False
    try:
        message = json.loads(line)
        if isinstance(message, dict):
            handle(message)
    except Exception as error:
        sys.stderr.write(str(error) + "\n")
    return True


def main():
    Gtk.init([])
    channel = GLib.IOChannel.unix_new(sys.stdin.fileno())
    GLib.io_add_watch(channel, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, on_stdin)
    emit({"event": "ready", "pid": __import__("os").getpid()})
    Gtk.main()


if __name__ == "__main__":
    main()
