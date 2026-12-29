#!/usr/bin/env python3
"""Static server + result sink for headless browser tests."""
import http.server, socketserver, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESULT = '/tmp/browser-result.json'

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_POST(self):
        if self.path.startswith('/__result'):
            n = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(n)
            with open(RESULT, 'wb') as f:
                f.write(body)
            self.send_response(200)
            self.send_header('Content-Length', '2')
            self.end_headers()
            self.wfile.write(b'ok')
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, *a):
        pass

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    if os.path.exists(RESULT):
        os.remove(RESULT)
    with Server(('127.0.0.1', port), Handler) as httpd:
        httpd.serve_forever()
