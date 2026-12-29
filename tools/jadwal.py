#!/usr/bin/env python3
"""Stok video dan jadwal tayang semua channel di dashboard/jadwal.json: python3 tools/jadwal.py

Hanya membaca: Buffer (langsung), renders/buffer-post.json dan bagian "Unggahan" di PLAN.md (jadwal YouTube Studio dan unggahan manual).
Satu baris per episode yang file -upload.mp4-nya sudah jadi; tiap platform: tayang, jadwal, gagal, cek (waktunya lewat tapi videonya belum kelihatan) atau belum.
Hasil: dashboard/state/jadwal.json, ditulis ulang tiap kali. Channel yang gagal dibaca memakai hasil lamanya, dengan "error".
"""
import datetime as dt, json, os, re, shlex, subprocess, sys, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT, IMG = ROOT / "dashboard/state/jadwal.json", ROOT / "dashboard/state/akun-img"
PLATFORM = ("youtube", "instagram", "tiktok")
BULAN = {b: i + 1 for i, b in enumerate("Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des".split())}
WITA = dt.timezone(dt.timedelta(hours=8))
NOW = dt.datetime.now(dt.timezone.utc)
QUERY = """query($o: OrganizationId!, $a: String) { posts(first: 100, after: $a, input: {organizationId: $o, sort: [{field: createdAt, direction: desc}]}) {
  pageInfo { hasNextPage endCursor } edges { node { id metricsUpdatedAt metrics { type value } status dueAt sentAt channelService externalLink text error { message } metadata { ... on YoutubePostMetadata { title } } } } } }"""


def read(p):
    return p.read_text(encoding="utf-8") if p.exists() else ""


def when(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None


def gql(key, query, **variables):
    r = urllib.request.Request("https://api.buffer.com", json.dumps({"query": query, "variables": variables}).encode(),
                               {"Authorization": "Bearer " + key, "User-Agent": "jadwal/1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=30) as f:
            d = json.load(f)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Buffer menjawab {e.code}") from None
    if d.get("errors") or not d.get("data"):
        raise RuntimeError("Buffer: " + str((d.get("errors") or [{}])[0].get("message"))[:160])
    return d["data"]


def buffer_posts(c, handles):
    key = next((w.split("=", 1)[1] for w in shlex.split(read(Path(c["env"]).expanduser())) if w.startswith("BUFFER_API_KEY=")), None)
    if not key:
        raise RuntimeError("kunci Buffer tidak ada")
    posts = []
    for o in gql(key, "{ account { organizations { id } } }")["account"]["organizations"]:
        for ch in gql(key, "query($o: OrganizationId!) { channels(input: {organizationId: $o}) { name service externalLink isDisconnected } }", o=o["id"])["channels"]:
            # jangan sampai stok satu channel tercampur dengan akun lain
            if ch["service"] in ("instagram", "tiktok") and not (ch["externalLink"] or "").lower().rstrip("/").endswith(handles.get(ch["service"], "?").lower()):
                raise RuntimeError(f"akun {ch['service']} di Buffer bukan milik {c['merk']}")
            if ch["isDisconnected"]:
                raise RuntimeError(f"{ch['service']} terputus di Buffer")
        after = None
        while True:
            p = gql(key, QUERY, o=o["id"], a=after)["posts"]
            posts += [e["node"] for e in p["edges"]]
            if not p["pageInfo"]["hasNextPage"]:
                break
            after = p["pageInfo"]["endCursor"]
    return posts


def from_plan(plan):
    """Bagian Unggahan di PLAN.md -> {platform: status}"""
    out = {}
    for part in re.findall(r"^#+ *Unggahan\s*$(.*?)(?=^#|\Z)", plan, re.M | re.S):
        for line in part.splitlines():
            s, url = re.match(r"- *(YouTube|Instagram|TikTok)\b", line), re.search(r"https?://[^\s)`]+", line)
            if not s or not url or re.search(r"\bprivat\b", line, re.I):
                continue
            t = re.search(r"Studio untuk (\d+) (\w{3}) (\d+):(\d+) (\d{4}) WITA", line)
            at = dt.datetime(int(t[5]), BULAN[t[2]], int(t[1]), int(t[3]), int(t[4]), tzinfo=WITA) if t and t[2] in BULAN else None
            out[s[1].lower()] = {"state": "studio", "at": at.isoformat(), "via": "Studio", "url": url[0]} if at else {"state": "tayang", "url": url[0]}
    return out


def short(R, plan):
    """Nama pendek dari baris pertama PLAN.md atau naskah.md: # p17-tawon "Jangan Berisik" (...)"""
    for t in (plan, read(R / "naskah.md")):
        m = re.search(r'"([^"]+)"', t.split("\n", 1)[0])
        if m:
            return m[1]
    return R.name.split("-", 1)[-1].replace("-", " ").capitalize()


def cover(ep, mp4):
    f = IMG / f"ep-{ep}-480.jpg"
    if not f.exists() or f.stat().st_mtime < mp4.stat().st_mtime:
        IMG.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "3", "-i", str(mp4), "-frames:v", "1", "-vf", "scale=480:-2", str(f)], capture_output=True, timeout=30)
    return f.name if f.exists() else None


def channel(c, akun, old):
    accs = [a for a in akun["accounts"] if a["merk"] == c["merk"]]
    live = {a["platform"]: akun["latest"].get(a["platform"] + "/" + a["handle"], {}).get("list", []) for a in accs}
    posts = buffer_posts(c, {a["platform"]: a["handle"] for a in accs})
    by_id, used = {p["id"]: p for p in posts}, set()
    norm = lambda t: " ".join((t or "").split()).lower()[:60]
    rank = {"scheduled": 0, "sending": 0, "sent": 1, "needs_approval": 2, "draft": 2, "error": 3}
    rows = []
    for mp4 in sorted((Path(os.environ.get("NGH_VID") or ROOT) / c["folder"]).resolve().glob("*/renders/*-upload.mp4")):
        R = mp4.parent.parent
        if mp4.name != R.name + "-upload.mp4":
            continue
        plan, log = read(R / "PLAN.md"), json.loads(read(R / "renders/buffer-post.json") or '{"posts": {}}')["posts"]
        planned = from_plan(plan)
        title = next((p["title"] for p in log.values() if p.get("title")), None) or next(iter(re.findall(r"^- (?:judul: *)?`([^`]+)`", plan[plan.find("Judul"):], re.M)), None) or R.name
        cells = {}
        for s in PLATFORM:
            e, cell = log.get(s) or {}, None
            # Buffer langsung lebih benar daripada catatan; kiriman yang dibuat ulang dikenali dari judul atau teksnya
            same = [p for p in posts if p["channelService"] == s and (p["id"] == e.get("id") or (s == "youtube" and norm((p["metadata"] or {}).get("title")) == norm(title)) or (e.get("text") and norm(p["text"]) == norm(e["text"])))]
            used |= {p["id"] for p in same}
            p = min(same, key=lambda x: rank.get(x["status"], 4), default=None)
            if p and p["status"] in ("scheduled", "sending"):
                cell = {"state": "jadwal", "at": p["dueAt"], "via": "Buffer"}
            elif p and p["status"] == "sent":
                cell = {"state": "tayang", "at": p["sentAt"], "url": p["externalLink"]}
            studio = {"state": "studio", "at": e["at"], "via": "Studio", "url": e.get("url")} if e.get("state") == "scheduled-studio" and e.get("at") else None
            cell = cell or studio or planned.get(s)
            if cell and cell["state"] == "studio":
                vid = first_id(cell.get("url"))
                seen = next((x for x in live.get(s, []) if x["id"] == vid or norm(x["text"]) == norm(title)), None)
                cell = {"state": "tayang", "at": seen["at"], "url": seen["url"]} if seen else {**cell, "state": "jadwal" if when(cell["at"]) > NOW else "cek"}
            if cell and cell["state"] == "tayang" and not cell.get("at"):   # unggahan manual: waktunya dari daftar postingan akun
                cell["at"] = next((x["at"] for x in live.get(s, []) if x["id"] in cell["url"]), None)
            if not cell and p:
                cell = {"state": "gagal", "at": p["dueAt"], "msg": (p["error"] or {}).get("message")} if p["status"] == "error" else {"state": "belum", "msg": "masih draf di Buffer"}
            if cell and cell["state"] == "tayang":   # dicari lewat alamatnya, supaya unggahan manual yang dikenal Buffer juga ketemu
                b = next((x for x in posts if x["channelService"] == s and post_id(x["externalLink"]) and post_id(x["externalLink"]) == post_id(cell.get("url"))), None)
                cell["num"] = numbers(b) if b else None
            cells[s] = cell or {"state": "belum"}
        rows.append({"id": R.name, "name": short(R, plan), "alur": c["folder"] == ".", "title": title, "img": cover(R.name, mp4), "len": length(mp4, old.get(R.name)), "to": cells})
    # Kiriman yang mengantre di Buffer tapi bukan dari folder episode
    for p in posts:
        if p["id"] not in used and p["status"] == "scheduled" and p["channelService"] in PLATFORM:
            t = (p["metadata"] or {}).get("title") or p["text"].split("\n")[0][:80]
            rows.append({"id": p["id"], "name": t, "title": t, "img": None, "to": {p["channelService"]: {"state": "jadwal", "at": p["dueAt"], "via": "Buffer"}}})
    return {"rows": rows, "at": NOW.isoformat()}


def numbers(p):
    """Angka per kiriman yang dicatat Buffer (sehari sekali): penonton, lama ditonton, dibagikan, disimpan. None = belum ada."""
    m = {x["type"]: x["value"] for x in p.get("metrics") or []}
    if not m.get("views") or not p["sentAt"] or not p["metricsUpdatedAt"]:
        return None
    v, reach, watch = m["views"], m.get("reach") or 0, m.get("averageTimeWatched") or 0
    # Penonton dan lama ditonton datang lebih lambat dari views: kalau satu orang kelihatan memutar lebih dari 3 kali, angkanya belum lengkap
    # TikTok sering tidak mengisi penontonnya (reach 0) walau angka lainnya benar, jadi di sana tidak dipakai sebagai syarat
    tt = p["channelService"] == "tiktok"
    if "reach" in m and not tt and (not reach or v / reach > 3):
        return None
    out = {"at": p["metricsUpdatedAt"], "views": round(v), "comments": round(m.get("comments") or 0), "likes": round(m.get("reactions") or 0)}
    if "reach" in m:
        out.update(reach=round(reach), watch=round(watch, 1), shares=round(m.get("shares") or 0), **({"saves": round(m.get("saves") or 0)} if "saves" in m else {}))
    return out


def length(mp4, old):
    """Durasi file unggahan dalam detik; dibaca ulang hanya kalau filenya berubah"""
    k = round(mp4.stat().st_mtime)
    if old and old.get("k") == k:
        return old
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(mp4)], capture_output=True, text=True, timeout=30)
    try:
        return {"k": k, "s": round(float(r.stdout), 1)}
    except ValueError:
        return None


def post_id(url):
    m = re.search(r"(?:v=|shorts/|youtu\.be/|reel/|/p/|video/)([\w-]+)", url or "")
    return m[1] if m else None


def first_id(url):
    m = re.search(r"(?:v=|shorts/|youtu\.be/)([\w-]{11})", url or "")
    return m[1] if m else None


def main():
    akun = {"accounts": json.loads(read(ROOT / "dashboard/akun.json")), "latest": json.loads(read(ROOT / "dashboard/state/akun.json") or '{"latest": {}}')["latest"]}
    old = json.loads(read(OUT) or "{}")
    conf = json.loads(read(ROOT / "dashboard/jadwal.json"))

    def one(c):
        try:
            return channel(c, akun, {x["id"]: x.get("len") for x in old.get("channels", {}).get(c["merk"], {}).get("rows", [])})
        except Exception as e:
            return {**old.get("channels", {}).get(c["merk"], {"rows": []}), "error": (str(e) or type(e).__name__)[:200]}
    with ThreadPoolExecutor() as ex:
        res = dict(zip([c["merk"] for c in conf], ex.map(one, conf)))
    for m, r in res.items():
        n = {s: sum(x["to"].get(s, {}).get("state") == "jadwal" for x in r["rows"]) for s in PLATFORM}
        print(f"{m}: {len(r['rows'])} video, terjadwal {n}" + (f"  GAGAL: {r['error']}" if r.get("error") else ""))
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps({"at": NOW.isoformat(), "channels": res}, ensure_ascii=False, indent=1))
    os.replace(tmp, OUT)
    sys.exit(all(r.get("error") for r in res.values()))


main()
