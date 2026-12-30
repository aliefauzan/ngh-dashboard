#!/usr/bin/env python3
"""Ambil angka publik semua akun di dashboard/akun.json, tanpa login: python3 tools/akun_stats.py [merk atau platform]

Hasil: dashboard/state/akun.json = { at, latest: {akun: angka + postingan}, days: {tanggal: {akun: angka}} }.
Cover postingan dan foto channel disimpan sekali di dashboard/state/akun-img/. Satu hari satu catatan, yang terakhir menang. Akun yang gagal dibaca tidak menimpa angka lama; pesannya ada di "error".
"""
import asyncio, datetime as dt, html, json, os, re, sys
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dashboard/state/akun.json"
IMG = ROOT / "dashboard/state/akun-img"
KEEP = 80            # postingan yang disimpan per akun; yang sudah keluar dari halaman profil memakai angka terakhirnya
VIDEOS = 24          # video YouTube yang dibaca ulang tiap kali
PARALLEL = 6
GONE = "akun tidak ada atau tidak publik di handle ini"


def num(s):
    """'4,802' -> 4802, '1.2K' dan '1.2 thousand' -> 1200"""
    m = re.fullmatch(r"([\d.,]+)\s*([KMB]?)(?:housand|illion)?", re.sub(r"\bthousand\b", "K", str(s).strip(), flags=re.I), re.I)
    if not m:
        return None
    n, u = m[1], m[2].upper()
    return round(float(n.replace(",", "")) * {"K": 1e3, "M": 1e6, "B": 1e9}[u]) if u else int(re.sub(r"[.,]", "", n))


def first(pattern, text):
    m = re.search(pattern, text)
    return m[1] if m else None


def iso(sec):
    return dt.datetime.fromtimestamp(int(sec), dt.timezone.utc).isoformat() if sec else None


def walk(o):
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


async def get(ctx, url, tries=1):
    for n in range(tries):
        r = await ctx.request.get(url, timeout=25000)
        if r.ok or n == tries - 1:
            break
        await asyncio.sleep(1 + 2 * n)
    if not r.ok:
        raise RuntimeError(f"HTTP {r.status}")
    return await r.text()


async def page_html(ctx, url, ready):
    """Buka di browser, tunggu sampai pola `ready` ada di halaman, kembalikan HTML."""
    pg = await ctx.new_page()
    try:
        await pg.goto(url, timeout=30000, wait_until="domcontentloaded")
        await pg.wait_for_function("p => new RegExp(p).test(document.documentElement.innerHTML)", arg=ready, timeout=20000)
        return await pg.content()
    finally:
        await pg.close()


async def instagram(ctx, h):
    # Tab Reels: pengikut, dan per reel views, likes, komentar (terbaru). Widget embed: judul, jumlah postingan, dan postingan yang bukan reel.
    prof, emb = await asyncio.gather(
        page_html(ctx, f"https://www.instagram.com/{h}/reels/", r'"follower_count":\d+'),
        page_html(ctx, f"https://www.instagram.com/{h}/embed/", r"contextJSON"))
    d = {"followers": int(first(r'"follower_count":(\d+)', prof)), "posts": None, "list": []}
    m = re.search(r'"contextJSON":("(?:\\.|[^"\\])*")', emb)
    if m:
        c = json.loads(json.loads(m[1]))["context"]
        d["posts"] = c.get("posts_count")
        for x in c.get("graphql_media") or []:
            s = x.get("shortcode_media") or {}
            cap = ((s.get("edge_media_to_caption") or {}).get("edges") or [{}])[0].get("node", {}).get("text", "")
            d["list"].append({"id": s["shortcode"], "img": s.get("display_url"), "url": f"https://www.instagram.com/p/{s['shortcode']}/", "text": cap, "at": iso(s.get("taken_at_timestamp")),
                              "views": s.get("video_view_count"), "likes": (s.get("edge_liked_by") or {}).get("count"), "comments": (s.get("edge_media_to_comment") or {}).get("count"), "video": bool(s.get("is_video"))})
    have, plays = {p["id"]: p for p in d["list"]}, 0
    for js in re.findall(r'<script type="application/json"[^>]*>(.*?)</script>', prof, re.S):
        if '"play_count"' not in js:
            continue
        for o in walk(json.loads(js)):
            if o.get("code") and o.get("play_count") is not None:
                plays += 1
                x = have.get(o["code"])
                if not x:   # reel lama yang sudah keluar dari widget; id Instagram menyimpan waktu upload
                    x = have[o["code"]] = {"id": o["code"], "img": o.get("display_uri"), "url": f"https://www.instagram.com/p/{o['code']}/", "text": "", "at": iso(((int(o["pk"]) >> 23) + 1314220021721) // 1000)}
                    d["list"].append(x)
                x.update(views=o["play_count"], likes=o.get("like_count"), comments=o.get("comment_count"))
    if not plays and any(p.pop("video", False) for p in d["list"]):
        raise RuntimeError("views Reels tidak terbaca")
    for p in d["list"]:
        p.pop("video", None)
    return d


async def threads(ctx, h):
    t = await page_html(ctx, f"https://www.threads.com/@{h}", r'"follower_count":\d+')
    d, seen = {"followers": int(first(r'"follower_count":(\d+)', t)), "posts": None, "list": []}, set()
    n = first(r"([\d.,KM]+) Threads? ?(?:•|\.)", html.unescape(first(r'<meta property="og:description" content="([^"]*)"', t) or ""))
    d["posts"] = num(n) if n else None
    for js in re.findall(r'<script type="application/json"[^>]*>(.*?)</script>', t, re.S):
        if '"like_count"' not in js:
            continue
        for o in walk(json.loads(js)):
            if "like_count" in o and o.get("code") and o.get("taken_at") and (o.get("user") or {}).get("username", "").lower() == h.lower() and o["code"] not in seen:
                seen.add(o["code"])
                pic = ((o.get("image_versions2") or {}).get("candidates") or [{}])[0].get("url")
                d["list"].append({"id": o["code"], "img": pic, "url": f"https://www.threads.com/@{h}/post/{o['code']}", "text": (o.get("caption") or {}).get("text", ""), "at": iso(o["taken_at"]),
                                  "views": None, "likes": o["like_count"], "comments": (o.get("text_post_app_info") or {}).get("direct_reply_count")})
    return d


async def tiktok(ctx, h):
    r = await ctx.request.get(f"https://www.tiktok.com/embed/@{h}", timeout=25000)
    if r.status == 400:
        raise RuntimeError(GONE)
    if not r.ok:
        raise RuntimeError(f"HTTP {r.status}")
    t = await r.text()
    data = json.loads(re.search(r'id="__FRONTITY_CONNECT_STATE__"[^>]*>(.*?)</script>', t, re.S)[1])["source"]["data"]
    v = next((x for x in data.values() if isinstance(x, dict) and x.get("userInfo")), None)
    if not v:
        raise RuntimeError(GONE)
    u = v["userInfo"]
    # id video TikTok menyimpan waktu upload di 32 bit pertama
    lst = [{"id": x["id"], "img": x.get("coverUrl"), "url": f"https://www.tiktok.com/@{h}/video/{x['id']}", "text": x.get("desc", ""), "at": iso(int(x["id"]) >> 32), "views": x.get("playCount"), "likes": None, "comments": None} for x in v.get("videoList") or []]
    return {"followers": u["followerCount"], "likes": u.get("heartCount"), "posts": len(lst) if len(lst) < 10 else None, "list": lst}   # widget hanya memuat 10


async def youtube(ctx, h):
    t = await get(ctx, f"https://www.youtube.com/@{h}?hl=en")
    cid = first(r'"externalId":"(UC[\w-]+)"', t)
    if not cid:
        raise RuntimeError("channel tidak terbaca")
    # Baris info di kepala channel: "153 subscribers, 56 videos", dan mulai seribu "1.27 thousand subscribers". Channel baru tanpa subscriber: hanya "1 video".
    # Hanya dari bagian "header" data halaman: video di tab utama juga punya "metadataRows", dan urutannya di halaman berubah-ubah.
    m = re.search(r"var ytInitialData = ", t)
    head = json.dumps(json.JSONDecoder().raw_decode(t, m.end())[0].get("header"), ensure_ascii=False, separators=(",", ":")) if m else ""
    subs, vids = first(r'"accessibilityLabel":"([\d.,]+(?: ?[KMB]| thousand| million| billion)?) subscribers?', head), first(r'"accessibilityLabel":"(?:[^"]*subscribers?, )?([\d.,]+(?: ?[KMB]| thousand| million| billion)?) videos?"', head)
    if not subs and not vids:
        raise RuntimeError("info channel tidak terbaca")
    d = {"followers": num(subs) if subs else None, "posts": num(vids) if vids else None, "list": [], "avatar": first(r'<meta property="og:image" content="([^"]+)"', t)}
    if not subs:
        d["note"] = "YouTube belum menampilkan jumlah subscriber"
    if not d["posts"]:
        return d
    # Daftar video dari tab Shorts dan Videos; angka persis dari halaman tiap video (feed RSS sering 503 dan angkanya terlambat).
    tabs = await asyncio.gather(*(get(ctx, f"https://www.youtube.com/@{h}/{x}?hl=en", tries=3) for x in ("shorts", "videos")))
    ids = list(dict.fromkeys(i for x in tabs for i in re.findall(r'"entityId":"shorts-shelf-item-([\w-]{11})"|"contentId":"([\w-]{11})"', x) for i in i if i))
    if not ids:
        raise RuntimeError("daftar video tidak terbaca")

    async def video(i):
        w = await get(ctx, f"https://www.youtube.com/watch?v={i}&hl=en", tries=3)
        vw, lk = first(r'"viewCount":"(\d+)"', w), first(r'"likeCount":"(\d+)"', w)
        if vw is None:
            raise RuntimeError(f"views video {i} tidak terbaca")
        return {"id": i, "img": f"https://i.ytimg.com/vi/{i}/oardefault.jpg", "url": f"https://www.youtube.com/watch?v={i}", "text": html.unescape(first(r'<meta name="title" content="([^"]*)"', w) or ""),
                "at": first(r'"publishDate":"([^"]+)"', w), "views": int(vw), "likes": int(lk) if lk else None, "comments": None}
    d["list"] = list(await asyncio.gather(*(video(i) for i in ids[:VIDEOS])))
    return d


async def facebook(ctx, h):
    t = await page_html(ctx, f"https://www.facebook.com/{h}", r"[\d.,]+ followers|content isn't available")
    n = first(r"([\d,]+) followers", t)
    if not n:
        raise RuntimeError(GONE)
    return {"followers": num(n), "posts": None, "list": []}


async def linkedin(ctx, h):
    t = await get(ctx, f"https://www.linkedin.com/company/{h}")
    return {"followers": num(first(r"([\d.,]+) followers on LinkedIn", t)), "posts": None, "list": []}


async def pinterest(ctx, h):
    t = await get(ctx, f"https://www.pinterest.com/{h}/")
    pins = first(r'"pin_count":(\d+)', t)
    return {"followers": int(first(r'"follower_count":(\d+)', t)), "posts": int(pins) if pins else None, "list": []}


READ = {f.__name__: f for f in (instagram, threads, tiktok, youtube, facebook, linkedin, pinterest)}
key = lambda a: f"{a['platform']}/{a['handle']}"


async def save(ctx, url, name):
    """Simpan gambar sekali; kembalikan nama filenya, atau None. Alamat aslinya kedaluwarsa, jadi tidak disimpan."""
    f = IMG / (re.sub(r"[^\w.-]", "_", name) + ".jpg")
    if not f.exists() and url:
        try:
            r = await ctx.request.get(url, timeout=15000)
            if r.ok and r.headers.get("content-type", "").startswith("image/"):
                IMG.mkdir(parents=True, exist_ok=True)
                f.write_bytes(await r.body())
        except Exception:
            pass
    return f.name if f.exists() else None


def note(res, now):
    """Catat angka tiap video setiap kali dibaca: state/video.json = {id: [[detik, views, likes], ...]}. Satu-satunya riwayat per video: jangan dihapus."""
    f = OUT.with_name("video.json")
    log = json.loads(f.read_text()) if f.exists() else {}   # file rusak = berhenti, jangan timpa riwayat
    for _, d, err in res:
        for p in [] if err else d["list"]:
            if p.get("views") is not None:
                row, l = [round(now.timestamp()), p["views"], p.get("likes")], log.setdefault(p["id"], [])
                if not l or l[-1][1:] != row[1:]:
                    l.append(row)
    t = f.with_suffix(".tmp")
    t.write_text(json.dumps(log))
    os.replace(t, f)


def total(lst, k):
    v = [p[k] for p in lst if p.get(k) is not None]
    return sum(v) if v else None


async def main():
    want = " ".join(sys.argv[1:]).lower()
    accs = [a for a in json.loads((ROOT / "dashboard/akun.json").read_text()) if not want or want in (a["merk"].lower(), a["platform"])]
    if not accs:
        sys.exit("tidak ada akun yang cocok")
    st = json.loads(OUT.read_text()) if OUT.exists() else {"latest": {}, "days": {}}   # file rusak = berhenti, jangan timpa riwayat
    gate = asyncio.Semaphore(PARALLEL)

    async def one(ctx, a):
        async with gate:
            try:
                d = await READ[a["platform"]](ctx, a["handle"])
                # Yang dulu punya pengikut tidak mungkin mendadak tanpa angka: tulisannya berubah. Lebih baik gagal dan memakai angka lama daripada diam-diam kosong
                if d["followers"] is None and (not d.get("note") or any(x.get(key(a), {}).get("followers") for x in st["days"].values())):
                    raise RuntimeError("jumlah pengikut tidak terbaca, mungkin tulisannya di halaman berubah")
            except Exception as e:
                msg = (str(e) or type(e).__name__).splitlines()[0][:160]
                print(f"GAGAL {key(a):42} {msg}", flush=True)
                return a, None, msg
        old = {p["id"]: p.get("text") for p in st["latest"].get(key(a), {}).get("list", [])}
        for p in d["list"]:
            p["text"] = p["text"] or old.get(p["id"]) or ""
        # Halaman profil hanya memuat yang terbaru. Postingan lama tetap disimpan, kecuali yang seharusnya masih kelihatan: itu berarti dihapus.
        stamp = lambda p: dt.datetime.fromisoformat(p["at"]).timestamp() if p["at"] else 0
        if d["list"] and (d["posts"] is None or len(d["list"]) < d["posts"]):
            ids, edge = {p["id"] for p in d["list"]}, min(map(stamp, d["list"]))
            d["list"] += [p for p in st["latest"].get(key(a), {}).get("list", []) if p["id"] not in ids and stamp(p) < edge]
        d["list"] = sorted(d["list"], key=stamp, reverse=True)[:KEEP]
        pics = await asyncio.gather(*(save(ctx, p["img"] if str(p["img"]).startswith("http") else None, f"{a['platform']}-{p['id']}") for p in d["list"]))
        for p, f in zip(d["list"], pics):
            p["img"] = f
        if "avatar" in d:
            d["avatar"] = await save(ctx, d["avatar"], "avatar-" + a["handle"])
        d["full"] = d["posts"] is not None and len(d["list"]) >= d["posts"]   # semua postingan terbaca: selisih views dan likes antarhari bisa dipercaya
        d["views"] = total(d["list"], "views")
        d.setdefault("likes", total(d["list"], "likes"))
        print(f"ok    {key(a):42} pengikut {d['followers']}  postingan {d['posts']}  views {d['views']}  likes {d['likes']}", flush=True)
        return a, d, None

    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(locale="en-US", viewport={"width": 1200, "height": 1000})
        res = await asyncio.gather(*(one(ctx, a) for a in accs))
        await b.close()

    now = dt.datetime.now().astimezone()
    day = st["days"].setdefault(now.date().isoformat(), {})
    for a, d, err in res:
        k = key(a)
        if err:
            st["latest"].setdefault(k, {})["error"] = err
            continue
        st["latest"][k] = {**d, "at": now.isoformat()}
        day[k] = {x: d[x] for x in ("followers", "posts", "views", "likes")}
    st["at"] = now.isoformat()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=1))
    os.replace(tmp, OUT)
    note(res, now)
    bad = sum(1 for r in res if r[2])
    print(f"{len(res) - bad} dari {len(res)} akun terbaca")
    sys.exit(1 if bad == len(res) else 0)


asyncio.run(main())
