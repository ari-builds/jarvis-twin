#!/usr/bin/env python3
"""Local proxy for Jarvis Twin. Keys stay in this process, not in the browser."""

import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

HOST = os.environ.get("TWIN_PROXY_HOST", "127.0.0.1")
PORT = int(os.environ.get("TWIN_PROXY_PORT", "8788"))
NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
BRAIN_REPO = "ari-builds/jarvis-brain"
_last_model_call = 0.0
_model_lock = threading.Lock()


def json_bytes(value):
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "JarvisTwinProxy/1.0"

    def origin(self):
        origin = self.headers.get("Origin", "")
        if origin == "https://ari-builds.github.io":
            return origin
        parsed = urlsplit(origin)
        if parsed.scheme in ("http", "https") and parsed.hostname in ("127.0.0.1", "localhost"):
            return origin
        return ""

    def cors(self):
        origin = self.origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")

    def send_bytes(self, status, body, content_type="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.cors()
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, value):
        self.send_bytes(status, json_bytes(value))

    def read_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length < 0 or length > 2_000_000:
            self.send_json(413, {"error": "Request body is missing or too large"})
            return None
        return self.rfile.read(length)

    def do_OPTIONS(self):
        if not self.origin():
            self.send_json(403, {"error": "Origin is not allowed"})
            return
        self.send_response(204)
        self.cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ("/health", "/v1/health"):
            self.send_json(200, {
                "ok": True,
                "model_key": bool(os.environ.get("NVIDIA_API_KEY") or os.environ.get("NVIDIA_NIM_API_KEY")),
                "github_key": bool(os.environ.get("GITHUB_ACCESS_TOKEN") or os.environ.get("GH_TOKEN")),
            })
            return
        if path.startswith("/github/"):
            self.github()
            return
        self.send_json(404, {"error": "Not found"})

    def do_POST(self):
        if urlsplit(self.path).path == "/v1/chat/completions":
            self.model()
            return
        self.send_json(404, {"error": "Not found"})

    def do_PUT(self):
        if urlsplit(self.path).path.startswith("/github/"):
            self.github()
            return
        self.send_json(404, {"error": "Not found"})

    def throttle_model(self):
        global _last_model_call
        with _model_lock:
            wait = 3.0 - (time.monotonic() - _last_model_call)
            if wait > 0:
                time.sleep(wait)
            _last_model_call = time.monotonic()

    def model(self):
        key = os.environ.get("NVIDIA_API_KEY") or os.environ.get("NVIDIA_NIM_API_KEY")
        if not key:
            self.send_json(500, {"error": "Set NVIDIA_API_KEY before starting proxy.py"})
            return
        body = self.read_body()
        if body is None:
            return
        for attempt in range(2):
            self.throttle_model()
            req = Request(NVIDIA_URL, data=body, method="POST", headers={
                "Authorization": "Bearer " + key,
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
                "User-Agent": "jarvis-twin-proxy/1.0",
            })
            try:
                with urlopen(req, timeout=240) as upstream:
                    content_type = upstream.headers.get("Content-Type", "application/json")
                    if content_type.startswith("text/event-stream"):
                        self.stream(upstream, content_type)
                    else:
                        self.send_bytes(upstream.status, upstream.read(), content_type)
                return
            except HTTPError as error:
                data = error.read()
                if error.code == 429 and attempt == 0:
                    time.sleep(10)
                    continue
                self.send_bytes(error.code, data, error.headers.get("Content-Type", "application/json"))
                return
            except (URLError, TimeoutError) as error:
                self.send_json(502, {"error": "Model connection failed", "detail": str(error)[:200]})
                return

    def stream(self, upstream, content_type):
        self.send_response(upstream.status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.cors()
        self.end_headers()
        self.close_connection = True
        while True:
            line = upstream.readline()
            if not line:
                break
            self.wfile.write(line)
            self.wfile.flush()

    def github(self):
        token = os.environ.get("GITHUB_ACCESS_TOKEN") or os.environ.get("GH_TOKEN")
        if not token:
            self.send_json(500, {"error": "Set GITHUB_ACCESS_TOKEN before starting proxy.py"})
            return
        path = urlsplit(self.path).path
        match = re.fullmatch(r"/github/repos/([\w.-]+)/([\w.-]+)/contents/(.+)", path)
        if not match or match.group(1) + "/" + match.group(2) != BRAIN_REPO:
            self.send_json(403, {"error": "Only the Twin brain repo is allowed"})
            return
        body = self.read_body() if self.command == "PUT" else None
        if self.command == "PUT" and body is None:
            return
        url = "https://api.github.com/repos/" + BRAIN_REPO + "/contents/" + match.group(3)
        req = Request(url, data=body, method=self.command, headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "jarvis-twin-proxy/1.0",
        })
        try:
            with urlopen(req, timeout=45) as upstream:
                self.send_bytes(upstream.status, upstream.read(), upstream.headers.get("Content-Type", "application/json"))
        except HTTPError as error:
            self.send_bytes(error.code, error.read(), error.headers.get("Content-Type", "application/json"))
        except (URLError, TimeoutError) as error:
            self.send_json(502, {"error": "GitHub connection failed", "detail": str(error)[:200]})

    def log_message(self, fmt, *args):
        print("Twin proxy: " + fmt % args, flush=True)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Twin proxy listening on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
