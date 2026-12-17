#!/bin/bash
# Evaluate an expression in the AudioDive side panel of the dev browser and
# print a short summary (tool outcomes: ok, ms, title, first lines of page).
#   browser/dev/p.sh "AD.tools.run('open_url',{url:'bilibili.com'})"
EXPR="$1"
python3 - "$EXPR" "${2:-14}" <<'EOF'
import json, sys, urllib.request
expr = sys.argv[1]
req = urllib.request.Request('http://127.0.0.1:47901/panel', data=json.dumps({'expr': expr}).encode())
r = json.loads(urllib.request.urlopen(req, timeout=90).read())
v = r.get('value', r)
if isinstance(v, dict) and 'ok' in v and 'ms' in v:
    res = v.get('result') or {}
    print('ok=%s ms=%s %s' % (v['ok'], v['ms'], v.get('error') or ''))
    for k in ('tab', 'title', 'url', 'note'):
        if res.get(k): print('%s: %s' % (k, res[k]))
    page = res.get('page') or v.get('pageNow') or ''
    print('\n'.join(page.split('\n')[:int(sys.argv[2]) if len(sys.argv) > 2 else 14]))
    if 'tabs' in res: print(json.dumps(res['tabs'], ensure_ascii=False))
else:
    print(json.dumps(v, ensure_ascii=False, indent=1)[:3000])
EOF
