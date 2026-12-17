#!/bin/bash
# Open AudioDive OS in the dev browser (maximized instead of full screen while
# developing). Runs the call from a throwaway extension page.
API=127.0.0.1:47901
EXT=$(curl -s $API/info | python3 -c 'import json,sys; print(json.load(sys.stdin)["extension"])')
TID=$(curl -s $API/cdp -d "{\"method\":\"Target.createTarget\",\"params\":{\"url\":\"chrome-extension://$EXT/os.html?idle\",\"background\":true}}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["targetId"])')
sleep 1
SID=$(curl -s $API/cdp -d "{\"method\":\"Target.attachToTarget\",\"params\":{\"targetId\":\"$TID\",\"flatten\":true}}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["sessionId"])')
curl -s $API/cdp -d "{\"method\":\"Runtime.evaluate\",\"sessionId\":\"$SID\",\"params\":{\"expression\":\"(async()=>{const u=chrome.runtime.getURL('os.html'); const [t]=await chrome.tabs.query({url:u}); const b={left:screen.availLeft,top:screen.availTop,width:screen.availWidth,height:screen.availHeight}; if(t){await chrome.windows.update(t.windowId,{focused:true,...b}); return 'focused'} await chrome.windows.create({url:u,type:'popup',focused:true,...b}); return 'opened'})()\",\"awaitPromise\":true,\"returnByValue\":true}}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["result"].get("value"))'
curl -s $API/cdp -d "{\"method\":\"Target.closeTarget\",\"params\":{\"targetId\":\"$TID\"}}" >/dev/null
