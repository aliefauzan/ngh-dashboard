// Gerak bersama /akun dan /alur, tanpa dependency. Aturannya dari Fluid Functionalism, ditulis ulang untuk HTML biasa.
(() => {
  // Satu sorot per daftar: meluncur dari baris ke baris. Masuk pertama kali muncul di tempat, tidak terbang dari seberang.
  function fluid(box, sel, radius) {
    let hl = null, cur = null;
    const off = () => { cur = null; hl?.classList.remove("on"); };
    box.classList.add("fluid"); if (getComputedStyle(box).position === "static") box.style.position = "relative";
    box.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const it = e.target.closest(sel);
      if (!it || !box.contains(it) || it.disabled) return off();
      if (it === cur && hl.isConnected) return;
      if (!hl?.isConnected) { hl = document.createElement("div"); hl.className = "hl"; hl.ariaHidden = "true"; if (radius != null) hl.style.borderRadius = radius + "px"; box.append(hl); cur = null; }
      const a = box.getBoundingClientRect(), b = it.getBoundingClientRect(), first = !cur;
      if (first) hl.style.transition = "opacity .08s";
      hl.style.width = b.width + "px"; hl.style.height = b.height + "px";
      hl.style.transform = `translate(${b.left - a.left - box.clientLeft + box.scrollLeft}px, ${b.top - a.top - box.clientTop + box.scrollTop}px)`;
      if (first) { void hl.offsetWidth; hl.style.transition = ""; }
      hl.classList.add("on"); cur = it;
    });
    box.addEventListener("pointerleave", off);
    box.addEventListener("scroll", off, { passive: true });
  }
  // Tombol pilihan: latar putih bergeser ke tombol dengan aria-pressed="true"
  function seg(box) {
    const th = document.createElement("div"); th.className = "th"; th.ariaHidden = "true";
    let ready = false;
    const put = () => {
      if (!th.isConnected) box.append(th);
      for (const b of box.querySelectorAll("button")) if (!b.dataset.l) b.dataset.l = b.textContent;
      const b = box.querySelector("button[aria-pressed=true]"); th.hidden = !b || !b.offsetWidth; if (th.hidden) return;
      if (!ready) th.style.transition = "none";
      th.style.width = b.offsetWidth + "px"; th.style.transform = `translateX(${b.offsetLeft}px)`;
      if (!ready) { void th.offsetWidth; th.style.transition = ""; ready = true; }
    };
    new MutationObserver((m) => { if (m.some((x) => x.type === "attributes" || [...x.addedNodes].some((n) => n !== th))) put(); }).observe(box, { subtree: true, childList: true, attributeFilter: ["aria-pressed"] });
    new ResizeObserver(put).observe(box); put();
  }
  // Sidebar kecil atau lebar, diingat per halaman
  function side(shell, key, auto) {
    const get = () => { try { return localStorage.getItem(key); } catch { return null; } };
    const set = (v) => { shell.classList.toggle("mini", v); const b = shell.querySelector("[data-side]"); if (b) { b.ariaExpanded = String(!v); b.ariaLabel = b.title = v ? "Lebarkan menu" : "Kecilkan menu"; } };
    const s = get(); set(s ? s === "1" : innerWidth < auto);
    shell.querySelector("[data-side]")?.addEventListener("click", () => { const v = !shell.classList.contains("mini"); set(v); try { localStorage.setItem(key, v ? "1" : "0"); } catch {} });
    fluid(shell.querySelector(".side"), ".it:not([aria-current=true]):not([aria-pressed=true])");
  }
  // Angka bergerak ke nilai baru
  const RM = matchMedia("(prefers-reduced-motion: reduce)"), nf = new Intl.NumberFormat("id-ID");
  function roll(el, v) {
    const from = el._v ?? v; el._v = v; cancelAnimationFrame(el._r);
    if (v == null) { el.textContent = "–"; return; }
    if (RM.matches || from === v || from == null || document.hidden) { el.textContent = nf.format(v); return; }
    const t0 = performance.now(); const go = (t) => { const k = Math.min(1, (t - t0) / 240), e = 1 - (1 - k) ** 3; el.textContent = nf.format(Math.round(from + (v - from) * e)); if (k < 1) el._r = requestAnimationFrame(go); }; el._r = requestAnimationFrame(go);
  }
  const P = { // Lucide
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    calendar: '<path d="M8 2v4M16 2v4M3 10h18"/><rect x="3" y="4" width="18" height="18" rx="2"/>', chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>', grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
    film: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4"/>', panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>', layers: '<path d="m12 2 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>' };
  const ic = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
  for (const el of document.querySelectorAll("[data-ic]")) el.innerHTML = ic(el.dataset.ic) + el.innerHTML;
  // Menu kiri yang sama di semua halaman. extra = HTML kelompok berikutnya (channel atau episode)
  function menu(active, extra) {
    const shell = document.querySelector(".shell"), el = shell.querySelector(".side");
    el.innerHTML = `<div class="top"><b>ngh-vid</b><button class="icb" data-side>${ic("panel")}</button></div><div class="pages">${[["home", "/akun", "Home"], ["bars", "/analitik", "Analitik"], ["calendar", "/jadwal", "Jadwal"], ["grid", "/", "Papan produksi", "Papan"], ["layers", "/alur", "Riwayat produksi", "Riwayat"]].map(([i, h, l, s]) => `<a class="it" href="${h}" title="${l}"${l === active ? ' aria-current="true"' : ""}>${ic(i)}<span class="t" data-s="${s || l}">${l}</span></a>`).join("")}</div>${extra || ""}`;
    side(shell, "ngh-menu", 1180);
  }
  // Keterangan melayang: elemen dengan data-tip (HTML yang sudah aman)
  const tp = document.createElement("div"); tp.className = "tipx"; tp.role = "tooltip"; document.body.append(tp);
  document.addEventListener("pointermove", (e) => {
    const el = e.pointerType !== "touch" && e.target.closest?.("[data-tip]"); if (!el) { tp.classList.remove("on"); return; }
    if (tp._el !== el) { tp._el = el; tp.innerHTML = el.dataset.tip; }
    tp.classList.add("on"); const w = tp.offsetWidth, h = tp.offsetHeight; tp.style.transform = `translate(${Math.min(innerWidth - w - 8, e.clientX + 14)}px, ${e.clientY + 20 + h > innerHeight ? e.clientY - h - 10 : e.clientY + 18}px)`;
  }, { passive: true });
  document.addEventListener("scroll", () => tp.classList.remove("on"), { passive: true });

  // ---------- data akun dan jadwal, dipakai Home dan Jadwal ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const G = { yt: '<path d="M7 4.5v15L20 12z" fill="currentColor"/>', ig: '<g fill="none" stroke="currentColor" stroke-width="2.4"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5"/><circle cx="12" cy="12" r="4.4"/></g><circle cx="17.4" cy="6.6" r="1.5" fill="currentColor"/>',
    tt: '<path fill="currentColor" d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/>',
    th: '<g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5.2c0 3.6 5.4 3.4 5.4-1.2A9.4 9.4 0 1 0 17.6 19.6"/></g>' };
  const letter = (s) => `<text x="12" y="19" text-anchor="middle" font-size="19" font-weight="700" fill="currentColor">${s}</text>`;
  const PF = { youtube: ["YouTube", "#e60000", G.yt, (h) => `https://www.youtube.com/@${h}`], instagram: ["Instagram", "#c62f7b", G.ig, (h) => `https://www.instagram.com/${h}/`], tiktok: ["TikTok", "#111", G.tt, (h) => `https://www.tiktok.com/@${h}`], threads: ["Threads", "#111", G.th, (h) => `https://www.threads.com/@${h}`],
    facebook: ["Facebook", "#1877f2", letter("f"), (h) => `https://www.facebook.com/${h}`], linkedin: ["LinkedIn", "#0a66c2", letter("in"), (h) => `https://www.linkedin.com/company/${h}`], pinterest: ["Pinterest", "#bd081c", letter("P"), (h) => `https://www.pinterest.com/${h}/`] };
  const pi = (p, small) => `<span class="pi${small ? " s" : ""}" style="background:${PF[p][1]}"><svg viewBox="0 0 24 24" aria-hidden="true">${PF[p][2]}</svg></span>`;
  const img = (f) => "/akun-img/" + encodeURIComponent(f);
  const key = (a) => a.platform + "/" + a.handle;
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const plus = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const tgl = (s, o) => new Date(s).toLocaleString("id-ID", o);
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  // Selisih sejak kemarin dari akun yang kemarin tercatat lengkap. v null = belum ada pembanding; di = platform yang dihitung, diisi hanya kalau sebagian akun belum punya pembanding
  function selisih(D, accs, f) {
    const L = (a) => D.state.latest[key(a)] || {}, y = D.state.days[ymd(plus(new Date(), -1))] || {}, x = accs.map((a) => { const v = y[key(a)]?.[f]; return { a, d: v == null || L(a)[f] == null || !(f === "followers" || L(a).full) ? null : L(a)[f] - v }; }), ada = x.filter((q) => q.d != null);
    return { v: ada.length ? ada.reduce((s, q) => s + q.d, 0) : null, di: f === "views" && x.some((q) => q.d == null && L(q.a)[f]) ? [...new Set(ada.filter((q) => Math.abs(q.d) >= 0.01 * Math.max(...ada.map((z) => Math.abs(z.d)))).filter((q) => q.d).map((q) => PF[q.a.platform][0]))].join(" dan ") : "" };
  }
  const channelsOf = (D) => [...new Set(D.accounts.map((a) => a.merk))].map((m, i) => { const accs = D.accounts.filter((a) => a.merk === m); return { m, cls: "c" + i % 4, accs, av: accs.map((a) => D.state.latest[key(a)]?.avatar).find(Boolean) }; });
  // Satu baris per video, dipakai Home, Analitik dan halaman video. to = kiriman per platform: angka publik terbaru ditambah angka Buffer (num, sehari sekali). laju = views per jam sejak tayang
  const pid = (u) => (u || "").match(/(?:v=|shorts\/|reel\/|\/p\/|video\/|youtu\.be\/)([\w-]+)/)?.[1], add = (l) => l.reduce((a, b) => a + (b || 0), 0), PL = ["youtube", "instagram", "tiktok"];
  function videos(D, C) {
    const V = [], now = Date.parse(D.state.at) || Date.now();
    for (const c of C) {
      const P = new Map(c.accs.filter((a) => PL.includes(a.platform)).flatMap((a) => (D.state.latest[key(a)]?.list || []).map((x) => [x.id, { ...x, p: a.platform }])));
      const put = (r, ps) => {
        for (const x of ps) x.h = Math.max(0, (now - Date.parse(x.at)) / 36e5);
        const s = ps.filter((x) => x.likes != null && x.views), q = ps.find((x) => x.p === "instagram")?.num, ig = q?.reach ? q : undefined, len = r.len?.s, tot = add(ps.map((x) => x.views)), name = (r.name || r.title).replace(/^POV: /, "");
        V.push({ c, id: r.id, name: name[0].toUpperCase() + name.slice(1), title: r.title, img: r.img, alur: r.alur, cells: r.to || {}, len, ps, to: Object.fromEntries(ps.map((x) => [x.p, x])), h: Math.max(...ps.map((x) => x.h)), at: Math.min(...ps.map((x) => Date.parse(x.at) || Infinity)), tot, likes: s.length ? add(s.map((x) => x.likes)) : null, laju: add(ps.map((x) => (x.views || 0) / Math.max(1, x.h))),
          suka: add(s.map((x) => x.views)) >= 200 ? add(s.map((x) => x.likes)) / add(s.map((x) => x.views)) * 1000 : null, ig, lihat: ig && len ? ig.watch / len : null, bagi: ig ? ig.shares / ig.views * 1000 : null, simpan: ig ? ig.saves / ig.views * 1000 : null });
      };
      for (const r of D.jadwal?.channels[c.m]?.rows || []) { const ps = Object.values(r.to).map((t) => { const i = pid(t.url), x = P.get(i); if (!x) return; P.delete(i); return { ...x, at: t.at || x.at, num: t.num, likes: x.likes ?? t.num?.likes ?? null }; }).filter(Boolean); if (ps.length) put(r, ps); }
      for (const x of P.values()) { const t = x.text.split("\n")[0] || "Tanpa judul"; put({ id: x.id, title: t, img: x.img }, [x]); }
    }
    return V;
  }
  // Yang biasa di channel yang sama: nilai tengah video lain yang sudah tayang 3 jam atau lebih. null kalau pembandingnya kurang dari dua
  function biasa(V, v, f) { const l = V.filter((x) => x !== v && x.c.m === v.c.m && x.h >= 3).map(f).filter((x) => x != null).sort((a, b) => a - b), k = l.length; return k < 2 ? null : k % 2 ? l[(k - 1) / 2] : (l[k / 2 - 1] + l[k / 2]) / 2; }
  // Label video memakai ukuran yang sama dengan kalimat di halamannya: total views dibanding yang biasa di channel itu. Di bawah 12 jam belum bisa disebut sepi
  function cap(V, v) { const b = biasa(V, v, (x) => x.tot), r = b ? v.tot / b : 1; return r >= 1.5 ? ["naik", "Ramai"] : v.h < 12 ? ["baru", "Baru tayang"] : r <= 0.5 ? ["pelan", "Sepi"] : null; }
  const CAP = { naik: "Views-nya 1,5 kali atau lebih dari yang biasa di channel ini", baru: "Tayang kurang dari 12 jam, jadi belum bisa dinilai", pelan: "Views-nya setengah atau kurang dari yang biasa di channel ini" };
  const capHtml = (V, v) => { const k = cap(V, v); return k ? `<span class="cap ${k[0]}" data-tip="${CAP[k[0]]}">${k[1]}</span>` : ""; };
  // Alasan gagal dari Buffer, dalam bahasa Indonesia; yang belum dikenal ditampilkan apa adanya
  const alasan = (m) => /daily posting limit/i.test(m || "") ? "Lewat batas kiriman harian channel ini. Jadwalkan ulang di hari lain." : m || "";
  // Biaya bikin satu video (tools/biaya.py), atau jumlah beberapa: b = [{ token: { model, usd }, eleven }]. tok = masuk, tulis cache 5 menit, 1 jam, baca cache, keluar
  function biaya(b) {
    b = b.filter(Boolean); const tok = [0, 0, 0, 0, 0], e = { suara: 0, musik: 0, efek: 0, kira: 0, rekaman: 0 }; let usd = 0;
    for (const x of b) { usd += x.token?.usd || 0; for (const m of Object.values(x.token?.model || {})) m.forEach((v, i) => tok[i] += v); for (const k in e) e[k] += x.eleven?.[k] || 0; }
    return { token: add(tok), tulis: tok[4], baru: tok[0] + tok[1] + tok[2], ulang: tok[3], usd, ...e, credit: e.suara + e.musik + e.efek };
  }
  const ringkas = (v) => v >= 1e9 ? nf1.format(v / 1e9) + " miliar" : v >= 1e6 ? (v >= 1e8 ? nf.format(Math.round(v / 1e6)) : nf1.format(v / 1e6)) + " juta" : nf.format(Math.round(v)), nf1 = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }), dolar = (v) => "$" + nf.format(Math.round(v));
  const umur = (h) => h < 1 ? "baru saja" : h < 48 ? `${Math.round(h)} jam lalu` : `${Math.round(h / 24)} hari lalu`;
  // Muat /api/akun, isi pilihan channel di menu kiri, panggil draw(D, channel) tiap kali data atau pilihan berubah
  function app(active, draw) {
    let D = null, sel = store.get("ngh-channel") || "", shown = "", timer;
    menu(active, '<div id="chan"></div>');
    const box = document.getElementById("chan"), channels = () => channelsOf(D);
    const paint = () => {
      const C = channels(); if (!C.some((c) => c.m === sel)) sel = "";
      const row = (m, pic, l) => `<button class="it" data-m="${esc(m)}" aria-pressed="${m === sel}" title="${esc(l)}">${pic}<span class="t">${esc(l)}</span></button>`, face = (c) => (c.av ? `<img src="${esc(img(c.av))}" alt="">` : ic("users"));
      const h = '<div class="lab">Channel</div>' + row("", `<span class="duo">${C.slice(0, 2).map(face).join("")}</span>`, "Semua channel") + C.map((c) => row(c.m, face(c), c.m)).join("");
      if (box._h !== h) { box._h = h; const f = box.contains(document.activeElement); box.innerHTML = h; if (f) box.querySelector("[aria-pressed=true]")?.focus(); }
      const w = document.getElementById("when"); if (w) w.textContent = D.running ? "Lagi ambil data, sebentar" : D.state.at ? "Diperbarui " + tgl(D.state.at, { day: "numeric", month: "long" }) + ", " + tgl(D.state.at, { hour: "2-digit", minute: "2-digit" }) : "Belum ada data";
      const e = document.getElementById("err"), msg = [D.error && "Angka akun gagal diambil: " + D.error, D.ytError && "Angka tambahan YouTube gagal diambil: " + D.ytError, D.biayaError && "Biaya bikin gagal dihitung, ini angka lama: " + D.biayaError, D.jadwalError && "Jadwal gagal dibaca: " + D.jadwalError, ...Object.entries(D.jadwal?.channels || {}).filter(([, c]) => c.error && !(c.error === "kunci Buffer tidak ada" && !c.rows?.length)).map(([m, c]) => `Jadwal ${m} gagal dibaca, ini data lama: ${c.error}`), ...D.accounts.filter((a) => D.state.latest[key(a)]?.error).map((a) => `${PF[a.platform][0]} ${a.merk} gagal dibaca: ${D.state.latest[key(a)].error}`)].filter(Boolean);
      if (e) { e.hidden = !msg.length; e.innerHTML = msg.map(esc).join("<br>"); }
      draw(D, sel ? C.filter((c) => c.m === sel) : C, sel);
    };
    box.addEventListener("click", (e) => { const b = e.target.closest("[data-m]"); if (!b || !D) return; sel = b.dataset.m; store.set("ngh-channel", sel); paint(); });
    async function load() {
      clearTimeout(timer);
      try { const r = await fetch("/api/akun"); if (!r.ok) throw 0; const s = await r.text(); D = JSON.parse(s); if (s !== shown || ymd(new Date()) !== load.day) { shown = s; load.day = ymd(new Date()); paint(); } }
      catch (x) { if (x) console.error(x); const w = document.getElementById("when"); if (w) w.textContent = "Server dashboard tidak menjawab"; shown = ""; }
      timer = setTimeout(load, D?.running ? 2000 : 60000);
    }
    load();
    return { load, paint: () => D && paint() };
  }
  Object.assign(P, { bars: '<path d="M18 20V10M12 20V4M6 20v-6"/>', home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>' });
  window.Gaya = { menu, app, selisih, channels: channelsOf, videos, biasa, biaya, ringkas, dolar, cap: capHtml, umur, alasan, esc, nf, PF, pi, img, key, ymd, plus, tgl, store, fluid, seg, side, roll, ic };
})();
