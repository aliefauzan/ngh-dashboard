// Data untuk halaman /alur: dari mana tiap suara, frame dan campuran di satu episode berasal, dan apa kata tiap cek.
// Semua dibaca dari file episode. Yang ditulis hanya cache di dashboard/state/alur/ (boleh dihapus kapan saja).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const RATE = 8000, HOP = 80;            // selubung suara: 100 nilai per detik
const BUCKETS = 900;                    // titik gelombang untuk satu jalur
const SAME = 0.8;                       // korelasi minimal supaya potongan dianggap berasal dari rekaman itu
const JOBS = { master: 3, draf: 2 };    // jumlah Chrome: bawaan render.py dan periksa.py
const VERSION = 3;                      // naikkan kalau bentuk cache berubah

export function alur({ ROOT, STATE, episode, isEp, listEpisodes, run, probe }) {
  const DIR = path.join(STATE, "alur");
  const stat = (p) => { try { return fs.statSync(p); } catch { return null; } };
  const mt = (p) => stat(p)?.mtimeMs || 0;
  const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
  const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
  const ls = (d) => { try { return fs.readdirSync(d).filter((f) => !f.startsWith(".")); } catch { return []; } };
  const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
  const hash = (...a) => crypto.createHash("sha1").update(a.join("|")).digest("hex").slice(0, 12);
  const raw = (args) => new Promise((ok, no) => execFile("ffmpeg", ["-v", "error", ...args], { encoding: "buffer", maxBuffer: 1 << 28, timeout: 120000 }, (e, out) => (e ? no(e) : ok(out))));

  // Hasil hitungan disimpan per nama; kunci berisi umur file sumbernya. Versi lama dengan nama yang sama dihapus.
  const busy = new Map();
  function cached(name, key, ext, make) {
    const file = path.join(DIR, `${name}.${hash(VERSION, key)}.${ext}`);
    if (fs.existsSync(file)) return Promise.resolve(file);
    if (busy.has(file)) return busy.get(file);
    const job = (async () => {
      fs.mkdirSync(DIR, { recursive: true });
      const tmp = path.join(DIR, `tmp-${hash(file, Date.now())}.${ext}`);
      try { await make(tmp); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      for (const f of ls(DIR)) if (f.startsWith(name + ".") && f.endsWith("." + ext)) fs.rmSync(path.join(DIR, f), { force: true });
      fs.renameSync(tmp, file);
      return file;
    })().finally(() => busy.delete(file));
    busy.set(file, job);
    return job;
  }
  const cachedJson = async (name, key, make) => readJson(await cached(name, key, "json", async (tmp) => fs.writeFileSync(tmp, JSON.stringify(await make()))));

  // ---------- suara ----------
  async function pcm(file) {
    const b = await raw(["-i", file, "-vn", "-ar", String(RATE), "-ac", "1", "-f", "s16le", "-"]);
    return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1)));
  }
  function loudness(x) {                 // dB per 10 ms, untuk mencocokkan
    const n = Math.floor(x.length / HOP), e = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < HOP; k++) { const v = x[i * HOP + k] / 32768; s += v * v; } e[i] = Math.max(-55, 10 * Math.log10(s / HOP + 1e-9)); }
    return e;
  }
  function wave(x, n) {                  // kekerasan sebenarnya per titik, untuk digambar
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = Math.floor((x.length * i) / n), b = Math.max(a + 1, Math.floor((x.length * (i + 1)) / n)); let s = 0;
      for (let k = a; k < b; k++) s += (x[k] / 32768) ** 2;
      out.push(+Math.sqrt(s / (b - a)).toFixed(3));
    }
    return out;
  }
  // Di detik berapa potongan q berada di dalam rekaman T? Korelasi selubung, jadi tidak terganggu oleh volume yang sudah disamakan.
  function locate(T, q) {
    const m = q.length; if (!m || T.length < m) return { r: -1, i: 0 };
    let mean = 0; for (const v of q) mean += v; mean /= m;
    const Q = q.map((v) => v - mean); let sq = 0; for (const v of Q) sq += v * v;
    let s = 0, s2 = 0; for (let i = 0; i < m; i++) { s += T[i]; s2 += T[i] * T[i]; }
    let best = { r: -1, i: 0 };
    for (let i = 0; i + m <= T.length; i++) {
      let d = 0; for (let k = 0; k < m; k++) d += T[i + k] * Q[k];
      const r = d / Math.sqrt(Math.max(1e-6, s2 - (s * s) / m) * sq + 1e-9);
      if (r > best.r) best = { r, i };
      if (i + m < T.length) { s += T[i + m] - T[i]; s2 += T[i + m] ** 2 - T[i] ** 2; }
    }
    return best;
  }
  const takesOf = (dir) => ls(path.join(dir, "vo", "takes")).filter((f) => /\.(mp3|wav)$/i.test(f)).map((f) => ({ f, path: path.join(dir, "vo", "takes", f), at: mt(path.join(dir, "vo", "takes", f)) })).sort((a, b) => b.at - a.at);

  async function voices(id, dir, lines) {
    const takes = takesOf(dir), finals = lines.map((l) => path.join(dir, "vo", "final", l.id + ".wav"));
    const key = [takes.map((t) => t.f + t.at), finals.map((f) => mt(f)), lines.map((l) => l.id + l.who)].flat().join();
    return cachedJson(id + "-suara", key, async () => {
      const env = {}, used = {}, from = {};
      for (const [n, l] of lines.entries()) {
        if (!stat(finals[n])) continue;
        const q = loudness(await pcm(finals[n])), mine = takes.filter((t) => t.f.toLowerCase().startsWith(l.who.toLowerCase()));
        let best = { r: -1 };
        for (const t of mine) {
          const x = (env[t.f] ??= await pcm(t.path)), at = locate((x.loud ??= loudness(x)), q);
          if (at.r > best.r) best = { ...at, f: t.f };
          if (at.r > 0.97) break;       // yang terbaru dulu; ini pasti orangnya
        }
        if (best.r < SAME) continue;
        from[l.id] = { f: best.f, a: best.i / 100, b: (best.i + q.length) / 100, r: +best.r.toFixed(2) };
        used[best.f] = l.who;
      }
      return {
        from, spare: takes.length - Object.keys(used).length,
        takes: takes.filter((t) => used[t.f]).map((t) => { const dur = env[t.f].length / RATE; return { f: t.f, path: rel(t.path), who: used[t.f], at: t.at, dur, wave: wave(env[t.f], Math.max(40, Math.round(dur * 14))) }; }),
      };
    });
  }

  // ---------- video sumber ----------
  // Yang diputar di halaman: hasil terbaru, preview (versi jadi) atau draf dari periksa.py
  async function source(id, dir, total) {
    const c = [[path.join(dir, "renders", `${id}-preview.mp4`), "jadi"], [path.join(dir, "stills", "draf.mp4"), "draf"]].filter(([p]) => stat(p)).sort((a, b) => mt(b[0]) - mt(a[0]));
    for (const [p, kind] of c) {
      const v = await probe(p); if (!v?.dur) continue;
      const r = total / v.dur, speed = kind === "draf" && Math.abs(r - 1) < 0.02 ? 1 : +r.toFixed(2);
      return { path: rel(p), kind, at: mt(p), dur: v.dur, fps: v.fps, speed, stale: mt(path.join(dir, "assets", "timing.json")) > mt(p) + 1000 };
    }
    return null;
  }
  const STRIP = { perSec: 2, cols: 20, w: 136, h: 242 };
  const stripFile = (id, src, total) => cached(id + "-strip", src.path + src.at, "jpg", (tmp) => {
    const n = Math.ceil(total * STRIP.perSec), rows = Math.ceil(n / STRIP.cols);
    return raw(["-y", "-i", path.join(ROOT, src.path), "-an", "-vf", `fps=${(STRIP.perSec * src.speed).toFixed(4)},scale=${STRIP.w}:${STRIP.h},tile=${STRIP.cols}x${rows}`, "-frames:v", "1", "-q:v", "5", tmp]);
  });

  // Frame berurutan persis seperti yang dibuat render.py, dari master (60 fps) atau dari draf (10 fps)
  const recent = new Map();
  async function frames(id, t, n) {
    const dir = path.join(ROOT, id), total = readJson(path.join(dir, "assets", "timing.json"))?.total, m = path.join(dir, "renders", id + ".mp4"), d = path.join(dir, "stills", "draf.mp4");
    const file = stat(m) && mt(m) >= mt(d) - 1000 || !stat(d) ? m : d, v = stat(file) && (await probe(file));
    if (!v?.dur || !total) return null;
    const last = Math.max(0, Math.round(v.dur * v.fps) - n), first = Math.max(0, Math.min(last, Math.round((t / total) * v.dur * v.fps) - (n >> 1))), key = `${file}:${mt(file)}:${first}:${n}`;
    if (!recent.has(key)) {
      const p = raw(["-ss", Math.max(0, (first - 0.4) / v.fps).toFixed(4), "-i", file, "-an", "-vf", `scale=180:320,tile=${n}x1`, "-frames:v", "1", "-q:v", "4", "-f", "mjpeg", "-"]);
      recent.set(key, p); p.catch(() => recent.delete(key));
      if (recent.size > 40) recent.delete(recent.keys().next().value);
    }
    return { jpg: await recent.get(key), first, fps: v.fps, of: Math.round(v.dur * v.fps), file: rel(file) };
  }

  // ---------- cek ----------
  const KIND = [["caption over a silent mouth", "caption menutupi mulut yang sedang diam"], ["speaks outside the picture", "bicara di luar gambar"], ["mouth behind a hand or thing", "mulut ketutup tangan atau benda"],
    ["mouth behind the text", "mulut ketutup tulisan"], ["turned away", "membelakangi kamera"], ["mouth cut off by the edge", "mulut terpotong tepi layar"], ["person jumps", "orangnya meloncat antar frame"],
    ["hand jumps", "tangannya meloncat antar frame"], ["nobody and no words", "kosong: tidak ada orang dan tidak ada kata"], ["is never in view", "tidak pernah kelihatan"], ["no sound", "tidak ada bunyinya"]];
  const say = (s) => { const k = KIND.find(([a]) => s.includes(a)); return k ? k[1] : s.replace(/\s+/g, " ").trim(); };
  const NAME = { cerita: "Cerita", muka: "Muka", sentuhan: "Sentuhan", suara: "Level musik", bunyi: "Bunyi", ucapan: "Ucapan", orang: "Suara tokoh" };
  function report(txt, lines) {
    const at = Object.fromEntries(lines.map((l) => [l.id, (l.t0 + l.t1) / 2])), G = {}, order = [], took = {};
    const group = (k) => { if (!G[k]) { G[k] = { key: k, name: NAME[k] || k, ok: true, items: [] }; order.push(k); } return G[k]; };
    let part = "", g = null, prev = "";
    for (const l of txt.split("\n")) {
      let m;
      if ((m = l.match(/^### (.+?)(?: \((\d+) s\)|: skipped)/))) { part = m[1]; if (m[2]) took[part] = +m[2]; g = part === "ucapan" ? group("ucapan") : part === "orang yang sama" ? group("orang") : null; if (g && !m[2]) g.skipped = true; continue; }
      if (part === "ukuran" && (m = l.match(/^== (\w+): (\w+)/))) { g = group(m[1]); g.ok = m[2] !== "WRONG"; g.skipped = m[2] === "skipped"; continue; }
      if (!g || !l.trim()) continue;
      if (part === "ukuran") {
        const bad = l.startsWith("BAD");
        if ((m = l.match(/touches without a sound: (.+)$/))) for (const x of m[1].split(",")) { const q = x.trim().match(/^(.+) ([\d.]+)$/); if (q) g.items.push({ t: +q[2], bad: false, text: `sentuhan "${q[1]}" tanpa bunyi` }); }
        else if ((m = l.match(/^(?:BAD|lihat)\s+(\d+\.\d+) s\s+(?:(\d+\.\d) s\s+)?(.*)$/))) { const who = m[3].match(/^((?:[A-Z]\d+ )?[A-Z][A-Z0-9]*|left|right)\s{2,}/)?.[1] || ""; g.items.push({ t: +m[1], dur: +(m[2] || 0), bad, who: who.replace("left", "tangan kiri").replace("right", "tangan kanan"), text: say(m[3]) }); }
        else if (bad) { const q = l.match(/at ([\d.]+) s/); g.items.push({ t: q ? +q[1] : null, bad, text: say(l.replace(/^BAD\s+/, "")) }); }
      } else if (part === "ucapan") {
        if (l.includes("LISTEN")) { const i = prev.match(/^(\S+)/)?.[1]; g.items.push({ t: at[i] ?? null, id: i, bad: false, text: `mesin mendengar "${l.replace(/<-.*$/, "").trim()}"` }); }
      } else if ((m = l.match(/^\s+(\w+)\s+(\d+) Hz.*(LISTEN|FLAT)/))) g.items.push({ t: at[m[1]] ?? null, id: m[1], bad: false, text: m[3] === "FLAT" ? "nadanya datar" : "terdengar seperti orang lain" });
      prev = l;
    }
    return { groups: order.map((k) => G[k]), took, total: +(txt.match(/(\d+) s in all/)?.[1] || 0) || null };
  }
  const tableRows = (s) => s.split("\n").filter((l) => /^\|/.test(l) && !/^\|\s*:?-/.test(l)).slice(1).map((l) => l.split("|").slice(1, -1).map((x) => x.trim())).filter((r) => r.length >= 3 && r.some(Boolean));

  async function measure(id, file) {
    return cachedJson(id + "-ukur", file + mt(file), async () => {
      const { errOut } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], 60000);
      const l = [...errOut.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1), p = [...errOut.matchAll(/Peak:\s+(-?[\d.]+) dBFS/g)].at(-1);
      return { lufs: l ? +l[1] : null, tp: p ? +p[1] : null };
    });
  }

  // ---------- satu episode ----------
  const WATCH = ["script.tsv", "PLAN.md", "assets/timing.json", "assets/vo.wav", "assets/bgm.wav", "assets/sfx.wav", "stills/draf.mp4", "stills/periksa.txt"];
  const rev = (id) => { const dir = path.join(ROOT, id); return hash(...WATCH.map((f) => mt(path.join(dir, f))), mt(path.join(dir, "renders")), mt(path.join(dir, "vo", "final")), mt(path.join(dir, "renders", id + "-upload.mp4"))); };

  async function detail(id) {
    const e = await episode(id); if (!e) return null;
    const dir = path.join(ROOT, id), P = (...a) => path.join(dir, ...a), T = readJson(P("assets", "timing.json")), version = rev(id);
    const lines = Object.entries(T?.lines || {}).map(([k, l]) => ({ id: k, who: l.who.toUpperCase(), text: l.text, t0: l.t0, t1: l.t1, cut: l.cut || [] })).sort((a, b) => a.t0 - b.t0);
    const col = read(P("assets", "engine.js")).match(/COLS = \{([^}]*)\}/)?.[1] || "", colors = Object.fromEntries([...col.matchAll(/(\w+): "(#[0-9a-f]{6})"/gi)].map((m) => [m[1], m[2]]));
    const out = { id, rev: version, title: e.title, total: T?.total || null, real: e.timingReal, beats: T?.beats || {}, colors, lines, stages: Object.fromEntries(e.stages.map((s) => [s.key, { status: s.status, note: s.note }])) };
    const plan = e.planMd || "";
    out.approved = plan.match(/^- Disetujui pengguna:\s*(.+)$/m)?.[1] || null;
    if (!T?.total || !lines.length) return out;

    const src = await source(id, dir, T.total); out.source = src;
    const mpath = P("renders", id + ".mp4"), m = stat(mpath) && (await probe(mpath)), dpath = P("stills", "draf.mp4"), d = stat(dpath) && (await probe(dpath));
    const film = (v, p, jobs) => v?.dur && { path: rel(p), at: mt(p), size: stat(p).size, w: v.w, h: v.h, fps: v.fps, dur: v.dur, frames: Math.round(v.dur * v.fps), jobs, speed: +(T.total / v.dur).toFixed(2), stale: mt(P("assets", "timing.json")) > mt(p) + 1000 };
    out.master = film(m, mpath, JOBS.master) || null; out.draf = film(d, dpath, JOBS.draf) || null;

    const tracks = ["vo", "bgm", "sfx"].filter((x) => stat(P("assets", x + ".wav"))), mixFrom = src && path.join(ROOT, src.path);
    const [v, tr, up] = await Promise.all([
      voices(id, dir, lines).catch(() => ({ from: {}, takes: [], spare: 0 })),
      cachedJson(id + "-jalur", [...tracks.map((x) => x + mt(P("assets", x + ".wav"))), src?.path, src?.at].join(), async () => {
        const o = {}; for (const x of tracks) o[x] = wave(await pcm(P("assets", x + ".wav")), BUCKETS);
        if (mixFrom) o.mix = wave(await pcm(mixFrom), BUCKETS);
        return o;
      }).catch(() => ({})),
      e.media.upload ? measure(id, path.join(ROOT, e.media.upload.path)).catch(() => null) : null,
    ]);
    for (const l of lines) { const f = P("vo", "final", l.id + ".wav"); l.audio = stat(f) ? `${rel(f)}?v=${Math.round(mt(f))}` : null; l.from = v.from[l.id] || null; }
    out.takes = v.takes; out.spare = v.spare;
    out.tracks = Object.fromEntries(tracks.map((x) => [x, { url: `${rel(P("assets", x + ".wav"))}?v=${Math.round(mt(P("assets", x + ".wav")))}`, wave: tr[x] || [] }])); out.mix = tr.mix || null;
    out.strip = src && { ...STRIP, n: Math.ceil(T.total * STRIP.perSec), url: `/api/alur/${id}/strip.jpg?v=${Math.round(src.at)}` };
    out.upload = e.media.upload ? { ...e.media.upload, ...up, stale: Boolean(out.master && e.media.upload.mtime < out.master.at) } : null; out.preview = e.media.preview;

    // review
    const txt = read(P("stills", "periksa.txt")), sec = plan.split(/^(?=## )/m).find((s) => /^## .*(cek gambar|hasil cek)/i.test(s)) || "", view = plan.match(/^- Penonton gambar:[ \t]*(.+)$/m)?.[1] || "";
    const sheets = (re) => ls(P("stills")).filter((f) => re.test(f)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((f) => ({ name: f, path: rel(P("stills", f)), v: Math.round(mt(P("stills", f))) }));
    out.review = {
      at: mt(P("stills", "periksa.txt")) || null, stale: Boolean(txt) && Math.max(mt(P("assets", "timing.json")), mt(P("assets", "ep.js"))) > mt(P("stills", "periksa.txt")) + 1000, ...report(txt, lines),
      sheets: { semua: sheets(/^semua-\d+\.png$/), kilas: sheets(/^kilas-\d+\.png$/), tangan: sheets(/^hands-\d+\.png$/), sentuhan: sheets(/^touch-\d+\.png$/) },
      gold: e.gold, viewer: { text: view, jelas: +(view.match(/jelas\s*(\d+)/)?.[1] || 0) || null, lucu: +(view.match(/lucu\s*(\d+)/)?.[1] || 0) || null }, fixed: tableRows(sec).map((r) => ({ where: r[0], wrong: r[1], fix: r.slice(2).join(" ") })),
    };

    // kirim
    const b = readJson(P("renders", "buffer-post.json"))?.posts || {}, y = readJson(P("renders", "youtube-post.json"));
    out.posts = [...(y ? [{ to: "youtube", state: y.state, url: y.url, at: y.sent, title: y.title }] : []), ...Object.entries(b).map(([to, p]) => ({ to, state: p.state, url: p.url || p.link, at: p.at, title: p.title }))];
    out.titles = e.titles;
    return out;
  }

  // ---------- riwayat proses ----------
  // dashboard/riwayat.py membaca log sesi dan menulis state/riwayat/<ep>.json. Pertama kali sekitar 15 detik, sesudah itu 1 detik.
  const HIST = path.join(STATE, "riwayat"), hist = { at: 0, p: null, err: "" };
  function refresh(age) {
    if (!hist.p && Date.now() - hist.at > age) hist.p = run("python3", [path.join(STATE, "..", "riwayat.py")], 180000).then(({ err, errOut }) => { hist.at = Date.now(); hist.p = null; hist.err = err ? errOut.trim().split("\n").pop() || String(err.message) : ""; });
    return hist.p;
  }
  function failure(l) {            // satu baris BAD dari cek.sh
    const m = l.match(/^\s*(\d+\.\d+) s\s+(?:\d+\.\d s\s+)?(.*)$/), who = m?.[2].match(/^((?:[A-Z]\d+ )?[A-Z][A-Z0-9]*|left|right)\s/)?.[1] || "";
    return m ? { t: +m[1], who: who.replace("left", "tangan kiri").replace("right", "tangan kanan"), text: say(m[2]) } : { t: null, who: "", text: say(l) };
  }
  async function history(id) {
    const f = path.join(HIST, id + ".json"); if (!stat(f)) await refresh(0); else refresh(60000);
    const h = readJson(f); if (!h) return { error: hist.err || "riwayat belum bisa dibaca" };
    for (const s of h.steps) for (const c of s.checks || []) c.g = Object.entries(c.g).map(([k, g]) => ({ key: k, name: NAME[k] || k, ok: g.ok, bad: g.bad.map(failure) }));
    return { ...h, stamp: mt(f), title: (await episode(id)).title };
  }

  // ---------- yang sedang jalan sekarang ----------
  const WHERE = { rekam: "suara", cut_takes: "suara", finish_voice: "suara", make_lines: "suara", level_voice: "suara", build_timing: "suara", audio: "gabung", master_upload: "gabung", render: "frame", stills: "frame", periksa: "review", cek: "review", face_check: "review", touch: "review", hands: "review", heard: "review", voice_same: "review", mix_check: "review", sound_check: "review", story_check: "review" };
  const secs = (e) => { const [r, d = "0"] = e.split("-").reverse(); return r.split(":").reduce((a, x) => a * 60 + +x, 0) + +d * 86400; };
  let ps = { at: 0, p: null };
  function procs() {
    if (Date.now() - ps.at < 1200) return ps.p;
    ps = { at: Date.now(), p: run("ps", ["-axo", "etime=,command="]).then(({ out }) => {
      const on = new Map(), wait = new Map();
      for (const l of out.split("\n")) {
        const m = l.match(/^\s*(\S+)\s+(\S*(?:[Pp]ython\S*|bash|sh)\s.*)$/); if (!m || / --seg | -c /.test(m[2])) continue;
        const a = m[2].match(/tools\/(?!antre)(\w+)\.(?:py|sh)\s+(\S+)/) || m[2].match(/()(\S+)\/audio\.py/); if (!a) continue;
        const ep = path.basename(a[2]), tool = a[1] || "audio"; if (!isEp(ep) || !WHERE[tool]) continue;
        (m[2].includes("antre") ? wait : on).set(ep + tool, { ep, tool, where: WHERE[tool], sec: secs(m[1]) });
      }
      return [...on.values(), ...[...wait].filter(([k]) => !on.has(k)).map(([, x]) => ({ ...x, waiting: true }))];
    }) };
    return ps.p;
  }
  // render.py menulis <n>.json dan <n>.jpg di folder .parts: sudah sampai frame berapa, dan gambar terakhirnya
  function renders() {
    const out = [];
    for (const { id } of listEpisodes()) for (const sub of ["renders", "stills"]) for (const d of ls(path.join(ROOT, id, sub)).filter((x) => x.endsWith(".parts"))) {
      const dir = path.join(ROOT, id, sub, d), fsn = ls(dir), newest = Math.max(0, ...fsn.map((f) => mt(path.join(dir, f))));
      if (Date.now() - newest > 90000) continue;      // sisa render yang dihentikan
      const parts = fsn.filter((f) => /^\d+\.json$/.test(f)).map((f) => ({ n: parseInt(f), ...readJson(path.join(dir, f), {}), jpg: rel(path.join(dir, f.replace("json", "jpg"))) })).filter((x) => x.b).sort((a, b) => a.n - b.n);
      out.push({ ep: id, name: d.replace(".parts", ".mp4"), draft: sub === "stills", segments: fsn.filter((f) => /^\d+\.mp4$/.test(f)).length, parts });
    }
    return out;
  }
  const live = async (id) => ({ now: Date.now(), jobs: await procs(), renders: renders(), rev: isEp(id) ? rev(id) : null, hist: isEp(id) ? (refresh(90000), mt(path.join(HIST, id + ".json"))) : 0 });

  // ---------- http ----------
  return async function handle(url, res, json, sendFile, req) {
    const p = url.pathname;
    if (p === "/api/alur/live") return json(res, await live(url.searchParams.get("ep") || "")), true;
    const m = p.match(/^\/api\/alur\/([a-z0-9-]+)(?:\/(strip\.jpg|frames\.jpg|riwayat))?$/); if (!m) return false;
    if (!isEp(m[1])) return json(res, { error: "episode tidak ada" }, 404), true;
    if (!m[2]) return json(res, await detail(m[1])), true;
    if (m[2] === "riwayat") return json(res, await history(m[1])), true;
    if (m[2] === "strip.jpg") {
      const total = readJson(path.join(ROOT, m[1], "assets", "timing.json"))?.total, src = total && (await source(m[1], path.join(ROOT, m[1]), total));
      if (!src) return json(res, { error: "belum ada video" }, 404), true;
      return sendFile(req, res, await stripFile(m[1], src, total)), true;
    }
    const n = Math.min(12, Math.max(2, parseInt(url.searchParams.get("n")) || 8)), f = await frames(m[1], Math.max(0, parseFloat(url.searchParams.get("t")) || 0), n);
    if (!f) return json(res, { error: "belum ada video" }, 404), true;
    res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": f.jpg.length, "Cache-Control": "no-store", "X-First": f.first, "X-Fps": f.fps, "X-Of": f.of, "X-File": f.file });
    res.end(f.jpg); return true;
  };
}
