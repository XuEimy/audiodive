#!/usr/bin/env python3
"""Copy the settings in .env.local into AudioDive OS of the dev browser.

Never prints the key: only its length.
    python3 browser/dev/set-key.py
"""
import json
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
env = {}
for line in open(os.path.join(ROOT, '.env.local'), encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1)
        env[k.strip()] = v.strip().strip('"\'')

patch = {'apiKey': env.get('DASHSCOPE_API_KEY', ''), 'workspaceId': env.get('WORKSPACE_ID', ''),
         'region': env.get('REGION', 'cn-beijing')}
if env.get('VOICE'):
    patch['voice'] = env['VOICE']
if env.get('AGENT_MODEL'):
    patch['agentModel'] = env['AGENT_MODEL']

expr = ('AD.saveSettings(%s).then(() => { document.getElementById("settings").hidden = true;'
        ' return [AD.settings.workspaceId.slice(0, 4), AD.settings.region, AD.settings.voice,'
        ' AD.settings.agentModel, AD.settings.apiKey.length] })') % json.dumps(patch)
req = urllib.request.Request('http://127.0.0.1:47901/panel', data=json.dumps({'expr': expr}).encode())
print(urllib.request.urlopen(req, timeout=20).read().decode())
