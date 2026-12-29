"""Riwayat pembuatan tiap episode, untuk halaman /alur: python3 dashboard/riwayat.py
Membaca log sesi Claude Code proyek ini (~/.claude/projects/<folder proyek>*), versi naskah yang tersimpan di folder episode, dan jam pembuatan gambar di stills/.
-> dashboard/state/riwayat/<episode>.json: ide, langkah berurutan dengan lamanya, versi naskah, laporan pembaca, hasil tiap cek.
Log hanya dibaca dari bagian yang baru (dashboard/state/riwayat/_log.json), jadi jalan kedua dan seterusnya cepat. Semua tetap di Mac ini.

Cara menghitung lama: waktu dibagi per 5 detik. Perintah yang jalan dihitung ke jenis kerjanya; jeda sebelum perintah (menulis dan berpikir) ke jenis perintah sesudahnya;
pembaca yang jalan di belakang ke langkah pembaca. Jeda lebih dari 10 menit tanpa apa-apa = istirahat, tidak dihitung."""
import ast, difflib, json, os, re, sys, time, warnings
from datetime import datetime

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); ROOT = os.environ.get("NGH_VID") or BASE; OUT = BASE + "/dashboard/state/riwayat"; STORE = OUT + "/_log.json"; VERSION = 7
LOGS = os.path.expanduser("~/.claude/projects"); MINE = re.escape(re.sub(r"[^A-Za-z0-9]", "-", ROOT)) + r"(-(p\d.*|branding))?"
EPS = sorted(d for d in os.listdir(ROOT) if re.match(r"p\d", d) and os.path.exists(f"{ROOT}/{d}/script.tsv")); EPRE = re.compile("|".join(map(re.escape, EPS)) or "$^")
STEP, PAUSE = 5, 600; warnings.filterwarnings("ignore", category=SyntaxWarning)
ts = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() if s else None
# Log sesi hanya bisa dibaca pemiliknya, jadi turunannya juga; yang mirip kunci atau sandi tidak ikut disalin
SECRET = re.compile(r"\b(?:sk|pk|rk|xi|ghp|gho|ghs|github_pat|glpat|xox[abpr]|AIza|AKIA|ya29|hf)[-_]?[A-Za-z0-9_\-.]{16,}|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]+|(?i:bearer|basic)\s+[\w\-.=+/]{16,}|((?i:api[-_]?key|token|secret|password|passwd|authorization|cookie)[\"']?\s*[:=]\s*[\"']?)[^\s\"'$]{8,}|\b[0-9a-f]{40,}\b")
hide = lambda s: SECRET.sub(lambda m: (m[1] or "") + "[disembunyikan]", s) if s else s
def save(p, data):
    os.makedirs(OUT, mode=0o700, exist_ok=True); os.chmod(OUT, 0o700); t = p + ".tmp"
    if os.path.exists(t): os.remove(t)
    with os.fdopen(os.open(t, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as h: json.dump(data, h, ensure_ascii=False)
    os.replace(t, p)
flat = lambda s: re.sub(r"\s+", " ", s or "").strip()

# ---------- log sesi ----------
def scan():
    try: S = json.load(open(STORE, encoding="utf-8")); assert S["v"] == VERSION
    except Exception: S = dict(v=VERSION, pos={}, ev={}, ag={})
    for d in os.listdir(LOGS) if os.path.isdir(LOGS) else []:
        if not re.fullmatch(MINE, d): continue
        for r, _, ff in os.walk(f"{LOGS}/{d}"):
            for f in ff:
                if not f.endswith(".jsonl"): continue
                p = os.path.join(r, f); size = os.path.getsize(p); at = S["pos"].get(p, 0)
                if size > at: S["pos"][p] = read(p, at, S, re.match(r"agent-(\w+)\.jsonl", f))
    save(STORE, S); return S

def read(p, at, S, agent):
    sess = os.path.basename(p)[:-6]      # subagent = sesi sendiri: pekerjaannya ikut dihitung
    with open(p, "rb") as h:
        h.seek(at)
        for l in h:
            if not l.endswith(b"\n"): break      # baris yang masih ditulis: lain kali
            at += len(l)
            if b"<tool-use-id>" in l:      # perintah di belakang yang selesai: jam selesainya baru ada di pemberitahuannya
                m = re.search(rb"<tool-use-id>(toolu_\w+)<", l); q = re.search(rb'"timestamp":"([^"]+)"', l); e = m and S["ev"].get(m[1].decode())
                if e and q and e["bg"] and not e.get("late"): e["late"] = ts(q[1].decode())
            if agent:
                if b'"timestamp"' not in l: continue
                try: o = json.loads(l)
                except ValueError: continue
                a = S["ag"].setdefault(agent[1], dict(t0=None, t1=None, out="")); t = ts(o.get("timestamp")); a["t0"] = a["t0"] or t; a["t1"] = t or a["t1"]
                if o.get("type") == "assistant":
                    for x in o["message"].get("content", []):
                        if isinstance(x, dict) and x.get("type") == "text" and len(x["text"].strip()) > 40: a["out"] = hide(x["text"])
            use, res = b'"tool_use"' in l, b'"tool_result"' in l
            if not (use or res): continue
            try: o = json.loads(l)
            except ValueError: continue
            c = (o.get("message") or {}).get("content"); t = ts(o.get("timestamp"))
            for x in c if isinstance(c, list) else []:
                if x.get("type") == "tool_use" and x["id"] not in S["ev"]:
                    i = x["input"]; s = i.get("command") or i.get("prompt") or ((i.get("file_path") or "") + "\n" + str(i.get("content") or i.get("new_string") or "")) if x["name"] in ("Bash", "Agent", "Write", "Edit") else json.dumps(i)[:1500]
                    S["ev"][x["id"]] = dict(t=t, end=None, name=x["name"], s=hide(s or ""), old=hide(i.get("old_string")) if x["name"] == "Edit" else None, d=i.get("description") or "", f=sess, bg=bool(i.get("run_in_background")), out="")
                elif x.get("type") == "tool_result" and x["tool_use_id"] in S["ev"]:
                    e = S["ev"][x["tool_use_id"]]
                    if e["end"]: continue
                    q = x.get("content"); e["end"] = t; q = q if isinstance(q, str) else "\n".join(y.get("text", "") for y in q or [] if y.get("type") == "text")
                    if e["name"] == "Agent": e["out"] = hide(q[:400])
                    elif re.search(r"== \w+: (ok|WRONG)|frames in \d+ s|### ukuran", q): e["out"] = hide(q[:9000])
    return at

# ---------- jenis kerja ----------
EDIT = r"(>\s*\S*%s|sed -i[^\n]*%s|open\([^\n]*%s[^\n]*['\"]w|%s['\"]?[\s\S]{0,4000}?(\.write\(|open\(\w+, ?['\"]w))"
ed = lambda x: re.compile(EDIT % (x, x, x, x)); E_TSV, E_JS, E_PLAN = ed(r"(script\.tsv|naskah\.md)"), ed(r"assets/\w+\.js"), ed(r"PLAN\.md")
RUNS = [("kirim", r"post_(buffer|youtube)\.py(?![^\n]*--(cek|dry))"), ("render", r"tools/render\.py(?![^\n]*stills/)|master_upload\.py"), ("audit", r"periksa\.py|tools/cek\.sh|face_check\.py|tools/touch\.py|tools/hands\.py|mix_check|sound_check"),
        ("suara", r"rekam\.py|cut_takes\.py|make_lines\.py|finish_voice\.py|level_voice\.py|heard\.py|voice_same\.py|tools/go\.sh|/audio\.py|python3 audio\.py"), ("frame", r"tools/stills\.py|lihat\.py|orang\.py|tools/render\.py"), ("naskah", r"story_check\.py|naskah\.py")]
PEEK = re.compile(r"\s*(?:\(?\s*)(?:rtk (?:proxy )?)?(cat|sed -n|grep|rg|head|tail|ls|wc|cut|echo|git|diff|awk|pkill|pgrep|ps|stat|find)\b")
def doing(s):
    """perintah yang benar-benar dijalankan: tanpa isi heredoc dan tanpa yang cuma melihat file"""
    s = re.sub(r"<<-?\s*'?\"?(\w+)'?\"?([^\n]*)\n[\s\S]*?\n\1\b", r"\2", s); return "\n".join(x for x in re.split(r"\n|;|&&|\|\|", s) if not PEEK.match(x))
def kinds(e):
    s, n = e["s"], e["name"]
    if n in ("Write", "Edit"): k = "naskah" if re.match(r"\S*(script\.tsv|naskah\.md|PLAN\.md)\n", s) else "frame" if re.match(r"\S*assets/\w+\.js\n", s) else "suara" if re.match(r"\S*(audio\.py|takes\S*\.md)\n", s, re.I) else None; return k, k
    if "text_to_speech" in n: return "suara", "suara"
    if n != "Bash": return None, None
    go = doing(s); run = next((k for k, r in RUNS if re.search(r, go)), None); edit = "naskah" if E_TSV.search(s) else "frame" if E_JS.search(s) else None
    return edit or run or ("naskah" if E_PLAN.search(s) else None), run or edit

RUNKEY = {"suara", "audit", "render", "kirim", "frame"}
# nama pekerjaan untuk pemutaran ulang di /alur
NAMES = [(r"rekam\.py", "Rekam suara"), (r"cut_takes\.py", "Potong suara"), (r"periksa\.py", "Semua cek dan draf"), (r"tools/render\.py(?![^\n]*stills/)", "Render"), (r"master_upload\.py", "File unggahan"), (r"heard\.py", "Cek ucapan"), (r"voice_same\.py", "Cek suara tokoh"),
         (r"face_check\.py|tools/cek\.sh", "Cek muka"), (r"tools/touch\.py", "Cek sentuhan"), (r"tools/hands\.py", "Cek tangan"), (r"tools/stills\.py|lihat\.py|tools/render\.py", "Ambil gambar"), (r"orang\.py", "Lihat tokoh"), (r"build_timing\.py", "Timing"), (r"audio\.py", "Efek dan musik"),
         (r"mix_check|sound_check", "Cek bunyi"), (r"story_check\.py", "Cek naskah"), (r"post_(buffer|youtube)\.py", "Jadwalkan")]
WRITE = {"naskah": "Tulis naskah", "frame": "Tulis adegan", "suara": "Siapkan suara", "audit": "Betulkan", "render": "Siapkan render", "kirim": "Siapkan posting"}
def label(e, k):
    go = doing(e["s"]) if e["name"] == "Bash" else ""; x = [n for q, n in NAMES if re.search(q, go)]; who = re.search(r"(?:rekam\.py(?:\s+\S+){2}|cut_takes\.py\s+\S+)\s+([A-Z]{3,})\b", go)
    return (x[0] + (" " + who[1] if who else "") if x else "Buat suara" if "text_to_speech" in e["name"] else WRITE.get(k, "Kerja")), bool(x) or "text_to_speech" in e["name"]
def reader(e):
    """pembaca naskah (goldfish), penonton atau peninjau gambar (mata), atau bukan keduanya"""
    d, p = e["d"].lower(), e["s"].lower(); pic = re.search(r"\.png|contact sheet|lembar gambar|\bgambar-gambar\b", p)
    if re.search(r"riset|research|study|find |landscape|audit the|download|rants|bangun|\bcari (?!lubang)", d): return None
    if re.search(r"goldfish|pembaca|reader|bosenan|scroller|script judge|naskah|reads script|marks lines", d) and not (pic and re.search(r"viewer|penonton baru|gambar", d)): return "goldfish"
    if pic and re.search(r"viewer|penonton|picture|gambar|audit|review|tinjau|hook|draft|ronde|round|segar|fresh", d): return "mata"
    if re.search(r"dialog|naskah|script", p) and re.search(r"viewer|penonton|ronde|round|logika", d): return "goldfish"
    return None

def marks(o):
    r = {}
    for k, w in (("jelas", r"(?:jelas|clear|clarity|kejelasan)"), ("lucu", r"(?:lucu|funny|funniness|kelucuan)")):      # "Jelas **6/10**", "lucu: 7,5/10", "Clear 6, funny 5"; bukan "baru jelas di baris 9"
        m = [float(x.replace(",", ".")) for x in re.findall(r"\b" + w + r"\b[^\w\n.]{1,8}(\d{1,2}(?:[.,]5)?)(?!\d|\s*(?:s\b|detik|baris|[-–]\s*\d))", o, re.I)]; m = [x for x in m if 4 <= x <= 10]
        if 0 < len(set(m)) <= 3: r[k] = m[-1]
    return r

def pairs(s):
    """teks lama -> teks baru yang ditulis di perintah python (dibaca, tidak dijalankan)"""
    out = []; src = [m[1] for m in re.finditer(r"<<-?\s*'?\"?(\w+)'?\"?[^\n]*\n([\s\S]*?)\n\1\b", s) for m in [(0, m[2])]]
    for q in src:
        try: T = ast.parse(q)
        except (SyntaxError, ValueError): continue
        for n in ast.walk(T):
            a = n.args if isinstance(n, ast.Call) else n.elts if isinstance(n, ast.Tuple) else []
            if len(a) >= 2 and all(isinstance(x, ast.Constant) and isinstance(x.value, str) for x in a[:2]): out.append((a[0].value, a[1].value))
    return [(x, y) for x, y in out if x != y and talk(x) and talk(y)]
def talk(x):
    x = x.split("\t")[2] if x.count("\t") >= 2 else x
    if re.search(r"\b[LN]\d\d\s*[-–]\s*[LN]?\d\d|^\s*[_#(]", x): return False      # baris tabel rencana atau keterangan gambar, bukan dialog
    return 8 <= len(x) <= 160 and "\n" not in x.strip() and not re.search(r"[=;{}<>`]|\w\(|assets/|\.js|\.py|^\W*[\d.]+", x) and bool(re.search(r"[A-Z]{3,}|!!|\||\?", x)) and " " in x
line = lambda x: flat(re.sub(r"\*\*[^*]{1,24}:\*\*|[*_`~]+", " ", x.split("\t")[2] if x.count("\t") >= 2 else x).replace("|", " "))

# ---------- cek ----------
def report(o):
    G = {}; g = None; found = 0
    for l in o.splitlines():
        m = re.match(r"\s*== (\w+): (ok|WRONG)", l)
        if m: g = m[1]; G[g] = dict(ok=m[2] == "ok", bad=[]); found = 1
        elif g and re.match(r"\s*BAD\b", l): G[g]["bad"].append(flat(l)[4:150])
    return G if found and len(G) >= 3 else None

# ---------- naskah ----------
def tsv(p):
    L = []
    for l in open(p, encoding="utf-8", errors="replace"):
        c = l.rstrip("\n").split("\t")
        if len(c) >= 3 and not l.startswith("#") and c[0].strip(): L.append([c[0].strip(), c[1].strip().upper(), flat(c[2].split("//")[0].replace("|", " "))])
    return L
def idea(d):
    for f in ("PLAN.md", "naskah.md"):
        try: m = re.search(r"^- Ide:\s*(.+)$", open(f"{d}/{f}", encoding="utf-8").read(), re.M)
        except OSError: continue
        if m and "..." not in m[1][:8]: return flat(m[1])
def first(d):
    """episode lama belum punya baris "- Ide:": kalimat pertama di bagian Ide"""
    try: m = re.search(r"^## [^\n]*\bIde\b[^\n]*\n+(?:- )?([\s\S]+?)(?=\n- |\n\n|\n#)", open(d + "/PLAN.md", encoding="utf-8").read(), re.M)
    except OSError: return None
    return m and re.sub(r"^Satu (kalimat|keinginan dan satu aturan): ", "", flat(m[1]))
def change(a, b):
    """dari versi a ke b: baris yang diganti, baru, dan dibuang. Baris dicocokkan dari kemiripannya, karena nomor kadang dipakai ulang"""
    A = {l[2]: l for l in a}; B = {l[2]: l for l in b}; gone = [l for l in a if l[2] not in B]; new = [l for l in b if l[2] not in A]; edit = []
    cand = sorted(((difflib.SequenceMatcher(None, x[2].lower(), y[2].lower()).ratio() + (.25 if x[0] == y[0] and x[1] == y[1] else 0), i, j) for i, x in enumerate(gone) for j, y in enumerate(new)), reverse=True); ui, uj = set(), set()
    for r, i, j in cand:
        if r < .55: break
        if i in ui or j in uj: continue
        ui.add(i); uj.add(j); edit.append([new[j][1], gone[i][2], new[j][2], j])
    return dict(edit=[x[:3] for x in sorted(edit, key=lambda x: x[3])], add=[l[1:] for j, l in enumerate(new) if j not in uj], cut=[l[1:] for i, l in enumerate(gone) if i not in ui])
def versions(ep):
    R = f"{ROOT}/{ep}"; V = []
    for r, dd, ff in os.walk(R):
        dd[:] = [x for x in dd if x not in ("node_modules", "stills", "renders", "takes", "eleven-raw")]
        for f in ff:
            if re.fullmatch(r"script.*\.tsv", f):
                p = f"{r}/{f}"; now = p == R + "/script.tsv"; n = "sekarang" if now else os.path.basename(r) if f == "script.tsv" else f[6:-4].strip("-_. ") or f
                L = tsv(p)
                if L: V.append(dict(at=os.path.getmtime(p), name=n, lines=L, idea=idea(R if now else r), now=now))
    order = lambda v: (v["now"], int(m[1]) if (m := re.match(r"(?:versi|v|r|ronde|draf-)(\d+)", v["name"])) else 99 if v["name"].startswith("sebelum") else 0)
    V.sort(key=lambda v: (v["now"], v["at"], order(v))); out = []
    for v in V:      # salinan yang sama persis dibuang; versi lama disimpan pada saat diganti, jadi umurnya = akhir masanya
        if out and [x[1:] for x in out[-1]["lines"]] == [x[1:] for x in v["lines"]]:
            if v["now"]: out[-1].update(now=True, name="sekarang", at=v["at"], idea=v["idea"] or out[-1]["idea"])
            continue
        if any([x[1:] for x in o["lines"]] == [x[1:] for x in v["lines"]] for o in out): continue
        out.append(v)
    for a, b in zip(out, out[1:]): b["diff"] = change(a["lines"], b["lines"])
    return out

# ---------- satu episode ----------
def owner(S):
    """tiap perintah -> episodenya. Tanpa nama episode: ikut episode terakhir, kalau sesi itu memang hampir hanya mengerjakan satu episode"""
    by = {}
    for i, e in S["ev"].items():
        if e["t"]: by.setdefault(e["f"], []).append((e["t"], i, e))
    for f in [f for f, L in by.items() if sum("dashboard/" in e["s"] or "localhost:4322" in e["s"] for _, _, e in L) > .15 * len(L)]: del by[f]      # sesi yang membuat dashboard ini, bukan episodenya
    who, folder = {}, {}
    for f, L in by.items():
        L.sort(key=lambda x: x[0]); hit = [set(EPRE.findall(e["s"])) for _, _, e in L]; n = {}
        for h in hit:
            if len(h) == 1: k = next(iter(h)); n[k] = n.get(k, 0) + 1
        main = max(n, key=n.get) if n and max(n.values()) > .7 * sum(n.values()) else None
        for (_, i, e), h in zip(L, hit):
            who[i] = h if len(h) == 1 or (len(h) <= 3 and kinds(e)[0] == "naskah") else {main} if main and (not h or main in h) else set()
            if e["name"] == "Bash" and h:      # lembar untuk penonton buta disalin ke folder bernama netral
                var = dict(re.findall(r"\b([A-Z]\w*)=(\S+?)(?=[;\s])", e["s"])); full = re.sub(r"\$\{?(\w+)\}?", lambda m: re.sub(r"\$\{?(\w+)\}?", lambda k: var.get(k[1], ""), var.get(m[1], m[0])), e["s"])
                for l in re.split(r"\n|;|&", full):
                    q = set(EPRE.findall(l))
                    if len(q) == 1:
                        for m in re.findall(r"\b(uji\w*/\w+)(?=[/\s]|$)", l): folder[m] = next(iter(q))
    for i, e in S["ev"].items():
        if e["name"] == "Agent" and len(set(EPRE.findall(e["s"]))) != 1:
            m = re.search(r"(uji\w*/\w+)/\d+\.png", e["s"]); k = folder.get(m[1]) if m else None
            if k: who[i] = {k}
            elif m: who[i] = set()
            elif not who.get(i) and re.search(r"\b(ke)?tiga (video|naskah)", e["s"] + e["d"], re.I):      # satu pembaca untuk tiga naskah: episodenya disebut bersama di perintah terdekat
                c = [(abs(x["t"] - e["t"]), h) for x in S["ev"].values() if x["f"] == e["f"] and x["t"] and len(h := set(EPRE.findall(x["s"]))) == 3]
                if c and min(c, key=lambda x: x[0])[0] < 3600: who[i] = min(c, key=lambda x: x[0])[1]
    return who, by

WEIGHT = dict(goldfish=60, mata=60, render=6, kirim=6, naskah=3, audit=2, suara=1.5, frame=1)      # langkah pendek yang penting tidak ikut hilang ke tetangganya
def build(ep, S, who, by):
    prev = {}
    for L in by.values():
        z = None
        for t, i, e in L: prev[i] = z; z = max(z or 0, e["end"] or t) if e["name"] != "Agent" else max(z or 0, t)
    E = sorted((e | dict(i=i) for i, e in S["ev"].items() if ep in who.get(i, ()) and e["t"]), key=lambda e: e["t"]); low, mid, top = [], [], []; jobs = []; readers, checks, edits, ideas, made, back, seen = [], [], [], [], [], [], set()
    for e in E:
        t, z = e["t"], e["end"] or e["t"]
        if e["name"] == "Agent":
            k = reader(e); m = re.search(r"agentId: (\w+)", e["out"]); a = S["ag"].get(m[1]) if m else None
            if k and a and a["t0"] and a["out"]: mid.append((a["t0"], a["t1"], k)); x = re.findall(r"\b(\d+)\s+\**BLOCKER|BLOCKER\**[ \t]*[:=][ \t]*\**(\d+)\b", a["out"][:9000]); readers.append(dict(blok=int(x[-1][0] or x[-1][1]) if x else None, flat=len(re.findall(r"^.*\bFLAT\b", a["out"], re.M)), t0=a["t0"], t1=a["t1"], k=k, who=e["d"], text=a["out"][:7000], **marks(a["out"])))
            continue
        pre, run = kinds(e)
        if not pre: continue
        if (p := prev.get(e["i"])) and 0 < t - p < PAUSE: low.append((p, t, pre))
        top.append((t, max(z, t + 2) if doing(e["s"]) and run != pre or run in RUNKEY else min(max(z, t + 2), t + 20), run or pre))
        n, real = label(e, run or pre); late = e["late"] if e.get("late") and e["late"] - t < 5400 else None
        jobs.append([round(t, 1), round(max(late or 0, min(z, t + 5400), t + 2), 1), run or pre, n, int(real)])
        if (p := prev.get(e["i"])) and 5 < t - p < PAUSE: jobs.append([round(p, 1), round(t, 1), pre, WRITE.get(pre, "Kerja"), 0])
        if e.get("late") and e["late"] - t < 5400: mid.insert(0, (t, e["late"], run or pre)); back.append((t, e["late"]))
        if pre == "naskah":
            q = [(line(a), line(b)) for a, b in (pairs(e["s"]) if e["name"] == "Bash" else [(e["old"], e["s"].split("\n", 1)[-1])] if e["old"] and talk(e["old"]) and talk(e["s"].split("\n", 1)[-1]) else [])]
            edits += [dict(t=t, a=a, b=b) for a, b in q if a and b and a != b]
        if "stills.py" in e["s"]: made += [(t, x.count(",") + 1) for x in re.findall(r"stills\.py\s+\S+\s+\S+\s+([\d.,]{3,})", e["s"])]
        for x in re.findall(r"(\d+) frames in (\d+) s", e["out"]):      # laporan yang sama sering dibaca berkali-kali
            if x not in seen: seen.add(x); made.append((t, int(x[0])))
        r = report(e["out"])
        if r and not (checks and checks[-1]["g"] == r): checks.append(dict(t=z, g=r))
    if not (low or top): return None
    for i, e in S["ev"].items():      # ide: dari semua perintah yang menulis PLAN.md atau naskah.md episode ini, juga yang menulis beberapa episode sekaligus
        if "- Ide:" not in e["s"] or not e["t"] or e["f"] not in by: continue
        for m in re.finditer(r"- Ide:\s*([^\n\"]{25,400})", e["s"]):
            own = re.findall(r"(p\d\w*-[\w-]+)/(?:PLAN|naskah)\.md", e["s"][:m.start()]); x = flat(re.split(r"\\n|['\"]\s*[,)]", m[1])[0])
            if (own[-1] == ep if own else ep in who.get(i, ())) and len(x) > 25 and not re.search(r"\(\.|\w\.\w+\(|['\"]\)|\.\.\.$", x): ideas.append(dict(at=e["t"], text=x))
    T0 = min(x[0] for x in low + mid + top); T1 = max(x[1] for x in low + mid + top); n = int((T1 - T0) / STEP) + 1; bar = [None] * n; machine = bytearray(n)
    for lay in (low, mid, top):
        for a, b, k in lay:
            for q in range(int((a - T0) / STEP), max(int((a - T0) / STEP) + 1, int((b - T0) / STEP))):
                if q < n:
                    bar[q] = k
                    if lay is top: machine[q] = 1
    for a, b in back:
        for q in range(int((a - T0) / STEP), min(n, int((b - T0) / STEP))): machine[q] = 1
    used = {}
    for k in bar:
        if k: used[k] = used.get(k, 0) + STEP
    # rangkai jadi langkah; jeda dilewati, langkah kecil masuk ke tetangganya
    st = []
    for q, k in enumerate(bar):
        if not k: continue
        if st and st[-1]["k"] == k: st[-1].update(b=q + 1, n=st[-1]["n"] + 1, m=st[-1]["m"] + machine[q])
        else: st.append(dict(k=k, a=q, b=q + 1, n=1, m=int(machine[q])))
    def merge(x, y): x.update(a=min(x["a"], y["a"]), b=max(x["b"], y["b"]), n=x["n"] + y["n"], m=x["m"] + y["m"])
    small = min(240, max(45, sum(used.values()) * .07))      # episode yang cepat jadi: langkah pendek pun kelihatan
    while len(st) > 1:
        i = min(range(len(st)), key=lambda i: st[i]["n"] * WEIGHT[st[i]["k"]]); s = st[i]
        if s["n"] * WEIGHT[s["k"]] * STEP >= small: break
        near = [j for j in (i - 1, i + 1) if 0 <= j < len(st)]; j = next((j for j in near if len(near) == 2 and st[near[0]]["k"] == st[near[1]]["k"]), None) if len(near) == 2 else near[0]
        j = max(near, key=lambda j: st[j]["n"]) if j is None else j; merge(st[j], s); st.pop(i); q = 0
        while q < len(st) - 1:
            if st[q]["k"] == st[q + 1]["k"]: merge(st[q], st[q + 1]); st.pop(q + 1)
            else: q += 1
    steps = [dict(k=s["k"], t0=T0 + s["a"] * STEP, t1=T0 + s["b"] * STEP, sec=s["n"] * STEP, machine=s["m"] * STEP) for s in st]
    def at(t, *ks):      # langkah tempat kejadian ini paling pas
        c = [i for i, s in enumerate(steps) if not ks or s["k"] in ks] or range(len(steps)); return min(c, key=lambda i: 0 if steps[i]["t0"] - 5 <= t <= steps[i]["t1"] + 5 else min(abs(steps[i]["t0"] - t), abs(steps[i]["t1"] - t)))
    for r in readers: steps[at(r["t0"], r["k"])].setdefault("readers", []).append(r)
    for c in checks: steps[at(c["t"], "audit", "frame")].setdefault("checks", []).append(c)
    for x in edits: steps[at(x["t"])].setdefault("edits", []).append([round(x["t"]), x["a"], x["b"]])
    for t, c in made: s = steps[at(t, "frame", "audit", "render")]; s["frames"] = s.get("frames", 0) + c
    V = versions(ep)
    for i, v in enumerate(V):
        if i and v.get("diff"): steps[at(V[i - 1]["at"])].setdefault("versions", []).append(i)
    # gambar yang masih ada di stills/, menurut jam dibuatnya
    pics = []; D = f"{ROOT}/{ep}/stills"
    for r, dd, ff in os.walk(D):
        dd[:] = [x for x in dd if not x.endswith(".parts")]
        pics += [(os.path.getmtime(f"{r}/{f}"), f"{r}/{f}") for f in ff if re.fullmatch(r"\d{3}\.\d\d\.png", f)]
    for t, p in sorted(pics): steps[at(t, "frame", "audit")].setdefault("pics", []).append([os.path.relpath(p, ROOT), float(os.path.basename(p)[:-4]), round(t)])
    # rekaman suara: file asli di vo/takes/, menurut jam datangnya
    D = f"{ROOT}/{ep}/vo/takes"
    for f in sorted(os.listdir(D)) if os.path.isdir(D) else []:
        if re.search(r"\.(mp3|wav)$", f): p = f"{D}/{f}"; t = os.path.getmtime(p); steps[at(t, "suara")].setdefault("takes", []).append([os.path.relpath(p, ROOT), re.split(r"[-_.]", f)[0].upper(), round(t)])
    for s in steps:
        if len(s.get("pics", [])) > 40: p = s["pics"]; s["npics"] = len(p); s["pics"] = [p[int(i * len(p) / 40)] for i in range(40)]
        s["edits"] = list({(a, b): [t, a, b] for t, a, b in reversed(s.get("edits", []))}.values())[::-1][:80]
    ideas = [dict(at=V[i - 1]["at"] if i else v["at"] - 60 if ideas else T0, text=v["idea"]) for i, v in enumerate(V) if v["idea"]] + ideas; ideas.sort(key=lambda x: x["at"]); uniq = []
    for x in ideas:
        if not any(difflib.SequenceMatcher(None, x["text"], y["text"]).ratio() > .93 for y in uniq): uniq.append(x)
    now = idea(f"{ROOT}/{ep}")
    if not uniq and not now and (x := first(f"{ROOT}/{ep}")): uniq = [dict(at=T0, text=x[:1].upper() + x[1:])]
    if now and uniq and uniq[-1]["text"] != now: uniq = [x for x in uniq if x["text"] != now] + [dict(at=next(x["at"] for x in ideas[::-1] if difflib.SequenceMatcher(None, x["text"], now).ratio() > .5) if any(difflib.SequenceMatcher(None, x["text"], now).ratio() > .5 for x in ideas) else T1, text=now)]
    for v in V: v.pop("idea", None)
    return dict(ep=ep, t0=T0, t1=T1, active=sum(used.values()), kinds=used, steps=steps, versions=V, ideas=uniq, jobs=sorted(jobs))

if __name__ == "__main__":
    t = time.time(); S = scan(); who, by = owner(S); n = 0
    for ep in [x for x in sys.argv[1:] if x in EPS] or EPS:
        r = build(ep, S, who, by) or dict(ep=ep, steps=[], versions=versions(ep), ideas=[], kinds={}, active=0)
        r["made"] = time.time(); p = f"{OUT}/{ep}.json"; save(p, r); n += 1
        if "-v" in sys.argv: print(f"{ep:20} {len(r['steps']):3} langkah, {r['active'] / 60:5.0f} menit, {len(r['versions'])} versi, {len(r['ideas'])} ide,", {k: round(v / 60) for k, v in r["kinds"].items()})
    print(f"{n} episode, {len(S['ev'])} perintah, {time.time() - t:.0f} s")
