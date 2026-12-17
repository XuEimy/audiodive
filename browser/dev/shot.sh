#!/bin/bash
# Screenshot the active tab of the dev browser into .cache/shot.jpg
python3 - <<'EOF'
import base64, json, urllib.request
def cdp(method, params=None, sid=None):
    body = {'method': method, 'params': params or {}}
    if sid: body['sessionId'] = sid
    req = urllib.request.Request('http://127.0.0.1:47901/cdp', data=json.dumps(body).encode())
    return json.loads(urllib.request.urlopen(req, timeout=30).read())
expr = 'chrome.tabs.query({active:true,currentWindow:true}).then(([t])=>t.url)'
req = urllib.request.Request('http://127.0.0.1:47901/panel', data=json.dumps({'expr': expr}).encode())
url = json.loads(urllib.request.urlopen(req, timeout=30).read())['value']
tid = next(t['targetId'] for t in cdp('Target.getTargets')['result']['targetInfos'] if t['type'] == 'page' and t['url'] == url)
sid = cdp('Target.attachToTarget', {'targetId': tid, 'flatten': True})['result']['sessionId']
r = cdp('Page.captureScreenshot', {'format': 'jpeg', 'quality': 60}, sid)
open('.cache/shot.jpg', 'wb').write(base64.b64decode(r['result']['data']))
cdp('Target.detachFromTarget', {'sessionId': sid})
print('saved', url)
EOF
