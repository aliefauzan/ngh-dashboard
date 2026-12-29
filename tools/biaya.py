"""Biaya bikin tiap video, untuk dashboard: python3 tools/biaya.py [-v]     -> dashboard/state/biaya.json
Hanya membaca, tidak mengubah apa pun di luar dashboard/state/. Dua sumber:
1. Token Claude: log sesi di Mac ini (~/.claude/projects), proyek ini dan ../ngh-vid2. Tiap jawaban dihitung sekali (id-nya), lalu masuk ke episode yang sedang dikerjakan sesi itu.
   Yang bukan pekerjaan satu episode (dashboard, alat, riset) masuk "umum". usd = harga API resmi untuk token itu; yang dipakai langganan, jadi ini bukan tagihan.
2. Credit ElevenLabs: riwayat rekaman akun yang sekarang (credit tiap rekaman, dicocokkan dari teksnya); musik dan efek dari panjangnya, karena harganya tetap per detik.
   Rekaman 22 dan 23 Des 2026 pagi ada di akun pertama yang riwayatnya tidak bisa dibuka lagi: jatahnya habis 9.998 credit, dibagi menurut huruf yang dikirim, sisanya p01b (suara Bos Willem dibuat waktu itu). Episode itu bertanda "kira".
Musik dan efek Stroll with Mitch dibuat sendiri tanpa ElevenLabs (inventory/music/README.md), jadi 0."""
import bisect, glob, json, os, re, sys, time, urllib.request
from collections import defaultdict
from multiprocessing import Pool

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); ROOT = os.environ.get("NGH_VID") or BASE; DUA = os.path.join(os.path.dirname(ROOT), "ngh-vid2"); STATE = BASE + "/dashboard/state"; LOGS = os.path.expanduser("~/.claude/projects"); V = 4
slug = lambda p: re.sub(r"[^A-Za-z0-9]", "-", p)
eps = lambda d, k: sorted(x for x in (os.listdir(d) if os.path.isdir(d) else []) if re.match(k + r"\d\d", x) and os.path.exists(f"{d}/{x}/script.tsv"))
P, M = eps(ROOT, "p"), eps(DUA, "m"); DIR = {**{e: f"{ROOT}/{e}" for e in P}, **{e: f"{DUA}/{e}" for e in M}}
# p01b lahir di proyek lain, di satu sesi ini (CLAUDE.md, "The two styles")
ASAL = "864a484b-ad00-4418-b6ad-104690a95da0"; ITW = slug(os.path.join(os.path.dirname(ROOT), "ai-video-inthisworld"))
# USD per sejuta token: masuk, tulis cache 5 menit, tulis cache 1 jam, baca cache, keluar. Dibaca 26 Des 2026 dari platform.claude.com/docs/en/about-claude/pricing
HARGA = {"claude-fable-5-2": (8, 10, 16, .2, 40), "claude-fable-5-1": (10, 12.5, 20, .25, 50), "claude-opus-5-6": (4, 5, 8, .2, 20), "claude-opus-5-5": (4, 5, 8, .2, 20), "claude-opus-5": (5, 6.25, 10, .5, 25), "claude-opus-4-8": (5, 6.25, 10, .5, 25),
         "claude-sonnet-5-6": (2, 2.5, 4, .1, 10), "claude-sonnet-5-5": (2, 2.5, 4, .1, 10), "claude-sonnet-5": (2, 2.5, 4, .2, 10), "claude-haiku-5-5": (.1, .125, .2, .01, .5), "claude-haiku-4-5": (1, 1.25, 2, .1, 5)}
def save(p, d):
    t = f"{p}.{os.getpid()}.tmp"      # dua hitungan sekaligus tidak saling menimpa
    with os.fdopen(os.open(t, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as h: json.dump(d, h, ensure_ascii=False)
    os.replace(t, p)

# ---------- token ----------
# pembantu yang meneliti atau menguji alat, bukan mengerjakan satu video, walau perintahnya menyebut sebuah episode sebagai contoh
RISET = re.compile(r"\bGoal: (learn|grow|collect|a second)|\bResearch task\b|(METODE|AUDIT|BRIEF)\.md`? (first|lalu)|\bYou test a skill\b", re.I)
LIHAT = re.compile(r"\s*(?:\(?\s*)(?:rtk (?:proxy )?)?(cat|sed -n|grep|rg|head|tail|ls|wc|cut|echo|cd|diff|stat|find|git (log|status|show|diff))\b")
def kerja(x, E):
    """episode yang dikerjakan satu perintah, dan yang cuma dilihat atau dicontoh"""
    i = x.get("input") or {}; q = json.dumps(i, ensure_ascii=False); semua = set(E.findall(q))
    if x["name"] in ("Write", "Edit"): k = set(E.findall(i.get("file_path") or "")) or semua
    elif x["name"] == "Bash": k = set(E.findall("\n".join(l for l in re.split(r"\n|;|&&|\|\|", i.get("command") or "") if not LIHAT.match(l))))
    elif x["name"] == "Read": k = set()
    else: k = semua
    return k, semua - k
def usd(m, u):
    h = HARGA.get(re.sub(r"-\d{8}$", "", m))
    if not h: return None
    k = 5 if m.startswith("claude-haiku-5-5") and sum(u[:4]) > 1e5 else 1
    return sum(a * b for a, b in zip(u, h)) * k / 1e6 * (2 if u[5] else 1) + u[6] * .01
def read(a):
    """satu log dari posisi terakhir -> jawaban: id, [jam, model, token, episode yang disebut, dashboard?]"""
    p, at, kind = a; E = re.compile("|".join(map(re.escape, M if kind == "m" else P if kind == "p" else ["p01b-mandor-kartun"])) or "$^"); out = {}; t = 0; awal = []; n = 0; riset = 0
    with open(p, "rb") as h:
        h.seek(at)
        for l in h:
            if not l.endswith(b"\n"): break      # baris yang masih ditulis: lain kali
            at += len(l); n += 1
            if b'"assistant"' not in l and not (n < 6 and "/agent-" in p): continue
            try: o = json.loads(l)
            except ValueError: continue
            m = o.get("message") or {}; s = o.get("timestamp")
            if s: t = time.mktime(time.strptime(s[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
            if o.get("type") == "user" and n < 6: q = json.dumps(m.get("content"), ensure_ascii=False); awal += E.findall(q); riset |= "/agent-" in p and bool(RISET.search(q)); continue
            u = m.get("usage")
            if o.get("type") != "assistant" or not u or m.get("model") == "<synthetic>": continue
            c = u.get("cache_creation") or {}; w1 = c.get("ephemeral_1h_input_tokens") or 0; w = u.get("cache_creation_input_tokens") or 0
            k = [u.get("input_tokens") or 0, max(0, w - w1), w1, u.get("cache_read_input_tokens") or 0, u.get("output_tokens") or 0, int(u.get("speed") == "fast"), (u.get("server_tool_use") or {}).get("web_search_requests") or 0]
            r = out.setdefault(m["id"], [t, m["model"], k, [], 0, 0, []])
            if k[4] > r[2][4]: r[2] = k
            for x in m.get("content") or []:
                if isinstance(x, dict) and x.get("type") == "tool_use": q = json.dumps(x.get("input"), ensure_ascii=False); a, b = kerja(x, E); r[3] = sorted({*r[3], *a}); r[6] = sorted({*r[6], *b}); r[4] += 1; r[5] += "dashboard/" in q or "localhost:4322" in q
    return p, at, sorted(set(awal)), riset, out
def files():
    for d in os.listdir(LOGS) if os.path.isdir(LOGS) else []:
        kind = "m" if d == slug(DUA) or d.startswith(slug(DUA) + "-") else "p" if re.fullmatch(re.escape(slug(ROOT)) + r"(-(p\d.*|branding|dashboard))?", d) else "a" if d == ITW else None
        if kind == "a": yield from ((p, kind) for p in [f"{LOGS}/{d}/{ASAL}.jsonl", *glob.glob(f"{LOGS}/{d}/{ASAL}/**/*.jsonl", recursive=True)] if os.path.exists(p))
        elif kind: yield from ((p, kind) for p in glob.glob(f"{LOGS}/{d}/**/*.jsonl", recursive=True))
def bagian(R):
    """tiap jawaban -> {episode: bagian}, dari enam perintah terakhir yang mengerjakan episode. Episode yang hampir cuma dilihat atau dicontoh di sesi itu tidak ikut;
    perintah untuk lebih dari empat episode tidak dihitung; lebih dari 15 jawaban tanpa menyebut episode = umum, kecuali sebelum dan sesudahnya episode yang sama"""
    n = defaultdict(int)
    for r in R:
        for e in r[3]: n[e] += 1
    mx = max(n.values(), default=0); ok = {e for e, v in n.items() if v >= .1 * mx} if mx else {e for r in R for e in r[6]}
    hit = [{e: (1 if e in r[3] else .3) for e in {*r[3], *r[6]} if e in ok} for r in R]; hit = [h if len(h) <= 4 else {} for h in hit]; H = []; out = []; far = []      # yang cuma dilihat bobotnya sepertiga
    for h in hit:
        if h: H = [*H[-5:], h]
        far.append(0 if h else (far[-1] + 1 if far else 1)); c = defaultdict(float)
        for x in H:
            for e, w in x.items(): c[e] += w / len(x)
        t = sum(c.values()); c = {e: v for e, v in c.items() if v >= .12 * t}; t = sum(c.values()); out.append({e: v / t for e, v in c.items()} if t else {})
    k = [j for j, h in enumerate(hit) if h]; awal = out[k[min(5, len(k) - 1)]] if k else {}      # sebelum episode pertama disebut: ikut enam perintah pertama
    nx = {}      # dari belakang: episode sesudahnya
    for k in range(len(R) - 1, -1, -1):
        if hit[k]: nx = out[k]
        elif not out[k]: out[k] = awal if any(hit[k:k + 16]) else {}
        elif far[k] > 15 and max(nx, key=nx.get, default=None) != max(out[k], key=out[k].get): out[k] = {}
    return out
def token():
    C = STATE + "/_biaya.json"
    try: S = json.load(open(C, encoding="utf-8")); assert S["v"] == V and S["eps"] == P + M
    except Exception: S = dict(v=V, eps=P + M, f={})
    todo = [(p, (S["f"].get(p) or {}).get("at", 0), k) for p, k in files()]; todo = sorted((x for x in todo if os.path.getsize(x[0]) > x[1]), key=lambda x: x[1] - os.path.getsize(x[0]))
    if todo:
        with Pool(min(5, len(todo))) as W:
            for p, at, awal, riset, out in W.imap_unordered(read, todo):
                f = S["f"].setdefault(p, dict(at=0, awal=awal, riset=riset, r={})); f["at"] = at
                for i, r in out.items():
                    o = f["r"].get(i)
                    if o: r = [o[0], o[1], max(o[2], r[2], key=lambda k: k[4]), sorted({*o[3], *r[3]}), o[4] + r[4], o[5] + r[5], sorted({*o[6], *r[6]})]
                    f["r"][i] = r
        save(C, S)
    # sesi utama dulu, supaya pembantu yang tidak menyebut episode ikut sesi yang memanggilnya
    T = defaultdict(lambda: defaultdict(lambda: [0] * 5)); U = defaultdict(float); seen = set(); line = {}; asing = set()
    for p in sorted(S["f"], key=lambda p: ("/subagents/" in p or "/agent-" in p, p)):
        f = S["f"][p]; R = sorted(f["r"].items(), key=lambda x: x[1][0]); 
        if not R: continue
        rr = [r for _, r in R]; n = sum(r[4] for r in rr); dash = n and sum(r[5] for r in rr) > .15 * n; sub = "/agent-" in p; ses = re.search(r"/([0-9a-f-]{36})(?:/|\.jsonl)", p); ses = ses and ses[1]
        if ASAL in p: B = [{"p01b-mandor-kartun": 1.0}] * len(rr)
        elif f.get("riset"): B = [{}] * len(rr)
        elif sub and len(f["awal"]) == 1: B = [{f["awal"][0]: 1.0}] * len(rr)
        elif dash: B = [{}] * len(rr)
        else:
            B = bagian(rr)
            if sub and not any(B) and ses in line: ts, bb = line[ses]; q = bb[max(0, bisect.bisect_right(ts, rr[0][0]) - 1)]; B = [q] * len(rr)
        if not sub: line[ses] = ([r[0] for r in rr], B)
        for (i, r), b in zip(R, B):
            if i in seen: continue
            seen.add(i); d = usd(r[1], r[2])
            if d is None: asing.add(r[1])
            for e, v in (b or {"umum-m" if slug(DUA) in p else "umum-p": 1}).items():
                U[e] += (d or 0) * v
                for k in range(5): T[e][r[1]][k] += r[2][k] * v
    if asing: print("model tanpa harga:", ", ".join(sorted(asing)), file=sys.stderr)
    return {e: dict(model={m: [round(x) for x in v] for m, v in T[e].items()}, usd=round(U[e], 2)) for e in T}

# ---------- ElevenLabs ----------
LAMA = 9998; MUSIK, EFEK = 38.17, 10      # credit yang habis di akun pertama; credit per detik musik dan efek
TARIF = .22      # akun pertama: credit per huruf, terukur dari saldo yang tercatat di log (22 Des 20.48 sampai 21.13: 1.350 credit untuk 6.142 huruf)
# suara tokoh Stroll with Mitch; rekaman dengan suara lain bukan untuk episode p, walau kalimat pendeknya kebetulan sama
TOKOH = {"UFHqTMrq8xJwvZqvLPBv", "TX3LPaxmHKxFdv7VOQHJ", "FGY2WhTYpPnrIDTdsKH5", "pqHfZKP75CvOlQylNhV4", "cgSgspJ2msm6clMCkdW9", "nLyCZwJT7StupqK7qiWF"}
kata = lambda s: re.findall(r"[a-z0-9]+", re.sub(r"(.)\1+", r"\1", re.sub(r"\[[^\]]*\]", " ", s.lower().replace("|", " ").replace("//", ""))))      # "MIRIIING" = "miring"
tiga = lambda s: {tuple(w[i:i + 3]) for w in [kata(s)] for i in range(max(1, len(w) - 2))} if kata(s) else set()
def naskah():
    """potongan tiga kata -> episode yang memuatnya, dari semua naskah dan teks rekaman di folder episode"""
    K = defaultdict(set)
    for e, d in DIR.items():
        for r, dd, ff in os.walk(d):
            dd[:] = [x for x in dd if x not in ("node_modules", "stills", "renders", "assets", "final")]
            for f in ff:
                if re.search(r"script.*\.tsv$|naskah.*\.(tsv|md)$|(take|ulang|teks|rekam|narasi).*\.(md|txt)$", f, re.I):
                    for l in open(f"{r}/{f}", encoding="utf-8", errors="replace"):
                        c = l.split("\t")
                        for q in tiga(c[2] if len(c) > 2 else l): K[q].add(e)
    return K
def jam():
    """jam selesai tiap mp3 rekaman -> episodenya"""
    return sorted((os.path.getmtime(f), e) for e, d in DIR.items() for f in glob.glob(d + "/vo/**/*.mp3", recursive=True))
def milik(text, K, voice=None, t=None, J=()):
    """episode dengan kalimat yang paling cocok; file yang selesai di jam yang sama menambah keyakinan"""
    q = set().union(*[tiga(l) for l in text.splitlines()]); c = defaultdict(float)      # per baris, karena di naskah tiap kalimat juga barisnya sendiri
    for x in q:
        for e in K.get(x, ()):
            if voice is None or (e in P) == (voice in TOKOH): c[e] += 1 / len(q)
    if t:
        near = {}
        for z, e in J:
            if -5 <= z - t <= 240: near[e] = min(near.get(e, 999), abs(z - t))
        for e, z in near.items(): c[e] += .3 - z / 2000 if e in c else 0      # kalimat yang ada di dua video: yang filenya paling dekat jamnya
    e = max(sorted(c), key=c.get, default=None); return e if e and c[e] >= .5 and (len(q) > 2 or t is None or c[e] > 1.01) else None
def eleven(K):
    J = jam()
    key = json.load(open(os.path.expanduser("~/.claude.json"), encoding="utf-8"))["mcpServers"]["elevenlabs"]["env"]["ELEVENLABS_API_KEY"]
    get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request("https://api.elevenlabs.io/v1" + p, headers={"xi-api-key": key}), timeout=60))
    E = defaultdict(lambda: dict(suara=0, musik=0, efek=0, rekaman=0)); T0 = 1797868800      # 22 Des 2026: sebelumnya belum ada video
    a = ""; more = True
    while more:
        h = get("/history?page_size=1000" + ("&start_after_history_item_id=" + a if a else "")); a = h.get("last_history_item_id"); more = h.get("has_more") and h["history"][-1]["date_unix"] > T0
        for x in h["history"]:
            g = x.get("dialogue") or []; e = x["date_unix"] > T0 and milik(x.get("text") or " ".join(y["text"] for y in g), K, x.get("voice_id") or (g[0].get("voice_id") if g else "") or "", x["date_unix"], J)
            if e: E[e]["suara"] += x["character_count_change_to"] - x["character_count_change_from"]; E[e]["rekaman"] += 1
    # musik dan efek: harganya tetap per detik. Diperiksa 26 Des 2026 dengan pemakaian per menit di ElevenLabs: jumlahnya sama
    for e in M:
        s = "".join(open(f, encoding="utf-8").read() for f in glob.glob(f"{DUA}/{e}/bunyi*.py") + ([DUA + "/tools/bunyi_eleven.py"] if e == "m01-siap" else []))
        for m in sorted(set(re.findall(r"bgm-\w+", s))): E[e]["musik"] += sum(os.path.getsize(f) / 24000 * MUSIK for f in glob.glob(f"{DUA}/inventory/music/{m}*.mp3"))      # mp3 192 kbps = 24.000 byte per detik
        for n, d in {m[1]: float(m[2]) for m in re.finditer(r'"(\w+)": ?\("(?:[^"\\]|\\.)+", ?([\d.]+)', s)}.items(): E[e]["efek"] += d * EFEK if os.path.exists(f"{DUA}/inventory/sfx/{n}.wav") else 0
    return E
def lama(p):
    """rekaman lewat akun pertama: teks yang dikirim, dari log sesi"""
    out = {}; bad = set(); t = ""
    for l in open(p, "rb"):
        if m := re.search(rb'"timestamp":"([^"]+)"', l[-3000:]) or re.search(rb'"timestamp":"([^"]+)"', l[:3000]): t = m[1].decode()
        if b"text_to_speech" not in l and not any(i.encode() in l for i in out): continue
        try: o = json.loads(l)
        except ValueError: continue
        c = (o.get("message") or {}).get("content")
        for x in c if isinstance(c, list) else []:
            if x.get("type") == "tool_use" and x["name"].endswith("text_to_speech"): out[x["id"]] = (t, x["input"].get("model_id") or "", x["input"].get("text") or "")
            elif x.get("type") == "tool_result" and x.get("tool_use_id") in out and re.search(r"quota_exceeded|voice_not_found|not writeable|STOP what you are doing", json.dumps(x.get("content"))): bad.add(x["tool_use_id"])
    L = [(i, *v) for i, v in out.items() if i not in bad]; return L
def bagi(L, K):
    """satu sesi: rekaman yang teksnya tidak cocok ikut rekaman terdekat di sesi yang sama"""
    own = [milik(x[3], K) for x in L]; return [(x, e or next((own[j] for j in sorted(range(len(L)), key=lambda j: abs(j - n)) if own[j]), None)) for n, (x, e) in enumerate(zip(L, own))]

if __name__ == "__main__":
    t = time.time(); D = STATE + "/biaya.json"; T = token(); t1 = time.time(); K = naskah(); err = None
    try: old = json.load(open(D, encoding="utf-8"))
    except Exception: old = {}
    try:
        E = eleven(K); L = old.get("lama") if old.get("v") == V else None
        if not L:      # tidak berubah lagi, jadi cukup dihitung sekali
            with Pool(5) as W: A = {x[0]: (x, e) for r in W.imap(lama, sorted(p for p, k in files() if k == "p" and os.path.getmtime(p) > 1797868800)) for x, e in bagi(r, K)}
            L = defaultdict(float); N = defaultdict(int); total = 0
            for (_, s, m, x), own in A.values():
                if s >= "2026-12-23T02:00": continue
                w = len(x) * TARIF; total += w; e = own or "umum-p"; L[e] += w; N[e] += 1
            # sisanya habis sebelum 22 Des 20.48 waktu suara Bos Willem dibuat dan dicoba untuk p01b: saldo saat itu sudah 5.550
            L["p01b-mandor-kartun"] += LAMA - total; L = {e: [round(v), N[e]] for e, v in L.items()}
        for e, (v, n) in L.items(): E[e]["suara"] += v; E[e]["rekaman"] += n; E[e]["kira"] = v
        E = {e: {k: round(v) for k, v in x.items()} for e, x in E.items()}
    except Exception as x: err = f"ElevenLabs: {type(x).__name__}"; E = {e: v["eleven"] for e, v in (old.get("ep") or {}).items() if v.get("eleven")}; L = old.get("lama")
    R = {e: dict(token=T.get(e), eleven=E.get(e)) for e in sorted({*T, *E})}; save(D, dict(at=time.time(), ep=R, lama=L, v=V, error=err))
    if "-v" in sys.argv:
        for e, r in R.items(): m = (r["token"] or {}).get("model", {}); q = [sum(v[k] for v in m.values()) for k in range(5)] if m else [0] * 5; x = r["eleven"] or {}; print(f"{e:20} {sum(q) / 1e6:8.1f} jt token  tulis {q[4] / 1e6:5.2f}  ${(r['token'] or {}).get('usd', 0):8.2f} | suara {x.get('suara', 0):6} musik {x.get('musik', 0):5} efek {x.get('efek', 0):5} ({x.get('rekaman', 0)} rekaman, kira {x.get('kira', 0)})")
    print(f"{len(R)} baris, log {t1 - t:.0f} s, semua {time.time() - t:.0f} s" + (f", {err}" if err else "")); sys.exit(bool(err))
