# Serves this folder on http://localhost:8765 for Pocket (start.bat runs this).
# Every response says "don't cache", so after an update the browser never mixes old and new files.
import http.server, os, sys, webbrowser

args = [a for a in sys.argv[1:] if not a.startswith('--')]
PORT = int(args[0]) if args else 8765
OPEN = '--no-browser' not in sys.argv
os.chdir(os.path.dirname(os.path.abspath(__file__)))

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        super().end_headers()
    def log_message(self, fmt, *args):
        pass  # keep the window quiet

url = f'http://localhost:{PORT}/index.html'
try:
    server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
except OSError:
    print(f'Port {PORT} is busy: Pocket is probably already running. Opening it.')
    if OPEN: webbrowser.open(url)
    sys.exit(0)
print(f'Pocket is running at {url}')
print('Use that address (localhost). Close this window to stop Pocket.')
if OPEN: webbrowser.open(url)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
