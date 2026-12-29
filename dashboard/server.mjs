// Dashboard alur produksi ngh-vid. Tanpa dependency: `node dashboard/server.mjs`, lalu buka http://localhost:4322
// Gaya dan cara kerjanya mengikuti dashboard In This World; langkahnya mengikuti "Make an episode" di CLAUDE.md.
// Status dibaca langsung dari folder episode setiap kali diminta. Yang ditulis server ini sendiri hanya dashboard/state/.
// Tombol Run: POST /api/run menjalankan tools/*.py satu per satu, log mengalir lewat /api/events (SSE).
// Hanya dari halaman ini: Host harus localhost, dan tiap POST membawa token acak dari index.html.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { alur } from "./alur.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Folder ngh-vid (episode, tools, bunyi). Di repo ngh-vid: folder di atas ini. Di repo ngh-dashboard: isi NGH_VID, atau taruh ngh-vid di sebelahnya; tanpa itu hanya halaman akun yang terisi
const ROOT = path.resolve(process.env.NGH_VID || [path.join(HERE, ".."), path.join(HERE, "..", "..", "ngh-vid")].find((d) => fs.existsSync(path.join(d, "_template"))) || path.join(HERE, ".."));
process.env.NGH_VID = ROOT;   // dibaca juga oleh skrip angka di bawah
const STATE = path.join(HERE, "state");
const PORT = Number(process.env.PORT || 4322);
const TOKEN = crypto.randomBytes(18).toString("hex");
const LUFS = [-14.5, -13.5], TP_MAX = -1.2;   // sama dengan tools/master_upload.py

// ---------- helpers ----------
const exists = (p) => fs.existsSync(p);
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const stat = (p) => { try { return fs.statSync(p); } catch { return null; } };
const mt = (p) => stat(p)?.mtimeMs || 0;
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const ls = (d) => { try { return fs.readdirSync(d).filter((f) => !f.startsWith(".")); } catch { return []; } };
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const info = (p) => { const s = stat(p); return s?.isFile() ? { path: rel(p), name: path.basename(p), size: s.size, mtime: s.mtimeMs } : null; };
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

function wavDuration(p) {
  const s = stat(p);
  if (!s) return null;
  const fd = fs.openSync(p, "r"), buf = Buffer.alloc(Math.min(65536, s.size));
  fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  if (buf.toString("ascii", 0, 4) !== "RIFF") return null;
  let off = 12, rate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") rate = buf.readUInt32LE(off + 16);
    if (id === "data") return rate ? Math.min(size, s.size - off - 8) / rate : null;
    off += 8 + size + (size % 2);
  }
  return null;
}

const run = (cmd, args, timeout = 8000) => new Promise((ok) => execFile(cmd, args, { timeout, maxBuffer: 1 << 24 }, (err, out, errOut) => ok({ err, out: String(out || ""), errOut: String(errOut || "") })));

const probes = new Map();
async function probe(p) {
  const key = p + ":" + mt(p);
  if (probes.has(key)) return probes.get(key);
  const { err, out } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", p]);
  if (err) return null;
  const j = JSON.parse(out), st = j.streams?.[0] || {}, [a, b] = String(st.r_frame_rate || "0/1").split("/").map(Number);
  const r = { w: st.width, h: st.height, fps: b ? Math.round(a / b) : null, dur: Number(j.format?.duration) || null };
  probes.set(key, r);
  return r;
}

// PLAN.md: bagian dicari dari judulnya, karena nomornya berbeda di tiap episode
function section(md, re) {
  for (const s of md.split(/^(?=## )/m)) { const [head, ...rest] = s.split("\n"); if (head.startsWith("## ") && re.test(head)) return rest.join("\n").trim(); }
  return "";
}
const bullets = (s) => s.split(/\n(?=- )/).filter((x) => x.startsWith("- ")).map((x) => x.slice(2).replace(/\s*\n\s*/g, " ").trim());

// Proses yang jalan di luar dashboard (sesi Claude lain, Terminal)
const TOOL_NODE = { make_lines: "vo", render: "render", stills: "lembar", touch: "touch", hands: "hands", master_upload: "upload", finish_voice: "fitvo" };
let psCache = { at: 0, list: [] };
async function outside() {
  if (Date.now() - psCache.at < 2500) return psCache.list;
  const { out } = await run("ps", ["-axo", "pid=,command="]);
  const own = RUNNING?.proc?.pid, list = [];
  for (const l of out.split("\n")) {
    const m = l.match(/^\s*(\d+)\s+(\S*[Pp]ython\S*\s.*?tools\/(make_lines|render|stills|touch|hands|master_upload|finish_voice)\.py\s+(\S+).*)$/);
    if (m && +m[1] !== own && !m[2].includes(" --seg ")) list.push({ pid: +m[1], tool: m[3], node: TOOL_NODE[m[3]], ep: path.basename(m[4]) });
  }
  psCache = { at: Date.now(), list };
  return list;
}

// ---------- episode ----------
const NOT_EP = new Set(["tools", "voices", "inventory", "contoh", "branding", "dashboard", "_template"]);
const isEp = (id) => /^[a-z0-9][a-z0-9-]*$/.test(id) && !NOT_EP.has(id) && exists(path.join(ROOT, id, "script.tsv"));
const listEpisodes = () => ls(ROOT).filter(isEp).sort().map((id) => ({ id, title: titleOf(id) }));
const titleOf = (id) => (read(path.join(ROOT, id, "PLAN.md")).match(/^# (.+)$/m)?.[1] || id).trim();
const statePath = (id) => path.join(STATE, id + ".json");

// kolom script.tsv: id, who, text, start, beats
// baris yang disela: kata setelah // direkam lalu dipotong, caption berhenti di garis panjang (sama dengan shown() di tools/common.py)
const shown = (t) => t.includes("//") ? t.split("//")[0].replace(/[ ,]+$/, "") + "—" : t;
const rowsOf = (dir) => read(path.join(dir, "script.tsv")).split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => { const [id, who = "", text = ""] = l.split("\t"); return { id: id.trim(), who: who.trim(), text: text.trim() }; });
// sama dengan spoken() di tools/make_lines.py: teks yang dibacakan
function spoken(r, cfg) {
  if (cfg[r.id]?.say) return cfg[r.id].say;
  const t = r.text.replace(/\s*(\||\/\/)\s*/g, " ").trim();
  return t.toUpperCase() === t && /[A-Z]/.test(t) ? t[0] + t.slice(1).toLowerCase() : t.replace(/\b[A-Z]{3,}\b/g, (q) => q.toLowerCase());
}
const isBos = (r) => r.who.toUpperCase() === "BOS";

function voiceLines(dir) {
  const P = (...a) => path.join(dir, ...a), cfg = readJson(P("vo", "voice_cfg.json"), {}), takes = readJson(P("vo", "lines", "takes.json"), {}), raw = new Set(ls(P("vo", "lines", "raw")).map((f) => f.replace(/\.\w+$/, "")));
  return rowsOf(dir).map((r) => {
    const line = P("vo", "lines", r.id + ".wav"), fin = P("vo", "final", r.id + ".wav"), t = takes[r.id], bos = isBos(r);
    // Bos Willem: rekaman mentah ElevenLabs ada di vo/lines/raw; tanpa itu dan tercatat di takes.json berarti OmniVoice
    const source = !exists(line) && !exists(fin) ? null : bos ? (raw.has(r.id) || !t ? "elevenlabs" : "omnivoice") : "omnivoice";
    const changed = !bos && exists(line) && t?.say && t.say !== spoken(r, cfg);
    return { ...r, bos, source, changed: Boolean(changed), hasLine: exists(line), hasFinal: exists(fin), stale: exists(line) && exists(fin) && mt(line) > mt(fin) + 1000, wer: !bos && t?.best ? t.best.wer : null, tries: t?.takes?.length || 0, audio: exists(fin) ? rel(fin) : exists(line) ? rel(line) : null };
  });
}

function sheetsOf(dir) {
  const all = ls(path.join(dir, "stills")).filter((f) => /\.png$/.test(f)).map((f) => info(path.join(dir, "stills", f))).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  const num = (a, b) => a.name.localeCompare(b.name, "en", { numeric: true });
  return { touch: all.filter((f) => /^touch-\d+\.png$/.test(f.name)).sort(num), hands: all.filter((f) => /^hands-\d+\.png$/.test(f.name)).sort(num), full: all.filter((f) => !/^(touch|hands)-\d+\.png$/.test(f.name)) };
}

function goldfish(plan) {
  const s = section(plan, /goldfish|tes penonton/i);
  return [...s.matchAll(/^\|\s*(\d+)([^|]*)\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*(.*?)\s*\|\s*$/gm)].filter((m) => m[4])
    .map((m) => ({ round: +m[1], extra: m[2].replace(/[()]/g, "").trim(), readers: m[3], blocker: m[4], n: /^\d+$/.test(m[4]) ? +m[4] : null, act: m[5] }));
}

async function episode(id) {
  if (!isEp(id)) return null;
  const dir = path.join(ROOT, id), P = (...a) => path.join(dir, ...a);
  const plan = read(P("PLAN.md")), st = readJson(statePath(id), {}), script = rowsOf(dir), voice = voiceLines(dir), sheets = sheetsOf(dir);
  const timing = readJson(P("assets", "timing.json")), cast = [...new Set(script.map((r) => r.who))];
  const demo = read(path.join(ROOT, "_template", "script.tsv")).trim() === read(P("script.tsv")).trim();
  const ownTools = exists(P("tools", "build_timing.py"));   // p01b: timing dan audio pakai skripnya sendiri
  const style = read(P("assets", "style.js")).match(/\|\|\s*"(\w+)"/)?.[1] || (exists(P("assets", "kartun.js")) ? "kartun" : null);
  const ep = read(P("assets", "ep.js")), epAt = mt(P("assets", "ep.js"));

  // ide
  const ide = section(plan, /\bide\b/i), points = bullets(ide), ideEmpty = !ide || /\.\.\. di \.\.\.|^- [^:\n]+: \.\.\.$/m.test(ide);

  // suara dan timing
  const local = voice.filter((v) => !v.bos), bos = voice.filter((v) => v.bos);
  const localOk = local.filter((v) => v.source && !v.changed), bosOk = bos.filter((v) => v.source === "elevenlabs"), bosLocal = bos.filter((v) => v.source === "omnivoice");
  const finals = voice.filter((v) => v.hasFinal), stale = voice.filter((v) => v.stale), real = voice.length > 0 && finals.length === voice.length;
  const finalAt = Math.max(0, ...finals.map((v) => mt(P("vo", "final", v.id + ".wav")))), timingAt = mt(P("assets", "timing.json"));
  const sameLines = timing && script.every((r) => timing.lines?.[r.id]?.text === shown(r.text)) && Object.keys(timing.lines || {}).length === script.length;
  const timingReal = real && timingAt >= finalAt - 1000 && sameLines;
  for (const r of script) { const t = timing?.lines?.[r.id]; if (t) r.t = [t.t0, t.t1]; }

  // audio
  const sfx = info(P("assets", "sfx.wav")), bgm = info(P("assets", "bgm.wav")), vo = info(P("assets", "vo.wav")), total = timing?.total || null;
  const len = Math.min(...["sfx", "bgm"].map((f) => wavDuration(P("assets", f + ".wav")) ?? 0)), audioFits = total && Math.abs(len - total) < 0.3;

  // hasil
  const rd = ls(P("renders")).filter((f) => /\.mp4$/.test(f)).map((f) => info(P("renders", f))).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  const master = rd.find((f) => new RegExp(`^${id}(-kartun|-toon3d)?\\.mp4$`).test(f.name)) || null, stem = master?.name.replace(/\.mp4$/, "") || id;
  const upload = rd.find((f) => f.name === stem + "-upload.mp4") || rd.find((f) => /-upload\.mp4$/.test(f.name)) || null, preview = rd.find((f) => /-preview\.mp4$/.test(f.name)) || null;
  const oldDirs = ls(P("renders")).filter((d) => stat(P("renders", d))?.isDirectory());
  const [mp, up] = await Promise.all([master && probe(path.join(ROOT, master.path)), upload && probe(path.join(ROOT, upload.path))]);
  const srcAt = Math.max(epAt, ...["timing.json", "vo.wav", "sfx.wav", "bgm.wav"].map((f) => mt(P("assets", f)))), newer = master && srcAt > master.mtime + 1000;
  const fin = st.final && upload && st.final.mtime === upload.mtime ? st.final : null;
  const finBad = [up && !(up.w === 1080 && up.h === 1920) && `ukuran ${up.w}×${up.h}, harus 1080×1920`, mp && mp.fps !== 60 && `master ${mp.fps} fps, harus 60`,
    fin && !(fin.lufs >= LUFS[0] && fin.lufs <= LUFS[1]) && `${fin.lufs} LUFS, harus −14 ±0,5`, fin && fin.tp > TP_MAX && `true peak ${fin.tp} dBTP, maksimal −1,2`, upload && !preview && "file -preview.mp4 belum ada"].filter(Boolean);

  const unlocked = /^- Cerita ulang:/m.test(plan) && !stat(P("vo", "naskah-terkunci.tsv")); // tools/kunci.py; episode lama tidak punya baris ini
  const gold = goldfish(plan), last = gold.at(-1), cek = section(plan, /cek gambar|hasil cek/i);
  const reviewed = /pembaca gambar/i.test(cek), oldReview = reviewed && mt(P("PLAN.md")) < epAt - 1000, hasContacts = /\bcontacts\b/.test(ep), ju = section(plan, /judul/i);
  const titles = [...ju.matchAll(/^- (?:(judul|cadangan):\s*)?`([^`]+)`/gm)].map((m) => m[2]);
  const pick = (k) => ju.match(new RegExp(k + ":\\s*`([^`]+)`"))?.[1] || null, status = plan.match(/^Status:\s*([\s\S]+?)(?:\n\n|$)/m)?.[1].replace(/\s*\n\s*/g, " ") || null;

  const S = (key, status, facts, note) => ({ key, status, facts: facts.filter(Boolean), note: note || null });
  const early = (list) => (!list.length ? "todo" : !real ? "early" : list[0].mtime < Math.max(epAt, timingReal ? 0 : finalAt) - 1000 ? "warn" : "done");
  const checkStage = (key, list, word) => {
    const newest = list.slice().sort((a, b) => b.mtime - a.mtime), c = st[key], s = early(newest), now = s !== "early" && s !== "todo";
    if (key === "touch" && !hasContacts && !(s === "todo")) return S(key, "warn", [`${list.length} lembar`], "Lembar ada, tapi assets/ep.js tidak punya daftar `contacts`.");
    if (now && c?.code && c.at >= newest[0].mtime - 60000) return S(key, "bad", [`${list.length} lembar`], c.bad ? `${c.bad} momen dengan jarak terlalu lebar. Baris BAD ada di log.` : "Pengecekan terakhir gagal, lihat log.");
    return S(key, s === "early" ? "todo" : s, [list.length ? `${list.length} lembar` : null, s === "early" && "masih timing perkiraan"],
      s === "warn" ? `ep.js atau suara berubah setelah ${word} ini dibuat. Ambil ulang.` : s === "early" ? `${word[0].toUpperCase() + word.slice(1)} ini dibuat sebelum suara asli lengkap. Ulangi setelah timing asli jadi.` : key === "touch" && !hasContacts ? "assets/ep.js belum punya daftar `contacts`, jadi sentuhan belum bisa diukur." : null);
  };

  const stages = [
    S("ide", ideEmpty ? "todo" : "done", [style && "gaya " + style], !plan ? "PLAN.md belum ada." : ideEmpty ? "PLAN.md bagian Ide masih kosong." : null),
    S("naskah", !script.length || demo ? "todo" : "done", [`${script.length} baris`, `${cast.length} tokoh`], demo ? "script.tsv masih berisi naskah demo dari _template." : null),
    S("goldfish", demo ? "todo" : !gold.length ? "norec" : last.n === 0 && !unlocked ? "done" : "warn", [gold.length && `${gold.length} ronde`, last && `ronde terakhir: ${last.blocker} blocker`],
      demo ? null : !gold.length ? "PLAN.md belum mencatat ronde Goldfish. Suara baru boleh dibuat setelah ada ronde dengan 0 blocker." : last.n !== 0 ? "Ronde terakhir masih punya blocker, atau jumlahnya tidak ditulis sebagai angka." : unlocked ? "Naskah belum dikunci: python3 tools/kunci.py " + id : null),
    S("timing", demo ? "todo" : !timing ? "todo" : !sameLines && !real ? "warn" : "done", [total && `${total.toFixed(1)} detik`, timing && (timingReal ? "suara asli" : "perkiraan")], timing && !sameLines && !real ? "script.tsv berubah setelah timing dibuat. Buat ulang." : null),
    S("visual", !ep || demo ? "todo" : "done", [style, `ep.js ${ep.split("\n").length} baris`], null),
    S("stills", sheets.full.length ? "done" : "todo", [sheets.full.length && `${sheets.full.length} lembar`], null),
    S("vo", !local.length ? "skip" : localOk.length === local.length ? "done" : "todo", [`${localOk.length}/${local.length} baris`], local.some((v) => v.changed) ? `Teks berubah setelah direkam: ${local.filter((v) => v.changed).map((v) => v.id).join(", ")}.` : null),
    S("bos", !bos.length ? "skip" : bosOk.length === bos.length ? "done" : bosLocal.length ? "warn" : "todo", [bos.length ? `${bosOk.length}/${bos.length} baris ElevenLabs` : "tidak ada Bos di episode ini"],
      bosLocal.length ? `${bosLocal.map((v) => v.id).join(", ")} masih suara OmniVoice. Aturannya Bos Willem pakai ElevenLabs.` : null),
    S("fitvo", !real ? "todo" : stale.length || !timingReal ? "warn" : "done", [`${finals.length}/${voice.length} suara final`, timingReal && `${total.toFixed(1)} detik`],
      real && stale.length ? `Take lebih baru dari suara finalnya: ${stale.map((v) => v.id).join(", ")}.` : real && !sameLines ? "Timing tidak cocok lagi dengan script.tsv." : real && !timingReal ? "Suara final berubah setelah timing dibuat." : null),
    S("audio", !sfx || !bgm || !timingReal ? "todo" : audioFits ? "done" : "warn", [sfx && "sfx.wav", bgm && "bgm.wav", (sfx || bgm) && !timingReal && "versi sementara"], sfx && bgm && timingReal && !audioFits ? `Panjang audio ${len.toFixed(1)} detik, video ${total.toFixed(1)} detik. Buat ulang.` : null),
    checkStage("touch", sheets.touch, "lembar sentuhan"),
    checkStage("hands", sheets.hands, "lembar tangan"),
    checkStage("lembar", sheets.full, "lembar gambar"),
    S("reviewer", reviewed && !oldReview ? "done" : reviewed || master ? "norec" : "todo", [reviewed && "tercatat di PLAN.md"], oldReview ? "Catatan di PLAN.md lebih lama dari ep.js yang sekarang. Belum tentu versi ini sudah direview." : !reviewed && master ? "PLAN.md belum mencatat hasil pembaca gambar baru." : null),
    S("render", !master ? "todo" : newer ? "warn" : "done", [master?.name, mp && `${mp.w}×${mp.h} · ${mp.fps} fps`], newer ? "ep.js, suara atau timing berubah setelah master ini dirender." : null),
    S("upload", !upload ? "todo" : master && upload.mtime < master.mtime ? "warn" : finBad.length ? "bad" : fin ? "done" : "norec", [fin && `${fin.lufs} LUFS`, fin && `${fin.tp} dBTP`],
      upload && master && upload.mtime < master.mtime ? "File upload lebih lama dari master. Buat ulang." : finBad.length ? finBad.join(". ") + "." : upload && !fin ? "Loudness file upload belum diukur dari dashboard." : null),
    S("posting", "ask", [titles[0]], null),
  ];
  // Berikutnya: langkah "todo" pertama, tapi yang gagal atau perlu cek sebelum itu didahulukan. Goldfish dan file upload adalah gate.
  const iTodo = stages.findIndex((s) => s.status === "todo"), iFix = stages.findIndex((s) => ["warn", "bad"].includes(s.status) || (s.status === "norec" && ["goldfish", "upload"].includes(s.key)));
  const active = (iFix >= 0 && (iTodo < 0 || iFix < iTodo) ? stages[iFix] : stages[iTodo])?.key || null;

  const own = ownTools && "Episode ini pakai skrip timing dan audionya sendiri (lihat Catatan, cara membuat ulang).";
  const runBlock = {
    timing: own || (real && "Suara asli sudah lengkap: timing dibuat di langkah Rapikan suara & timing."),
    stills: !timing && "Buat timing perkiraan dulu.",
    vo: own || (!local.length && "Tidak ada baris untuk OmniVoice.") || (demo && "Naskah masih demo."),
    fitvo: own || (voice.some((v) => !v.hasLine && !v.hasFinal) && `Suara belum lengkap: ${voice.filter((v) => !v.hasLine && !v.hasFinal).length} baris lagi.`),
    audio: own || (!exists(P("audio.py")) && "audio.py belum ada.") || (!timing && "Belum ada timing."),
    touch: (!timing && "Belum ada timing.") || (!hasContacts && "Isi `contacts` di assets/ep.js dulu."),
    hands: !timing && "Belum ada timing.", lembar: !timing && "Belum ada timing.",
    render: (!real && "Suara asli belum lengkap.") || (!(sfx && bgm && vo) && "Butuh suara, efek dan musik dulu."),
    upload: !master && "Belum ada master: render dulu.",
  };
  for (const k of Object.keys(runBlock)) if (!runBlock[k]) delete runBlock[k];

  return {
    id, title: titleOf(id), stages, active, runBlock, script, voice, cast, style, points, total, beats: timing?.beats || null, timingReal, sheets, gold, titles, status, reviewed,
    desc: pick("deskripsi"), pinned: pick("sematan"), musik: section(plan, /musik/i).match(/^-? ?\*\*Musik:\*\*\s*([\s\S]+?)(?=\n-|\n\n|$)/m)?.[1].replace(/\s*\n\s*/g, " ") || null,
    set: ls(P("assets")).filter((f) => /^(ep|scene|hill|bali|toko|cast|kartun|kit|engine)\.js$/.test(f)).map((f) => info(P("assets", f))),
    voices: cast.map((w) => ({ who: w, n: script.filter((r) => r.who === w).length, ref: w.toUpperCase() === "BOS" ? null : info(path.join(ROOT, "voices", w.toLowerCase() + ".wav")), bos: w.toUpperCase() === "BOS" })),
    media: { sfx, bgm, vo, master, upload, preview, old: oldDirs, mp, up }, final: fin, touchRun: st.touch || null, planMd: plan,
    outside: (await outside()).filter((x) => x.ep === id),
  };
}

// ---------- Run: perintah tiap node ----------
const PY = "python3", TOOL = (f) => path.join(ROOT, "tools", f), ANGKA = (f) => path.join(HERE, "..", "tools", f), OMNI = path.join(os.homedir(), ".venvs", "omnivoice", "bin", "python");
const need = (c, f, why) => { if (!exists(path.join(c.dir, f))) throw new Error(`${why} (${f} belum ada)`); };
const tool = (c, f, ...args) => ({ label: `${f} ${args.slice(0, 1).join(" ")}`.trim(), cmd: PY, args: [TOOL(f), c.id, ...args], cwd: ROOT });
// Aturan proyek: take, lembar dan master lama tidak pernah ditimpa
function moveAside(c, sub, names, copy) {
  const have = names.filter((n) => exists(path.join(c.dir, sub, n)));
  if (!have.length) return "tidak ada file lama";
  const dest = path.join(c.dir, sub, "old-" + stamp());
  fs.mkdirSync(dest, { recursive: true });
  for (const n of have) (copy ? fs.copyFileSync : fs.renameSync)(path.join(c.dir, sub, n), path.join(dest, path.basename(n)));
  return `${have.length} file lama disimpan di ${rel(dest)}`;
}
const timingOf = (c) => { const t = readJson(path.join(c.dir, "assets", "timing.json")); if (!t?.total) throw new Error("Belum ada timing."); return t; };
const nextSheet = (c, pre) => 1 + Math.max(0, ...ls(path.join(c.dir, "stills")).map((f) => +(f.match(new RegExp(`^${pre}(\\d+)`))?.[1] || 0)));
const saveState = (id, k, v) => { fs.mkdirSync(STATE, { recursive: true }); const s = readJson(statePath(id), {}); s[k] = v; fs.writeFileSync(statePath(id), JSON.stringify(s, null, 1)); };

async function measure(c) {
  const e = await episode(c.id), f = e.media.upload;
  if (!f) throw new Error("file upload tidak ada");
  const { err, errOut } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", path.join(ROOT, f.path), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], 180000);
  const lufs = [...errOut.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1), tp = [...errOut.matchAll(/Peak:\s+(-?[\d.]+) dBFS/g)].at(-1);
  if (err || !lufs || !tp) throw new Error("ffmpeg tidak bisa mengukur file upload");
  saveState(c.id, "final", { at: Date.now(), mtime: f.mtime, file: f.name, lufs: +lufs[1], tp: +tp[1] });
  return `${f.name}: ${lufs[1]} LUFS, true peak ${tp[1]} dBTP, ${e.media.up?.w}×${e.media.up?.h}, ${e.media.up?.fps} fps`;
}

const PARAM = { ids: { re: /^[A-Za-z0-9 ,]{0,200}$/, def: "", label: "Baris yang diulang, mis. L05 L12 (kosong = yang belum ada atau teksnya berubah)" } };
const RUN = {
  timing: { label: "Buat timing perkiraan", steps: (c) => [tool(c, "build_timing.py")] },
  stills: {
    label: "Ambil gambar tiap baris (lembar baru, yang lama disimpan)",
    steps: (c) => { const t = timingOf(c), ts = Object.values(t.lines).map((l) => ((l.t0 + l.t1) / 2).toFixed(2)); return [tool(c, "stills.py", `awal${nextSheet(c, "awal")}`, ts.join(","), "8")]; },
  },
  vo: {
    label: "Buat suara OmniVoice (lokal, lambat di CPU)", params: ["ids"], confirm: true, heavy: "voice",
    steps: (c, p) => {
      const all = voiceLines(c.dir), want = p.ids.split(/[\s,]+/).filter(Boolean);
      for (const i of want) { const v = all.find((x) => x.id === i); if (!v) throw new Error(`Baris ${i} tidak ada di script.tsv`); if (v.bos) throw new Error(`${i} adalah baris Bos Willem: pakai ElevenLabs, bukan OmniVoice`); }
      const ids = want.length ? want : all.filter((v) => !v.bos && (!v.hasLine || v.changed)).map((v) => v.id);
      if (!ids.length) throw new Error("Semua baris sudah ada suaranya. Isi nomor baris kalau mau mengulang.");
      if (!exists(OMNI)) throw new Error("OmniVoice tidak ditemukan di ~/.venvs/omnivoice");
      const old = ids.flatMap((i) => [`${i}.wav`, ...[7, 19, 42].map((s) => `takes/${i}_${s}.wav`)]);
      return [{ label: "simpan take lama", fn: () => moveAside(c, "vo/lines", old, true) },
        { label: `make_lines.py (${ids.length} baris)`, cmd: OMNI, args: ["-W", "ignore", TOOL("make_lines.py"), c.id, ...ids], cwd: ROOT, env: { HF_HUB_OFFLINE: "1" } }];
    },
  },
  fitvo: { label: "Rapikan suara dan buat timing asli", steps: (c) => [{ label: "simpan suara final lama", fn: () => moveAside(c, "vo/final", ls(path.join(c.dir, "vo", "final")).filter((f) => f.endsWith(".wav")), true) }, tool(c, "finish_voice.py"), tool(c, "build_timing.py")] },
  audio: { label: "Buat efek dan musik, lalu cek level", steps: (c) => { need(c, "audio.py", "Skrip audio belum dibuat"); return [{ label: "audio.py", cmd: PY, args: [path.join(c.dir, "audio.py")], cwd: ROOT }, { ...tool(c, "mix_check.py"), soft: true }]; } },
  touch: { label: "Ukur semua sentuhan", steps: (c) => [{ label: "simpan lembar lama", fn: () => moveAside(c, "stills", ls(path.join(c.dir, "stills")).filter((f) => /^touch-\d+\.png$/.test(f))) }, { ...tool(c, "touch.py"), save: "touch" }] },
  hands: { label: "Ambil lembar tangan", steps: (c) => [{ label: "simpan lembar lama", fn: () => moveAside(c, "stills", ls(path.join(c.dir, "stills")).filter((f) => /^hands-\d+\.png$/.test(f))) }, { ...tool(c, "hands.py"), save: "hands" }] },
  lembar: {  // semua cek berdampingan + video draf; lembarnya semua-*, kilas-*, hands-*, touch-*
    label: "Jalankan semua cek sekaligus, dengan video draf",
    steps: (c) => { timingOf(c); return [{ label: "simpan lembar lama", fn: () => moveAside(c, "stills", ls(path.join(c.dir, "stills")).filter((f) => /^(semua|kilas|touch|hands)-\d+\.png$/.test(f))) }, { ...tool(c, "periksa.py"), save: "lembar" }]; },
  },
  render: { label: "Render master 60 fps (master lama disimpan)", heavy: "render", steps: (c) => [{ label: "simpan render lama", fn: () => moveAside(c, "renders", ls(path.join(c.dir, "renders")).filter((f) => /\.mp4$/.test(f))) }, tool(c, "render.py")] },
  upload: {
    label: "Buat file upload + preview, lalu ukur", heavy: "render",
    steps: (c) => {
      const m = ls(path.join(c.dir, "renders")).filter((f) => new RegExp(`^${c.id}(-kartun|-toon3d)?\\.mp4$`).test(f)).sort((a, b) => mt(path.join(c.dir, "renders", b)) - mt(path.join(c.dir, "renders", a)))[0]?.replace(/\.mp4$/, "");
      if (!m) throw new Error("Belum ada master: render dulu.");
      return [{ label: "simpan file lama", fn: () => moveAside(c, "renders", [`${m}-upload.mp4`, `${m}-preview.mp4`]) }, tool(c, "master_upload.py", m), { label: "ukur LUFS dan true peak", fn: () => measure(c) }];
    },
  },
  ukur: { label: "Ukur file upload", steps: (c) => [{ label: "ukur LUFS dan true peak", fn: () => measure(c) }] },
};

// ---------- job runner: satu job jalan sekaligus, sisanya antre ----------
const JOBS = new Map(), QUEUE = [], SUBS = new Set();
let RUNNING = null, jobSeq = 0;
const broadcast = (ev) => { const s = `data: ${JSON.stringify(ev)}\n\n`; for (const r of SUBS) r.write(s); };
const jobView = (j) => ({ id: j.id, ep: j.ep, nodes: j.nodes, node: j.node, step: j.step, status: j.status, error: j.error, started: j.started, ended: j.ended, done: j.done });
function log(j, text, kind = "out") {
  const line = { t: Date.now(), node: j.node, text, kind };
  j.log.push(line);
  if (j.log.length > 3000) j.log.splice(0, j.log.length - 3000);
  try { fs.appendFileSync(j.file, `${text}\n`); } catch {}
  broadcast({ type: "log", job: j.id, ep: j.ep, ...line });
}
const setJob = (j, patch) => { Object.assign(j, patch); broadcast({ type: "job", job: jobView(j) }); };

async function runStep(j, s) {
  if (s.fn) {
    try { log(j, `${s.label}: ${(await s.fn()) || "ok"}`); return 0; } catch (e) { log(j, `${s.label}: ${e.message}`, "err"); return 1; }
  }
  return new Promise((resolve) => {
    const short = (a) => String(a).split(ROOT + path.sep).join("").replace(os.homedir(), "~");
    log(j, `$ ${[s.cmd, ...s.args].map(short).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`, "cmd");
    let all = "";
    const buf = { out: "", err: "" }, p = spawn(s.cmd, s.args, { cwd: s.cwd, env: { ...process.env, PYTHONUNBUFFERED: "1", ...(s.env || {}) }, detached: true });
    j.proc = p;
    const feed = (kind) => (d) => {
      if (j.status === "stopped") return;
      const txt = d.toString().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
      all += txt; buf[kind] += txt;
      const parts = buf[kind].split(/\r?\n|\r/);
      buf[kind] = parts.pop();
      for (const l of parts) if (l.trim()) log(j, l, kind);
    };
    p.stdout.on("data", feed("out"));
    p.stderr.on("data", feed("err"));
    p.on("error", (e) => { log(j, `gagal start: ${e.message}`, "err"); resolve(127); });
    p.on("close", (code) => {
      if (j.status !== "stopped") for (const k of ["out", "err"]) if (buf[k].trim()) log(j, buf[k], k);
      j.proc = null;
      if (s.save && j.status !== "stopped") saveState(j.ep, s.save, { at: Date.now(), code: code ?? 1, bad: (all.match(/^BAD /gm) || []).length });
      resolve(code ?? 1);
    });
  });
}

// Mac ini 24 GB dan swap-nya hampir penuh: suara dan render tidak boleh jalan bersamaan, termasuk yang dijalankan di luar dashboard
async function clash(node) {
  const h = RUN[node].heavy;
  if (!h) return null;
  psCache.at = 0;
  const x = (await outside()).find((o) => ["make_lines", "render", "master_upload"].includes(o.tool));
  return x ? `tools/${x.tool}.py (${x.ep}) masih jalan di luar dashboard. Suara dan render tidak boleh jalan bersamaan. Tunggu sampai selesai.` : null;
}

async function runJob(j) {
  RUNNING = j;
  setJob(j, { status: "running", started: Date.now() });
  try {
    for (const node of j.nodes) {
      if (j.status === "stopped") break;
      setJob(j, { node, step: null });
      log(j, `── ${RUN[node].label} ──`, "head");
      let steps;
      try { const why = await clash(node); if (why) throw new Error(why); steps = RUN[node].steps({ id: j.ep, dir: j.dir }, j.params); }
      catch (e) { log(j, e.message, "err"); setJob(j, { status: "failed", error: e.message }); break; }
      for (const s of steps) {
        if (j.status !== "running") break;
        setJob(j, { step: s.label });
        const code = await runStep(j, s);
        if (j.status !== "running" || code === 0) continue;
        log(j, `${s.label} gagal (kode ${code})${s.soft ? ", lanjut" : ""}`, "err");
        if (!s.soft) setJob(j, { status: "failed", error: `Gagal di ${s.label}. Lihat log.` });
      }
      if (j.status !== "running") break;
      j.done.push(node);
    }
    if (j.status === "running") setJob(j, { status: "done" });
  } finally {
    setJob(j, { ended: Date.now(), step: null });
    RUNNING = null;
    const next = QUEUE.shift();
    if (next) runJob(next);
  }
}

function enqueue(ep, nodes, params) {
  const logDir = path.join(STATE, "runs");
  fs.mkdirSync(logDir, { recursive: true });
  const j = { id: String(++jobSeq), ep, dir: path.join(ROOT, ep), nodes, params, status: "queued", log: [], done: [], file: path.join(logDir, `${stamp()}-${ep}-${nodes.join("+")}.log`) };
  JOBS.set(j.id, j);
  broadcast({ type: "job", job: jobView(j) });
  if (RUNNING) QUEUE.push(j); else runJob(j);
  return j;
}

function stopJob(j) {
  if (j.status === "queued") { QUEUE.splice(QUEUE.indexOf(j), 1); return setJob(j, { status: "stopped", ended: Date.now() }); }
  if (j.status !== "running") return;
  setJob(j, { status: "stopped", error: "dihentikan" });
  log(j, "dihentikan dari dashboard", "err");
  if (j.proc) try { process.kill(-j.proc.pid, "SIGTERM"); } catch { j.proc.kill("SIGTERM"); }
}

// ---------- akun (halaman /akun) ----------
// tools/akun_stats.py membaca angka publik semua akun di dashboard/akun.json dan menulis state/akun.json.
// Selama server hidup, data diambil sendiri kalau umurnya lewat 3 jam, supaya riwayat hariannya terisi.
const AKUN = path.join(STATE, "akun.json"), AKUN_AGE = 3 * 3600e3;
const akun = { running: false, error: "", tried: 0 };
async function akunFetch() {
  if (akun.running) return;
  akun.running = true; akun.tried = Date.now();
  const { err, out, errOut } = await run(PY, ["-W", "ignore", ANGKA("akun_stats.py")], 150000);
  await jadwalFetch();   // sesudahnya, karena jadwal YouTube Studio dicocokkan dengan video yang sudah tayang
  await ytFetch();
  await biayaFetch();
  akun.running = false;
  akun.error = err ? (errOut.trim() || out.trim() || String(err.message)).split("\n").pop().slice(0, 300) : "";
}
// tools/yt_stats.py mengambil lama ditonton, dibagikan dan kurva berhenti nonton dari server Postiz lewat ssh, hanya membaca. YouTube menghitungnya sekali sehari, jadi cukup tiap 6 jam
const YT = path.join(STATE, "youtube.json"), yt = { tried: 0, error: "" };
async function ytFetch() {
  if (!exists(path.join(ROOT, "..", "ai-video-inthisworld", "tools", "publish", "analytics_pull.sh"))) return;   // hanya di komputer pemilik kanal
  if (Date.now() - Math.max(mt(YT), yt.tried) < 6 * 3600e3) return;
  yt.tried = Date.now(); const { err, errOut } = await run(PY, ["-W", "ignore", ANGKA("yt_stats.py")], 160000);
  yt.error = err ? (errOut.trim() || String(err.message)).split("\n").pop().slice(0, 240) : "";
}
// tools/biaya.py menghitung token Claude dari log sesi di Mac ini dan credit ElevenLabs per video, hanya membaca. Kalau gagal, angka lama tetap dipakai
const BIAYA = path.join(STATE, "biaya.json"), biaya = { error: "" };
async function biayaFetch() {
  const { err, errOut } = await run(PY, ["-W", "ignore", ANGKA("biaya.py")], 150000);
  biaya.error = err && exists(path.join(os.homedir(), ".claude.json")) ? readJson(BIAYA, {}).error || (errOut.trim() || String(err.message)).split("\n").pop().slice(0, 240) : "";
}
// tools/jadwal.py hanya membaca Buffer dan catatan episode, lalu menulis state/jadwal.json
const JADWAL = path.join(STATE, "jadwal.json"), JADWAL_AGE = 30 * 60e3;
const jadwal = { running: false, error: "", tried: 0 };
async function jadwalFetch() {
  if (jadwal.running) return;
  jadwal.running = true; jadwal.tried = Date.now();
  const { err, out, errOut } = await run(PY, ["-W", "ignore", ANGKA("jadwal.py")], 90000);
  jadwal.running = false;
  jadwal.error = err && !out.includes("GAGAL:") ? (errOut.trim() || String(err.message)).split("\n").pop().slice(0, 300) : "";   // gagal per channel sudah ada di jadwal.json
}
// Lama kerja per episode dalam detik, dari riwayat proses (dashboard/riwayat.py); dibaca ulang hanya kalau filenya berubah
const lamaKerja = new Map();
function kerja() {
  const D = path.join(STATE, "riwayat"), out = {}; let l = []; try { l = fs.readdirSync(D).filter((f) => /^p\d[\w-]*\.json$/.test(f)); } catch {}
  for (const f of l) { const p = path.join(D, f), t = mt(p), c = lamaKerja.get(f); if (c?.t === t) { out[f.slice(0, -5)] = c.v; continue; } const v = readJson(p, {}).active || 0; lamaKerja.set(f, { t, v }); out[f.slice(0, -5)] = v; }
  return out;
}
function akunAuto() {
  const busy = [...JOBS.values()].some((j) => ["running", "queued"].includes(j.status));   // jangan ganggu render atau suara
  if (!busy && Date.now() - Math.max(mt(AKUN), akun.tried) > AKUN_AGE) akunFetch();
  else if (!akun.running && Date.now() - Math.max(mt(JADWAL), jadwal.tried) > JADWAL_AGE) jadwalFetch();
}
setTimeout(akunAuto, 3000); setInterval(akunAuto, 10 * 60e3);

// ---------- http ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".mp4": "video/mp4", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".jpg": "image/jpeg", ".png": "image/png", ".md": "text/plain; charset=utf-8", ".tsv": "text/plain; charset=utf-8" };
function sendFile(req, res, abs) {
  const s = stat(abs), type = MIME[path.extname(abs).toLowerCase()];
  if (!s?.isFile() || !type) { res.writeHead(404); return res.end("not found"); }
  const r = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (r) {
    const start = r[1] ? +r[1] : Math.max(0, s.size - +r[2]), end = r[1] && r[2] ? Math.min(+r[2], s.size - 1) : s.size - 1;
    if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${s.size}` }); return res.end(); }
    res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${s.size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
    return fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": s.size, "Accept-Ranges": "bytes" });
  fs.createReadStream(abs).pipe(res);
}
// path dari browser -> file di dalam proyek; folder tersembunyi (.claude, .remember) tidak pernah dilayani
function safe(p) {
  const abs = path.resolve(ROOT, p);
  // catatan dashboard dan indeks log sesi tidak dilayani; dibandingkan dari alamat aslinya, karena disk Mac tidak membedakan huruf besar dan kecil
  let real = abs; try { real = fs.realpathSync.native(abs); } catch {}
  if ([abs, real].some((x) => [STATE, path.join(ROOT, "dashboard", "state")].some((d) => (x + path.sep).toLowerCase().startsWith((d + path.sep).toLowerCase())))) return null;
  return abs.startsWith(ROOT + path.sep) && !rel(abs).split("/").some((x) => x.startsWith(".")) ? abs : null;
}
// Lembar gambar bisa 10 MB: node memakai versi kecil, disimpan di dashboard/state/thumbs
async function thumb(req, res, abs, w = 900) {
  const s = stat(abs);
  if (!s || !/\.png$/.test(abs)) { res.writeHead(404); return res.end(); }
  const out = path.join(STATE, "thumbs", crypto.createHash("sha1").update(abs + s.mtimeMs + (w === 900 ? "" : w)).digest("hex") + ".jpg");
  if (!exists(out)) { fs.mkdirSync(path.dirname(out), { recursive: true }); await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "--resampleWidth", String(w), abs, "--out", out], 20000); }
  sendFile(req, res, exists(out) ? out : abs);
}
const json = (res, data, code = 200) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(data)); };
const readBody = (req) => new Promise((ok, no) => { let s = ""; req.on("data", (d) => { s += d; if (s.length > 1e5) req.destroy(); }); req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(e); } }); req.on("error", no); });

const tokenOk = (t) => { const a = Buffer.from(String(t || "")), b = Buffer.from(TOKEN); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const ALUR = alur({ ROOT, STATE, episode, isEp, listEpisodes, run, probe });   // halaman /alur, datanya di alur.mjs
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
http.createServer(async (req, res) => {
  try {
    if (!HOSTS.has(req.headers.host || "")) { res.writeHead(403); return res.end("host"); }   // DNS rebinding
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (req.method === "POST") {
      const o = req.headers.origin;
      if ((o && !HOSTS.has(o.replace(/^https?:\/\//, ""))) || !tokenOk(req.headers["x-token"])) return json(res, { error: "token" }, 403);
      const b = await readBody(req);
      if (p === "/api/run") {
        const ep = String(b.ep || ""), nodes = Array.isArray(b.nodes) ? b.nodes.map(String) : [];
        if (!isEp(ep)) return json(res, { error: "episode tidak ada" }, 400);
        if (!nodes.length || nodes.some((n) => !Object.hasOwn(RUN, n))) return json(res, { error: "langkah ini tidak punya tombol" }, 400);
        if (nodes.some((n) => RUN[n].confirm) && b.confirm !== true) return json(res, { error: "butuh konfirmasi" }, 400);
        if ([...JOBS.values()].some((j) => j.ep === ep && ["running", "queued"].includes(j.status))) return json(res, { error: "Masih ada script yang jalan di episode ini." }, 409);
        if (nodes.length === 1) { const why = (await episode(ep)).runBlock[nodes[0]] || (await clash(nodes[0])); if (why) return json(res, { error: why }, 409); }
        const params = {};
        for (const [k, d] of Object.entries(PARAM)) { const v = String(b.params?.[k] ?? d.def); if (!d.re.test(v)) return json(res, { error: `${d.label}: tidak valid` }, 400); params[k] = v; }
        return json(res, jobView(enqueue(ep, nodes, params)));
      }
      if (p === "/api/akun/refresh") { akunFetch(); return json(res, { running: akun.running }); }
      const m = p.match(/^\/api\/jobs\/(\d+)\/stop$/);
      if (m && JOBS.has(m[1])) { stopJob(JOBS.get(m[1])); return json(res, { ok: true }); }
      return json(res, { error: "tidak ada" }, 404);
    }
    if (p === "/" || p === "/index.html") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "index.html")).replace("__TOKEN__", TOKEN)); }
    if (p === "/gaya.css" || p === "/gaya.js" || p === "/ulang.js") { res.writeHead(200, { "Content-Type": p.endsWith("css") ? "text/css; charset=utf-8" : MIME[".js"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, p.slice(1)))); }   // gaya bersama Home, Jadwal dan Alur
    if (p === "/geist.woff2") { res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "max-age=604800" }); return res.end(fs.readFileSync(path.join(HERE, "huruf", "Geist-Variable.woff2"))); }
    if (p === "/jadwal") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "jadwal.html"))); }
    if (p === "/video") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "video.html"))); }
    if (p === "/analitik") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "analitik.html"))); }
    if (p === "/akun") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "akun.html")).replace("__TOKEN__", TOKEN)); }
    if (p === "/alur") { res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" }); return res.end(read(path.join(HERE, "alur.html"))); }
    if (p.startsWith("/api/alur/") && (await ALUR(new URL(req.url, "http://x"), res, json, sendFile, req))) return;
    // cover dan foto channel: hanya nama file .jpg di folder ini, sisa state/ tetap tertutup (lihat safe())
    const pic = p.match(/^\/akun-img\/([\w-][\w.-]*\.jpg)$/);
    if (pic) return sendFile(req, res, path.join(STATE, "akun-img", pic[1]));
    if (p === "/api/akun") return json(res, { accounts: readJson(path.join(HERE, "akun.json"), []), state: readJson(AKUN, { latest: {}, days: {} }), running: akun.running, error: akun.error, jadwal: readJson(JADWAL, null), kerja: kerja(), yt: readJson(YT, { videos: {} }).videos, ytError: yt.error, biaya: readJson(BIAYA, { ep: {} }).ep, biayaError: biaya.error, log: readJson(path.join(STATE, "video.json"), {}), jadwalError: jadwal.error });
    if (p === "/api/run-defs") return json(res, { run: Object.fromEntries(Object.entries(RUN).map(([k, r]) => [k, { label: r.label, params: r.params || [] }])), params: Object.fromEntries(Object.entries(PARAM).map(([k, d]) => [k, { def: d.def, label: d.label }])) });
    if (p === "/api/jobs") return json(res, [...JOBS.values()].map((j) => ({ ...jobView(j), log: j.log.slice(-400) })));
    if (p === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": ok\n\n");
      SUBS.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      return req.on("close", () => { clearInterval(ping); SUBS.delete(res); });
    }
    if (p === "/api/episodes") return json(res, listEpisodes());
    if (p === "/api/inventory") {
      const list = (type, d, re) => ls(path.join(ROOT, d)).filter((f) => re.test(f)).map((f) => ({ type, ...info(path.join(ROOT, d, f)), text: type === "Suara tokoh" ? read(path.join(ROOT, d, f.replace(/\.wav$/, ".txt"))).trim() : "" }));
      return json(res, [...list("Musik", "inventory/music", /\.mp3$/), ...list("Suara tokoh", "voices", /\.wav$/), ...list("Efek suara", "inventory/sfx", /\.wav$/)]);
    }
    if (p.startsWith("/api/episode/")) { const e = await episode(p.slice(13)); return e ? json(res, e) : json(res, { error: "tidak ada" }, 404); }
    const f = p.match(/^\/(files|thumb)\/(.+)$/), abs = f && safe(f[2]);
    if (abs) return f[1] === "thumb" ? await thumb(req, res, abs, new URL(req.url, "http://x").searchParams.get("w") === "200" ? 200 : 900) : sendFile(req, res, abs);
    res.writeHead(404); res.end();
  } catch (e) {
    if (!res.headersSent) json(res, { error: String(e?.message || e) }, 500); else res.end();
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Dashboard ngh-vid: http://localhost:${PORT}${listEpisodes().length ? "" : "/akun  (folder ngh-vid tidak ditemukan, jadi Papan dan Riwayat kosong)"}`));
