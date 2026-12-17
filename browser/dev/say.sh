#!/bin/bash
# Speak a recorded 16 kHz PCM16 mono file into the running voice session.
#   browser/dev/say.sh .cache/b.pcm
python3 - "$1" <<'EOF'
import base64, json, sys, urllib.request
b64 = base64.b64encode(open(sys.argv[1], 'rb').read()).decode()
req = urllib.request.Request('http://127.0.0.1:47901/panel', data=json.dumps({'expr': 'AD.injectBase64("%s"), "injected"' % b64}).encode())
print(urllib.request.urlopen(req, timeout=30).read().decode())
EOF
