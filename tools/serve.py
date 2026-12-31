#!/usr/bin/env python3
"""Static dev server + SHAPE//STUDIO Asset Manager API (zero external deps)."""
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import wave

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MANIFEST_PATH = os.path.join(ROOT, "assets", "manifest.json")
STUDIO_CONFIG_PATH = os.path.join(ROOT, "assets", ".studio_config.json")
RIGS_DIR = os.path.join(ROOT, "assets", "rigs")
RIGS_INDEX = os.path.join(RIGS_DIR, "index.json")
SDF_DIR = os.path.join(ROOT, "assets", "sdf")
SDF_INDEX = os.path.join(SDF_DIR, "index.json")
TEX_DIR = os.path.join(ROOT, "assets", "textures")
TEX_INDEX = os.path.join(TEX_DIR, "index.json")
GRAMMAR_DIR = os.path.join(ROOT, "assets", "grammars")
GRAMMAR_INDEX = os.path.join(GRAMMAR_DIR, "index.json")
BACKUP_DIR = os.path.join(ROOT, "assets", ".studio_backup")
DEFAULT_SA3_URL = "http://127.0.0.1:8188"
SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_\- ]{1,64}$")


def load_sa3_url():
    if os.path.exists(STUDIO_CONFIG_PATH):
        try:
            with open(STUDIO_CONFIG_PATH, "r", encoding="utf-8") as f:
                u = json.load(f).get("sa3_url")
                if u:
                    return u
        except Exception:
            pass
    return DEFAULT_SA3_URL


def save_sa3_url(url):
    os.makedirs(os.path.dirname(STUDIO_CONFIG_PATH), exist_ok=True)
    with open(STUDIO_CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump({"sa3_url": url}, f, indent=2)


def list_rigs():
    os.makedirs(RIGS_DIR, exist_ok=True)
    rigs = []
    for fn in sorted(os.listdir(RIGS_DIR)):
        if not fn.endswith(".json") or fn == "index.json":
            continue
        fp = os.path.join(RIGS_DIR, fn)
        try:
            with open(fp, "r", encoding="utf-8") as f:
                rigs.append(json.load(f))
        except Exception:
            pass
    return rigs


def rebuild_rigs_index():
    rigs = list_rigs()
    idx = [
        {
            "id": r.get("id"),
            "name": r.get("name") or r.get("id"),
            "category": r.get("category") or "class",
            "targetSlot": r.get("targetSlot", 0),
            "overrideGame": bool(r.get("overrideGame", False)),
            "file": f"assets/rigs/{r.get('id')}.json",
        }
        for r in rigs if r.get("id")
    ]
    tmp = RIGS_INDEX + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "rigs": idx}, f, indent=2)
    os.replace(tmp, RIGS_INDEX)
    return rigs


def list_sdf_volumes():
    os.makedirs(SDF_DIR, exist_ok=True)
    vols = []
    for fn in sorted(os.listdir(SDF_DIR)):
        if not fn.endswith(".sdf3d"):
            continue
        vid = os.path.splitext(fn)[0]
        fp = os.path.join(SDF_DIR, fn)
        st = os.stat(fp)
        vols.append({
            "id": vid,
            "file": f"assets/sdf/{fn}",
            "size": st.st_size,
            "mtime": int(st.st_mtime * 1000),
        })
    return vols


def rebuild_sdf_index():
    vols = list_sdf_volumes()
    tmp = SDF_INDEX + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "volumes": vols}, f, indent=2)
    os.replace(tmp, SDF_INDEX)
    return vols


def list_textures():
    os.makedirs(TEX_DIR, exist_ok=True)
    texs = []
    for fn in sorted(os.listdir(TEX_DIR)):
        low = fn.lower()
        if not (low.endswith(".png") or low.endswith(".jpg") or low.endswith(".jpeg") or low.endswith(".webp")):
            continue
        tid = os.path.splitext(fn)[0]
        fp = os.path.join(TEX_DIR, fn)
        st = os.stat(fp)
        texs.append({
            "id": tid,
            "file": f"assets/textures/{fn}",
            "size": st.st_size,
            "mtime": int(st.st_mtime * 1000),
        })
    return texs


def rebuild_textures_index():
    texs = list_textures()
    tmp = TEX_INDEX + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "textures": texs}, f, indent=2)
    os.replace(tmp, TEX_INDEX)
    return texs


def list_grammars():
    os.makedirs(GRAMMAR_DIR, exist_ok=True)
    items = []
    for fn in sorted(os.listdir(GRAMMAR_DIR)):
        if not fn.endswith(".json") or fn == "index.json":
            continue
        fp = os.path.join(GRAMMAR_DIR, fn)
        try:
            with open(fp, "r", encoding="utf-8") as f:
                items.append(json.load(f))
        except Exception:
            pass
    return items


def rebuild_grammars_index():
    items = list_grammars()
    idx = [
        {
            "id": g.get("id"),
            "name": g.get("name") or g.get("id"),
            "ruleName": g.get("ruleName") or g.get("id"),
            "domain": g.get("domain") or "city",
            "mode": g.get("mode") or "visual",
            "enabled": bool(g.get("enabled", True)),
            "themes": g.get("themes") or [],
            "slotKind": g.get("slotKind") or "wall",
            "file": f"assets/grammars/{g.get('id')}.json",
        }
        for g in items if g.get("id")
    ]
    tmp = GRAMMAR_INDEX + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "grammars": idx}, f, indent=2)
    os.replace(tmp, GRAMMAR_INDEX)
    return items


def load_manifest():
    if os.path.exists(MANIFEST_PATH):
        with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {"version": 1, "sa3_url": DEFAULT_SA3_URL, "items": []}


def save_manifest(data):
    os.makedirs(os.path.dirname(MANIFEST_PATH), exist_ok=True)
    tmp = MANIFEST_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, MANIFEST_PATH)


def safe_rel_path(rel):
    rel = rel.lstrip("/").replace("\\", "/")
    full = os.path.abspath(os.path.join(ROOT, rel))
    assets_root = os.path.abspath(os.path.join(ROOT, "assets"))
    if not (full == assets_root or full.startswith(assets_root + os.sep)):
        raise ValueError("Path escapes assets/")
    return full


def probe_audio_file(full_path):
    info = {"exists": False, "size": 0, "mtime": 0, "actual_duration": None, "actual_sr": None, "actual_channels": None}
    if not os.path.exists(full_path):
        return info
    st = os.stat(full_path)
    info["exists"] = True
    info["size"] = st.st_size
    info["mtime"] = int(st.st_mtime * 1000)
    if full_path.lower().endswith(".wav"):
        try:
            with wave.open(full_path, "rb") as w:
                sr = w.getframerate()
                n = w.getnframes()
                info["actual_sr"] = sr
                info["actual_channels"] = w.getnchannels()
                info["actual_duration"] = round(n / float(sr), 3) if sr else None
        except Exception:
            pass
    return info


def backup_path_for(item_type, item_id, ext):
    os.makedirs(BACKUP_DIR, exist_ok=True)
    safe = re.sub(r"[^a-zA-Z0-9_\-]", "_", f"{item_type}__{item_id}")
    return os.path.join(BACKUP_DIR, f"{safe}{ext}")


class StudioHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        if not getattr(self, "_custom_cache", False):
            if self.path.startswith("/api/"):
                self.send_header("Cache-Control", "no-store, must-revalidate")
            else:
                self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):
        self._custom_cache = False
        path = self.translate_path(self.path)
        if os.path.isfile(path):
            try:
                st = os.stat(path)
                etag = f'W/"{st.st_size:x}-{st.st_mtime_ns:x}"'
                inm = (self.headers.get("If-None-Match") or "").strip()
                if inm == etag:
                    self._custom_cache = True
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    return None
                f = open(path, "rb")
                ctype = self.guess_type(path)
                self._custom_cache = True
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(st.st_size))
                self.send_header("Last-Modified", self.date_time_string(st.st_mtime))
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                return f
            except OSError:
                pass
        return super().send_head()

    def _send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        return self.rfile.read(length) if length > 0 else b""

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/assets":
            m = load_manifest()
            items = []
            for it in m.get("items", []):
                row = dict(it)
                try:
                    full = safe_rel_path(it["file"])
                    row.update(probe_audio_file(full))
                    ext = os.path.splitext(full)[1] or ".wav"
                    row["has_backup"] = os.path.exists(backup_path_for(it.get("type", "sfx"), it["id"], ext))
                except Exception:
                    row["exists"] = False
                    row["has_backup"] = False
                items.append(row)
            return self._send_json(200, {"version": m.get("version", 1), "sa3_url": load_sa3_url(), "items": items})

        if parsed.path == "/api/rigs":
            return self._send_json(200, {"rigs": list_rigs()})

        if parsed.path == "/api/sdf":
            return self._send_json(200, {"volumes": list_sdf_volumes()})

        if parsed.path == "/api/textures":
            return self._send_json(200, {"textures": list_textures()})

        if parsed.path == "/api/grammars":
            return self._send_json(200, {"grammars": list_grammars()})

        if parsed.path == "/api/sa3/health":
            qs = urllib.parse.parse_qs(parsed.query)
            base = (qs.get("url", [None])[0] or load_sa3_url()).rstrip("/")
            try:
                req = urllib.request.Request(f"{base}/health", method="GET")
                with urllib.request.urlopen(req, timeout=4) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                return self._send_json(200, {"ok": True, "url": base, **data})
            except Exception as e:
                return self._send_json(200, {"ok": False, "url": base, "error": str(e)})

        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/sa3/config":
            try:
                req = json.loads(self._read_body() or b"{}")
                url = str(req.get("sa3_url", "")).strip().rstrip("/")
                if not (url.startswith("http://") or url.startswith("https://")):
                    return self._send_json(400, {"error": "Invalid URL"})
                save_sa3_url(url)
                return self._send_json(200, {"ok": True, "sa3_url": url})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/sa3/generate":
            try:
                req = json.loads(self._read_body() or b"{}")
                base = str(req.get("sa3_url") or load_sa3_url()).strip().rstrip("/")
                payload = json.dumps({
                    "prompt": str(req.get("prompt", "")).strip(),
                    "negative_prompt": req.get("negative_prompt") or None,
                    "duration": float(req.get("duration", 2.0)),
                    "steps": int(req.get("steps", 8)),
                    "cfg_scale": float(req.get("cfg_scale", 1.0)),
                    "seed": int(req.get("seed", -1)),
                }).encode("utf-8")
                up = urllib.request.Request(
                    f"{base}/generate",
                    data=payload,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(up, timeout=240) as resp:
                    wav_bytes = resp.read()
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.end_headers()
                self.wfile.write(wav_bytes)
                return
            except urllib.error.URLError as e:
                return self._send_json(502, {"error": f"Stable Audio 3 server unreachable: {e}"})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/assets/save":
            # Accepts either raw audio/wav body with metadata in X-Asset-Meta JSON header,
            # OR JSON metadata-only update (saving prompt/seed/notes without overwriting audio).
            try:
                ctype = self.headers.get("Content-Type", "")
                raw = self._read_body()
                if "application/json" in ctype:
                    meta = json.loads(raw or b"{}")
                    wav_bytes = None
                else:
                    meta_hdr = self.headers.get("X-Asset-Meta", "{}")
                    meta = json.loads(urllib.parse.unquote(meta_hdr))
                    wav_bytes = raw

                item_id = str(meta.get("id", "")).strip()
                item_type = str(meta.get("type", "sfx")).strip()
                if not item_id or not SAFE_ID_RE.match(item_id):
                    return self._send_json(400, {"error": "Invalid asset id"})
                if item_type not in ("sfx", "music"):
                    return self._send_json(400, {"error": "Invalid asset type"})

                m = load_manifest()
                items = m.setdefault("items", [])
                entry = next((x for x in items if x["id"] == item_id and x.get("type") == item_type), None)
                if entry is None:
                    ext = ".wav"
                    rel_file = f"assets/sfx/{item_id}{ext}" if item_type == "sfx" else f"assets/music/{item_id}{ext}"
                    entry = {
                        "id": item_id,
                        "type": item_type,
                        "name": meta.get("name") or item_id,
                        "category": meta.get("category") or ("Zone Music" if item_type == "music" else "Custom"),
                        "file": rel_file,
                        "prompt": "",
                        "negative_prompt": "",
                        "duration": 2.0,
                        "sample_rate": 24000 if item_type == "sfx" else 44100,
                        "stereo": item_type == "music",
                        "steps": 8,
                        "cfg_scale": 1.0,
                        "seed": 100,
                    }
                    items.append(entry)

                for k in ("name", "category", "prompt", "negative_prompt", "duration", "max_trim", "sample_rate", "stereo", "steps", "cfg_scale", "seed"):
                    if k in meta and meta[k] is not None:
                        entry[k] = meta[k]

                if wav_bytes:
                    target_rel = entry["file"]
                    # If replacing a music .mp3 with edited WAV, save as .wav (or keep .mp3 via afconvert? afconvert doesn't encode mp3; update file to .wav if needed, or preserve .wav)
                    if target_rel.lower().endswith(".mp3"):
                        # Keep original mp3 untouched as backup and write .wav version (or check if audio.js uses it)
                        target_rel = os.path.splitext(target_rel)[0] + ".wav"
                        old_full = safe_rel_path(entry["file"])
                        if os.path.exists(old_full):
                            shutil.copy2(old_full, backup_path_for(item_type, item_id, ".mp3"))
                        entry["file"] = target_rel
                    full = safe_rel_path(target_rel)
                    os.makedirs(os.path.dirname(full), exist_ok=True)
                    ext = os.path.splitext(full)[1] or ".wav"
                    if os.path.exists(full):
                        shutil.copy2(full, backup_path_for(item_type, item_id, ext))

                    # Optional resampling with macOS afconvert if target sample_rate differs
                    want_sr = int(entry.get("sample_rate") or 0)
                    want_ch = 2 if entry.get("stereo") else 1
                    wrote = False
                    if want_sr > 0 and os.path.exists("/usr/bin/afconvert"):
                        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
                            tmp_in = tf.name
                        try:
                            with open(tmp_in, "wb") as f:
                                f.write(wav_bytes)
                            tmp_out = full + ".tmp.wav"
                            subprocess.run(
                                ["/usr/bin/afconvert", "-f", "WAVE", "-d", f"LEI16@{want_sr}", "-c", str(want_ch), tmp_in, tmp_out],
                                check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            )
                            os.replace(tmp_out, full)
                            wrote = True
                        except Exception:
                            pass
                        finally:
                            if os.path.exists(tmp_in):
                                os.remove(tmp_in)
                    if not wrote:
                        tmp_out = full + ".tmp"
                        with open(tmp_out, "wb") as f:
                            f.write(wav_bytes)
                        os.replace(tmp_out, full)

                save_manifest(m)
                full = safe_rel_path(entry["file"])
                ext = os.path.splitext(full)[1] or ".wav"
                out_row = dict(entry)
                out_row.update(probe_audio_file(full))
                out_row["has_backup"] = os.path.exists(backup_path_for(item_type, item_id, ext))
                return self._send_json(200, {"ok": True, "item": out_row})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/assets/revert":
            try:
                req = json.loads(self._read_body() or b"{}")
                item_id = str(req.get("id", "")).strip()
                item_type = str(req.get("type", "sfx")).strip()
                m = load_manifest()
                entry = next((x for x in m.get("items", []) if x["id"] == item_id and x.get("type") == item_type), None)
                if not entry:
                    return self._send_json(404, {"error": "Asset not found"})
                full = safe_rel_path(entry["file"])
                ext = os.path.splitext(full)[1] or ".wav"
                bkp = backup_path_for(item_type, item_id, ext)
                if not os.path.exists(bkp):
                    # Also check .mp3 backup if music was converted from mp3
                    bkp_mp3 = backup_path_for(item_type, item_id, ".mp3")
                    if os.path.exists(bkp_mp3):
                        mp3_rel = os.path.splitext(entry["file"])[0] + ".mp3"
                        shutil.copy2(bkp_mp3, safe_rel_path(mp3_rel))
                        entry["file"] = mp3_rel
                        save_manifest(m)
                        out_row = dict(entry)
                        out_row.update(probe_audio_file(safe_rel_path(mp3_rel)))
                        out_row["has_backup"] = True
                        return self._send_json(200, {"ok": True, "item": out_row})
                    return self._send_json(404, {"error": "No backup available"})
                shutil.copy2(bkp, full)
                out_row = dict(entry)
                out_row.update(probe_audio_file(full))
                out_row["has_backup"] = True
                return self._send_json(200, {"ok": True, "item": out_row})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/assets/delete":
            try:
                req = json.loads(self._read_body() or b"{}")
                item_id = str(req.get("id", "")).strip()
                item_type = str(req.get("type", "sfx")).strip()
                m = load_manifest()
                items = m.get("items", [])
                idx = next((i for i, x in enumerate(items) if x["id"] == item_id and x.get("type") == item_type), -1)
                if idx < 0:
                    return self._send_json(404, {"error": "Asset not found"})
                entry = items.pop(idx)
                save_manifest(m)
                if req.get("delete_file"):
                    full = safe_rel_path(entry["file"])
                    if os.path.exists(full):
                        ext = os.path.splitext(full)[1] or ".wav"
                        shutil.move(full, backup_path_for(item_type, item_id, ext))
                return self._send_json(200, {"ok": True})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/rigs/save":
            try:
                rig = json.loads(self._read_body() or b"{}")
                rid = str(rig.get("id", "")).strip()
                if not rid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", rid):
                    return self._send_json(400, {"error": "Invalid rig id (use letters, digits, _ or -)"})
                os.makedirs(RIGS_DIR, exist_ok=True)
                fp = os.path.join(RIGS_DIR, f"{rid}.json")
                if os.path.exists(fp):
                    shutil.copy2(fp, backup_path_for("rig", rid, ".json"))
                tmp = fp + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(rig, f, indent=2)
                os.replace(tmp, fp)
                rebuild_rigs_index()
                return self._send_json(200, {"ok": True, "rig": rig})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/rigs/delete":
            try:
                req = json.loads(self._read_body() or b"{}")
                rid = str(req.get("id", "")).strip()
                if not rid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", rid):
                    return self._send_json(400, {"error": "Invalid rig id"})
                fp = os.path.join(RIGS_DIR, f"{rid}.json")
                if os.path.exists(fp):
                    shutil.move(fp, backup_path_for("rig", rid, ".json"))
                rebuild_rigs_index()
                return self._send_json(200, {"ok": True})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/sdf/save":
            try:
                vid = str(self.headers.get("X-Sdf-Id", "")).strip()
                if not vid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", vid):
                    return self._send_json(400, {"error": "Invalid volume id"})
                raw = self._read_body()
                if len(raw) < 32 or raw[:4] != b"SDF3":
                    return self._send_json(400, {"error": "Invalid .sdf3d binary payload"})
                os.makedirs(SDF_DIR, exist_ok=True)
                fp = os.path.join(SDF_DIR, f"{vid}.sdf3d")
                tmp = fp + ".tmp"
                with open(tmp, "wb") as f:
                    f.write(raw)
                os.replace(tmp, fp)
                vols = rebuild_sdf_index()
                return self._send_json(200, {"ok": True, "id": vid, "file": f"assets/sdf/{vid}.sdf3d", "size": len(raw), "volumes": vols})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/textures/upload":
            try:
                tid = str(self.headers.get("X-Tex-Id", "")).strip()
                ext = str(self.headers.get("X-Tex-Ext", ".png")).strip().lower()
                if ext not in (".png", ".jpg", ".jpeg", ".webp"):
                    ext = ".png"
                if not tid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", tid):
                    return self._send_json(400, {"error": "Invalid texture id"})
                raw = self._read_body()
                if len(raw) < 16 or len(raw) > 8 * 1024 * 1024:
                    return self._send_json(400, {"error": "Invalid image size"})
                os.makedirs(TEX_DIR, exist_ok=True)
                fp = os.path.join(TEX_DIR, f"{tid}{ext}")
                tmp = fp + ".tmp"
                with open(tmp, "wb") as f:
                    f.write(raw)
                os.replace(tmp, fp)
                texs = rebuild_textures_index()
                return self._send_json(200, {"ok": True, "id": tid, "file": f"assets/textures/{tid}{ext}", "size": len(raw), "textures": texs})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/textures/delete":
            try:
                req = json.loads(self._read_body() or b"{}")
                tid = str(req.get("id", "")).strip()
                if not tid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", tid):
                    return self._send_json(400, {"error": "Invalid texture id"})
                os.makedirs(TEX_DIR, exist_ok=True)
                for ext in (".png", ".jpg", ".jpeg", ".webp"):
                    fp = os.path.join(TEX_DIR, f"{tid}{ext}")
                    if os.path.exists(fp):
                        shutil.move(fp, backup_path_for("tex", tid, ext))
                texs = rebuild_textures_index()
                return self._send_json(200, {"ok": True, "textures": texs})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/grammars/save":
            try:
                comp = json.loads(self._read_body() or b"{}")
                gid = str(comp.get("id", "")).strip()
                if not gid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", gid):
                    return self._send_json(400, {"error": "Invalid grammar id (use letters, digits, _ or -)"})
                os.makedirs(GRAMMAR_DIR, exist_ok=True)
                fp = os.path.join(GRAMMAR_DIR, f"{gid}.json")
                if os.path.exists(fp):
                    shutil.copy2(fp, backup_path_for("grammar", gid, ".json"))
                tmp = fp + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(comp, f, indent=2)
                os.replace(tmp, fp)
                items = rebuild_grammars_index()
                return self._send_json(200, {"ok": True, "grammar": comp, "grammars": items})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        if parsed.path == "/api/grammars/delete":
            try:
                req = json.loads(self._read_body() or b"{}")
                gid = str(req.get("id", "")).strip()
                if not gid or not re.match(r"^[a-zA-Z0-9_\-]{1,64}$", gid):
                    return self._send_json(400, {"error": "Invalid grammar id"})
                fp = os.path.join(GRAMMAR_DIR, f"{gid}.json")
                if os.path.exists(fp):
                    shutil.move(fp, backup_path_for("grammar", gid, ".json"))
                items = rebuild_grammars_index()
                return self._send_json(200, {"ok": True, "grammars": items})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})

        return self._send_json(404, {"error": "Not found"})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    print(f"SHAPE//STUDIO + Dev Server listening on http://0.0.0.0:{port}", flush=True)
    http.server.ThreadingHTTPServer(("", port), StudioHandler).serve_forever()
