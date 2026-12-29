#!/usr/bin/env python3
"""Angka YouTube yang tidak ada di halaman publik, per video Stroll with Mitch: lama ditonton, dibagikan, pengikut baru, kurva berhenti nonton, asal penonton.
python3 tools/yt_stats.py   ->  dashboard/state/youtube.json (YouTube sendiri terlambat 2 sampai 3 hari)

Izin channel sudah ada di Postiz milik pengguna (disetujui pengguna 24 Des 2026). Bagian REMOTE di bawah dikirim lewat ssh dan dijalankan di server itu tanpa disimpan di sana.
Hanya membaca: satu baris tabel Integration (channel Mitch saja) dan YouTube Analytics API. Token tidak pernah keluar dari server; yang kembali hanya angka.
Alamat server dan kuncinya dibaca dari ../ai-video-inthisworld/tools/publish/analytics_pull.sh, supaya tidak ditulis dua kali."""
import datetime as dt
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT, AKUN = ROOT / "dashboard/state/youtube.json", ROOT / "dashboard/state/akun.json"
PULL = Path(os.environ.get("NGH_VID") or ROOT) / "../ai-video-inthisworld/tools/publish/analytics_pull.sh"
HANDLE = "StrollwithMitch"

REMOTE = r'''
import concurrent.futures as cf, datetime as dt, json, re, subprocess, sys, urllib.error, urllib.parse, urllib.request
profile, ids = sys.argv[1], sys.argv[2:]
assert re.fullmatch(r"@[a-z0-9_.-]+", profile) and all(re.fullmatch(r"[\w-]{11}", i) for i in ids)
rows = [l.split("\t") for l in subprocess.check_output(["docker", "exec", "postiz-postgres", "psql", "-U", "postiz-user", "-d", "postiz-db-local", "-At", "-F", "\t", "-c",
    "set default_transaction_read_only = on; select coalesce(\"refreshToken\", '') from \"Integration\" where \"deletedAt\" is null and \"providerIdentifier\" = 'youtube' and lower(profile) = '" + profile + "'"], text=True).splitlines() if l and l != "SET"]
if len(rows) != 1: sys.exit("channel tidak ketemu tepat satu di Postiz: " + str(len(rows)))
txt = open("/opt/postiz/docker-compose.yaml").read()
env = lambda k: re.search(k + r"\s*[:=]\s*['\"]?([^'\"\n]+)", txt).group(1).strip()
def call(url, data=None, head=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=urllib.parse.urlencode(data).encode() if data else None, headers=head or {}), timeout=60) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try: why = json.loads(e.read()).get("error"); why = why.get("message") if isinstance(why, dict) else why
        except Exception: why = ""
        raise RuntimeError(f"YouTube menjawab {e.code}: " + re.sub(r"ya29\.[\w.-]+", "<token>", str(why))[:160]) from None
try: tok = call("https://oauth2.googleapis.com/token", dict(client_id=env("YOUTUBE_CLIENT_ID"), client_secret=env("YOUTUBE_CLIENT_SECRET"), refresh_token=rows[0][0], grant_type="refresh_token"))["access_token"]
except RuntimeError as e: sys.exit("izin YouTube di Postiz ditolak: " + str(e))
H = {"Authorization": "Bearer " + tok}
def rep(vid, metrics, **more):
    q = dict(ids="channel==MINE", startDate="2026-12-01", endDate=dt.date.today().isoformat(), filters="video==" + vid, metrics=metrics, **more)
    d = call("https://youtubeanalytics.googleapis.com/v2/reports?" + urllib.parse.urlencode(q), head=H)
    return [c["name"] for c in d.get("columnHeaders", [])], d.get("rows") or []
def one(vid):
    try:
        c, r = rep(vid, "views,engagedViews,averageViewDuration,averageViewPercentage,estimatedMinutesWatched,likes,comments,shares,subscribersGained")
        o = dict(zip(c, r[0])) if r else {}
        if o.get("views"):
            o["curve"] = rep(vid, "audienceWatchRatio", dimensions="elapsedVideoTimeRatio")[1]
            o["from"] = dict(rep(vid, "views", dimensions="insightTrafficSourceType")[1])
        return vid, o
    except Exception as e: return vid, {"error": str(e)[:200]}
with cf.ThreadPoolExecutor(4) as ex: print(json.dumps(dict(ex.map(one, ids))))
'''


def main():
    acc = json.loads(AKUN.read_text())["latest"].get("youtube/" + HANDLE, {})
    ids = [p["id"] for p in acc.get("list", []) if re.fullmatch(r"[\w-]{11}", p["id"])]
    if not ids:
        sys.exit("belum ada video YouTube yang tercatat")
    sh = PULL.read_text()
    vm, key = re.search(r"\bVM=(\S+?);", sh)[1], os.path.expanduser(re.search(r"\bKEY=(\S+)", sh)[1])
    # -I: tanpa modul dari folder kerja server. Alamat dan id sudah diperiksa polanya, jadi aman di baris perintah
    r = subprocess.run(["ssh", "-i", key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=15", vm, "sudo python3 -I - @" + HANDLE.lower() + " " + " ".join(ids)],
                       input=REMOTE, capture_output=True, text=True, timeout=150)
    if r.returncode:
        sys.exit("gagal: " + ((r.stderr.strip() or "tanpa pesan").splitlines()[-1])[:240])
    new = json.loads(r.stdout)
    old = json.loads(OUT.read_text()).get("videos", {}) if OUT.exists() else {}
    vids, now = dict(old), dt.datetime.now().astimezone().isoformat()
    for i, o in new.items():
        if o.get("views"):   # kosong = YouTube belum menghitung; angka lama tidak ditimpa
            vids[i] = {**o, "at": now}
    OUT.write_text(json.dumps({"at": now, "videos": vids}, ensure_ascii=False))
    bad = {i: o["error"] for i, o in new.items() if o.get("error")}
    print(f"{len(ids)} video, {sum(1 for o in new.values() if o.get('views'))} sudah ada angkanya" + (f", gagal: {bad}" if bad else ""))


if __name__ == "__main__":
    main()
