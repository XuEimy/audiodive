#!/usr/bin/env python3
"""Development harness: run a browser with the AudioDive extension loaded and
expose a small local API for driving it.

    python3 browser/dev/devchrome.py [--browser PATH] [--port 47901]

The browser talks DevTools over a pipe (needed for Extensions.loadUnpacked).
Local API on 127.0.0.1:<port>:
    POST /cdp    {"method", "params", "sessionId"?}  -> raw DevTools result
    POST /panel  {"expr"}                           -> evaluate in AudioDive OS (os.html, await-ed)
    POST /sw     {"expr"}                           -> evaluate in the service worker
    GET  /info                                      -> extension id, targets
"""
import argparse, json, os, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
EXT = os.path.join(ROOT, 'browser', 'extension')

ap = argparse.ArgumentParser()
ap.add_argument('--browser', default='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
ap.add_argument('--profile', default=os.path.join(ROOT, '.cache', 'chrome-dev'))
ap.add_argument('--port', type=int, default=47901)
ap.add_argument('--url', default='https://www.bing.com')
args = ap.parse_args()


class Pipe:
    def __init__(self, write_fd, read_fd):
        self.w, self.r = os.fdopen(write_fd, 'wb', buffering=0), os.fdopen(read_fd, 'rb', buffering=0)
        self.lock = threading.Lock()
        self.next_id = 0
        self.waiting = {}
        self.events = []
        threading.Thread(target=self.reader, daemon=True).start()

    def reader(self):
        buf = b''
        while True:
            chunk = self.r.read(65536)
            if not chunk:
                print('browser pipe closed', flush=True)
                os._exit(0)
            buf += chunk
            while b'\0' in buf:
                raw, buf = buf.split(b'\0', 1)
                m = json.loads(raw)
                if 'id' in m and m['id'] in self.waiting:
                    ev, box = self.waiting.pop(m['id'])
                    box.append(m)
                    ev.set()
                elif 'method' in m:
                    self.events.append(m)
                    del self.events[:-500]

    def send(self, method, params=None, session=None, timeout=30):
        with self.lock:
            self.next_id += 1
            i = self.next_id
            ev, box = threading.Event(), []
            self.waiting[i] = (ev, box)
            msg = {'id': i, 'method': method, 'params': params or {}}
            if session:
                msg['sessionId'] = session
            self.w.write(json.dumps(msg).encode() + b'\0')
        if not ev.wait(timeout):
            self.waiting.pop(i, None)
            return {'error': {'message': 'timeout'}}
        return box[0]


r1, w1 = os.pipe()   # we write, browser reads on fd 3
r2, w2 = os.pipe()   # browser writes on fd 4, we read
os.makedirs(args.profile, exist_ok=True)
cmd = [args.browser, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
       '--user-data-dir=' + args.profile, '--no-first-run', '--no-default-browser-check',
       '--silent-debugger-extension-api', '--autoplay-policy=no-user-gesture-required',
       '--lang=zh-CN', args.url]


def child_fds():
    os.dup2(r1, 3)
    os.dup2(w2, 4)


proc = subprocess.Popen(cmd, preexec_fn=child_fds, close_fds=False,
                        stdout=subprocess.DEVNULL, stderr=open(os.path.join(ROOT, '.cache', 'chrome-dev.log'), 'w'))
os.close(r1)
os.close(w2)
cdp = Pipe(w1, r2)

r = cdp.send('Extensions.loadUnpacked', {'path': EXT})
EXT_ID = r.get('result', {}).get('id')
print('loadUnpacked:', json.dumps(r)[:300], flush=True)
cdp.send('Target.setDiscoverTargets', {'discover': True})
if EXT_ID:
    cdp.send('Browser.grantPermissions', {'origin': 'chrome-extension://' + EXT_ID, 'permissions': ['audioCapture']})

sessions = {}


def target(kind):
    """Attach (once) to AudioDive OS or the service worker."""
    want = 'chrome-extension://%s/%s' % (EXT_ID, 'os.html' if kind == 'panel' else 'background.js')
    infos = cdp.send('Target.getTargets').get('result', {}).get('targetInfos', [])
    for t in infos:
        if t['url'].startswith(want) and 'grant' not in t['url'] and 'idle' not in t['url']:
            sid = sessions.get(t['targetId'])
            if not sid:
                sid = cdp.send('Target.attachToTarget', {'targetId': t['targetId'], 'flatten': True})['result']['sessionId']
                sessions[t['targetId']] = sid
            return sid
    return None


def evaluate(kind, expr):
    sid = target(kind)
    if not sid:
        return {'error': 'no %s target' % kind}
    r = cdp.send('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True,
                                      'userGesture': True}, session=sid, timeout=60)
    res = r.get('result', {})
    if 'exceptionDetails' in res:
        return {'error': res['exceptionDetails'].get('exception', {}).get('description') or res['exceptionDetails'].get('text')}
    return {'value': res.get('result', {}).get('value')}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False, indent=1).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/info':
            infos = cdp.send('Target.getTargets').get('result', {}).get('targetInfos', [])
            return self.reply({'extension': EXT_ID, 'targets': [(t['type'], t['url'][:100]) for t in infos]})
        self.reply({'error': 'not found'}, 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        if self.path == '/cdp':
            return self.reply(cdp.send(body['method'], body.get('params'), body.get('sessionId'), body.get('timeout', 30)))
        if self.path in ('/panel', '/sw'):
            return self.reply(evaluate(self.path[1:], body['expr']))
        self.reply({'error': 'not found'}, 404)


print('dev API on 127.0.0.1:%d' % args.port, flush=True)
ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
