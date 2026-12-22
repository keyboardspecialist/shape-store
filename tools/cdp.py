#!/usr/bin/env python3
"""Headless Chrome driver for checking the WebGPU renderer.

usage: cdp.py URL OUT.png [wait_seconds] [js_to_eval_before_shot ...]
Prints console messages / exceptions, saves a screenshot.
"""
import base64, json, subprocess, sys, time, urllib.request, os, shutil
import websocket

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
url, out = sys.argv[1], sys.argv[2]
wait = float(sys.argv[3]) if len(sys.argv) > 3 else 6
scripts = sys.argv[4:]

prof = "/tmp/chrome-shape-cdp"
shutil.rmtree(prof, ignore_errors=True)
proc = subprocess.Popen([
    CHROME, "--headless=new", "--remote-debugging-port=9333", f"--user-data-dir={prof}",
    "--enable-unsafe-webgpu", "--enable-gpu", "--window-size=" + os.environ.get("SIZE", "1280,720"), "--hide-scrollbars",
    "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try:
            tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9333/json"))
            page = [t for t in tabs if t["type"] == "page"][0]
            break
        except Exception:
            time.sleep(0.2)
    ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=30)
    mid = [0]

    def send(method, params=None):
        mid[0] += 1
        ws.send(json.dumps({"id": mid[0], "method": method, "params": params or {}}))
        return mid[0]

    def pump(until_id=None, deadline=None):
        while True:
            if deadline and time.time() > deadline:
                return None
            ws.settimeout(max(0.05, (deadline - time.time())) if deadline else 180)
            try:
                msg = json.loads(ws.recv())
            except websocket.WebSocketTimeoutException:
                return None
            m = msg.get("method")
            if m == "Runtime.consoleAPICalled":
                args = " ".join(str(a.get("value", a.get("description", ""))) for a in msg["params"]["args"])
                print(f"[console.{msg['params']['type']}] {args}")
            elif m == "Runtime.exceptionThrown":
                d = msg["params"]["exceptionDetails"]
                print("[exception]", d.get("exception", {}).get("description", d.get("text")))
            elif m == "Log.entryAdded":
                e = msg["params"]["entry"]
                print(f"[log.{e['level']}] {e['text']}")
            if until_id and msg.get("id") == until_id:
                return msg

    for m in ("Runtime.enable", "Log.enable", "Page.enable"):
        pump(send(m))
    pump(send("Page.navigate", {"url": url}))
    pump(deadline=time.time() + wait)
    for js in scripts:
        r = pump(send("Runtime.evaluate", {"expression": js, "awaitPromise": True, "returnByValue": True}))
        print("[eval]", json.dumps(r.get("result", {}).get("result", {}).get("value"))[:2000])
        pump(deadline=time.time() + 2.5)
    fmt = "jpeg" if out.endswith((".jpg", ".jpeg")) else "png"
    r = pump(send("Page.captureScreenshot", {"format": fmt, "quality": 88} if fmt == "jpeg" else {"format": fmt}))
    with open(out, "wb") as f:
        f.write(base64.b64decode(r["result"]["data"]))
    print("saved", out)
finally:
    proc.terminate()
