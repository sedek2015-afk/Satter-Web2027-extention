// ستر — سكربت المحتوى: يكتشف الصور والفيديو في الصفحة ويرسلها للمحرك
(() => {
  if (window.__satr) return; window.__satr = true;
  const root = document.documentElement;
  let S = null, skey = "", active = false, gen = 0;
  const state = new WeakMap();           // img -> {orig, origSrcset, sources, out, revealed}
  const tracked = new Set();             // عناصر عُدّلت (لإعادتها عند تغيير الإعدادات)
  const videos = new Map();              // video -> VideoGuard
  const queue = []; let running = 0; const MAXC = 2;

  // ---------------------------------------------------------- messaging
  async function engine(msg) {
    msg.target = "engine";
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const r = await chrome.runtime.sendMessage(msg);
        if (r) return r;
      } catch (_) {}
      try { await chrome.runtime.sendMessage({ type: "ensureEngine" }); } catch (_) { return { ok: false }; }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));   // المحرك ما زال يُحمَّل
    }
    return { ok: false, error: "engine unavailable" };
  }
  const stat = (n) => { try { chrome.runtime.sendMessage({ type: "stat", n }); } catch (_) {} };

  // ---------------------------------------------------------- settings
  function siteDisabled(s) { const h = location.hostname; return s.disabledSites.some((d) => h === d || h.endsWith("." + d)); }
  function anyTarget(s) { return Object.values(s.targets).some(Boolean); }
  function wholeCss(s) {
    const k = s.intensity / 100;
    if (s.style === "solid") return "brightness(0)";
    return `blur(${Math.round(10 + 30 * k)}px)${s.grayscale ? " grayscale(1)" : ""}`;
  }
  async function applySettings() {
    S = await satrLoad();
    active = S.enabled && !siteDisabled(S) && anyTarget(S);
    skey = JSON.stringify([S.targets, S.mode, S.style, S.intensity, S.grayscale, S.solidColor, S.strictness, S.models]);
    gen++;
    restoreAll();
    root.toggleAttribute("data-satr-off", !active);
    root.toggleAttribute("data-satr-nopre", !S.preBlur);
    root.toggleAttribute("data-satr-v", !!S.media.videos);
    root.style.setProperty("--satr-whole", wholeCss(S));
    try { chrome.runtime.sendMessage({ type: "stat", reset: true }); } catch (_) {}
    if (active) { await engine({ type: "status" }); scanAll(); }
  }

  // ---------------------------------------------------------- restore
  function restoreImg(img) {
    const st = state.get(img);
    if (st && st.out) {
      if (st.sources) st.sources.forEach(([el, v]) => el.setAttribute("srcset", v));
      if (st.origSrcset) img.setAttribute("srcset", st.origSrcset);
      img.setAttribute("src", st.orig);
      if (st.blob) URL.revokeObjectURL(st.blob);
    }
    state.delete(img);
    img.removeAttribute("data-satr-ok"); img.removeAttribute("data-satr-whole"); img.removeAttribute("data-satr-reveal");
  }
  function restoreAll() {
    tracked.forEach((el) => { if (el.tagName === "IMG") restoreImg(el); });
    tracked.clear();
    document.querySelectorAll("img[data-satr-ok],video[data-satr-ok]").forEach((el) => {
      el.removeAttribute("data-satr-ok"); el.removeAttribute("data-satr-whole");
    });
    videos.forEach((g) => g.destroy()); videos.clear();
    queue.length = 0;
  }

  // ---------------------------------------------------------- images
  const ok = (el) => el.setAttribute("data-satr-ok", "");
  function enqueue(img) {
    if (!active) return;
    if (!S.media.images) return ok(img);
    if (queue.includes(img)) return;
    queue.push(img); pump();
  }
  function pump() {
    while (running < MAXC && queue.length) {
      const img = queue.shift(); running++;
      processImg(img, gen).finally(() => { running--; pump(); });
    }
  }
  function dataUrlFromElement(img) {
    try {
      const c = document.createElement("canvas");
      const sc = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.92);
    } catch (_) { return null; }
  }
  async function processImg(img, g) {
    if (!img.isConnected) return;
    if (!img.complete || !img.naturalWidth) {
      img.addEventListener("load", () => enqueue(img), { once: true });
      img.addEventListener("error", () => ok(img), { once: true });
      return;
    }
    const src = img.currentSrc || img.src;
    const st0 = state.get(img);
    if (st0 && st0.out && src === st0.out) return;           // ناتجنا نحن
    if (!src || /\.svg(\?|#|$)/i.test(src) || src.startsWith("data:image/svg")) return ok(img);
    if (img.naturalWidth < S.minSize || img.naturalHeight < S.minSize) return ok(img);
    const r0 = img.getBoundingClientRect();
    if (r0.width && r0.height && (r0.width < S.minSize / 2 || r0.height < S.minSize / 2)) return ok(img);

    let payload = /^https?:/i.test(src) ? { url: src } : null;
    if (!payload) { const d = dataUrlFromElement(img); if (!d) return ok(img); payload = { dataUrl: d }; }
    let r = await engine({ type: "process", kind: "image", src: payload, settings: S, skey });
    if ((!r || !r.ok) && payload.url) {                      // جرّب عبر canvas (صور CORS)
      const d = dataUrlFromElement(img);
      if (d) r = await engine({ type: "process", kind: "image", src: { dataUrl: d }, settings: S, skey });
    }
    if (g !== gen || !img.isConnected) return;
    if ((img.currentSrc || img.src) !== src) return;          // تغيّر المصدر أثناء التحليل
    if (!r || !r.ok) {                                        // تعذّر التحليل
      if (S.strictness >= 60) { img.setAttribute("data-satr-whole", ""); tracked.add(img); stat(1); }
      return ok(img);
    }
    if (r.action === "whole") { img.setAttribute("data-satr-whole", ""); tracked.add(img); stat(1); }
    else if (r.action === "replace") {
      const blob = await (await fetch(r.dataUrl)).blob();
      const out = URL.createObjectURL(blob);
      const st = { orig: img.getAttribute("src") || src, origSrcset: img.getAttribute("srcset"), sources: null, out, blob: out };
      const pic = img.parentElement && img.parentElement.tagName === "PICTURE" ? img.parentElement : null;
      if (pic) st.sources = [...pic.querySelectorAll("source[srcset]")].map((s) => [s, s.getAttribute("srcset")]);
      state.set(img, st); tracked.add(img);
      if (st.sources) st.sources.forEach(([s]) => s.removeAttribute("srcset"));
      if (st.origSrcset) img.removeAttribute("srcset");
      img.setAttribute("src", out);
      stat(1);
    }
    ok(img);
  }

  // ---------------------------------------------------------- videos
  // ---------------------------------------------------------- video guard
  // بصمة صغيرة للإطار (24×14 رمادي) لاكتشاف تغيّر المشهد أو الحركة الكبيرة
  const SIG_W = 24, SIG_H = 14;
  let vidSeq = 0;
  class VideoGuard {
    constructor(v) {
      this.v = v; this.id = ++vidSeq;
      this.mask = null; this.maskSig = null;   // القناع وبصمة الإطار الذي حُسب منه
      this.stale = true;                        // لا يوجد قناع صالح للإطار المعروض
      this.wholeUntil = 0; this.dead = false; this.revealed = false;
      this.lastT = -1; this.lagMs = 0; this.counted = false;
      this.ov = document.createElement("canvas"); this.ov.className = "satr-overlay";
      this.tmp = document.createElement("canvas"); this.grab = document.createElement("canvas");
      this.sigC = document.createElement("canvas"); this.sigC.width = SIG_W; this.sigC.height = SIG_H;
      this.sigX = this.sigC.getContext("2d", { willReadFrequently: true });
      this.mount();
      this.raf = requestAnimationFrame(() => this.draw());
      this.onFs = () => this.mount(); document.addEventListener("fullscreenchange", this.onFs);
      // أي قفزة/إيقاف/مصدر جديد ⇒ حلّل فورًا
      this.onEv = (e) => {
        if (e.type === "emptied" || e.type === "loadstart") { this.mask = null; this.maskSig = null; this.stale = true; this.counted = false; v.removeAttribute("data-satr-ok"); }
        if (e.type === "seeking") this.stale = true;
        this.wake();
      };
      ["seeking", "seeked", "pause", "play", "emptied", "loadstart", "loadeddata"].forEach((t) => v.addEventListener(t, this.onEv));
      this.loop();
    }
    wake() { if (this._wake) { const w = this._wake; this._wake = null; w(); } }
    sleep(ms) { return new Promise((res) => { this._wake = res; setTimeout(() => { if (this._wake === res) { this._wake = null; res(); } }, ms); }); }
    mount() {
      const fs = document.fullscreenElement;
      const host = fs && fs.contains(this.v) ? fs : (document.body || root);
      if (this.ov.parentNode !== host) host.appendChild(this.ov);
    }
    destroy() {
      this.dead = true; cancelAnimationFrame(this.raf); this.ov.remove(); this.wake();
      document.removeEventListener("fullscreenchange", this.onFs);
      ["seeking", "seeked", "pause", "play", "emptied", "loadstart", "loadeddata"].forEach((t) => this.v.removeEventListener(t, this.onEv));
      this.v.removeAttribute("data-satr-whole");
    }
    signature() {
      try { this.sigX.drawImage(this.v, 0, 0, SIG_W, SIG_H); } catch (_) { return null; }
      const d = this.sigX.getImageData(0, 0, SIG_W, SIG_H).data, out = new Uint8Array(SIG_W * SIG_H);
      for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
      return out;
    }
    static diff(a, b) {
      if (!a || !b) return 255; let s = 0;
      for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
      return s / a.length;
    }
    async loop() {
      const g = gen;
      while (!this.dead && g === gen) {
        const v = this.v;
        if (!v.isConnected) { this.destroy(); videos.delete(v); return; }
        const visible = v.readyState >= 2 && v.videoWidth && v.getBoundingClientRect().width > 40;
        const moved = v.currentTime !== this.lastT;           // يعمل أيضًا عند الإيقاف بعد القفز
        if (!visible || (!moved && !this.stale)) { await this.sleep(visible ? 250 : 400); continue; }
        const sig = this.signature();
        const frame = this.capture();
        if (frame === null || sig === null) {                 // فيديو محمي cross-origin
          if (S.strictness >= 60) { v.setAttribute("data-satr-whole", ""); tracked.add(v); }
          ok(v); return;
        }
        const t = v.currentTime;
        const r = await engine({ type: "process", kind: "frame", vid: this.id, src: { dataUrl: frame }, settings: S, skey });
        if (this.dead || g !== gen) return;
        if (!r || r.dropped) continue;
        this.lastT = t;
        if (r.ok) {
          this.lagMs = r.ms || 0;                              // زمن المعالجة فقط (بدون الانتظار في الطابور)
          if (r.action === "whole" || (r.hits && this.lagMs > (S.lagWholeMs || 700))) this.wholeUntil = performance.now() + Math.max(1200, this.lagMs * 2);
          if (r.action === "mask") {
            const im = new Image(); im.src = r.mask; await im.decode().catch(() => {});
            this.mask = im;
          } else this.mask = null;
          this.maskSig = sig; this.stale = false;
          if (r.hits && !this.counted) { this.counted = true; stat(1); }
        }
        ok(v);
        const period = 1000 / Math.max(1, S.videoFps);
        await this.sleep(v.paused ? 250 : Math.max(10, period - (r.ms || 0)));
      }
    }
    capture() {
      const v = this.v, sc = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
      const c = this.grab; c.width = Math.round(v.videoWidth * sc); c.height = Math.round(v.videoHeight * sc);
      try { c.getContext("2d").drawImage(v, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.8); }
      catch (_) { return null; }
    }
    contentBox(r) {                                           // يحترم object-fit
      const v = this.v, va = v.videoWidth / v.videoHeight, ra = r.width / r.height;
      const fit = getComputedStyle(v).objectFit;
      if (fit === "fill" || Math.abs(va - ra) < 0.01) return [0, 0, r.width, r.height];
      if (fit === "cover" ? va < ra : va > ra) { const h = r.width / va; return [0, (r.height - h) / 2, r.width, h]; }
      const w = r.height * va; return [(r.width - w) / 2, 0, w, r.height];
    }
    draw() {
      if (this.dead) return;
      this.raf = requestAnimationFrame(() => this.draw());
      const v = this.v, ov = this.ov;
      // فحص صلاحية القناع: هل تغيّر المشهد منذ حُسب؟ (قطع لقطة / حركة كبيرة)
      const now = performance.now();
      if (!this.stale && this.maskSig && now - (this._lastSig || 0) > 90) {
        this._lastSig = now;
        const d = VideoGuard.diff(this.signature(), this.maskSig);
        if (d > 22) { this.stale = true; this.wake(); }       // مشهد جديد ⇒ أعد التحليل فورًا
      }
      // أثناء انتظار تحليل مشهد جديد: غطِّ الإطار كاملًا (آمن) إذا كان الهدف موجودًا قبل قليل أو الوضع صارم
      const holdWhole = this.stale && (this.mask || this.wholeUntil > now - 3000 || S.strictness >= 60);
      const whole = active && !this.revealed && (now < this.wholeUntil || holdWhole);
      if (whole !== v.hasAttribute("data-satr-whole")) { v.toggleAttribute("data-satr-whole", whole); if (whole) tracked.add(v); }
      if (!active || this.revealed || whole || this.stale || !this.mask || !v.videoWidth) { ov.style.display = "none"; return; }
      const r = v.getBoundingClientRect();
      if (r.width < 2 || r.bottom < 0 || r.top > innerHeight) { ov.style.display = "none"; return; }
      this.mount();
      // نقصّ الطبقة على الجزء الظاهر من مشغّل الفيديو (YouTube يقصّ الفيديو داخل حاوية)
      let clip = r; const box = v.closest(".html5-video-player, [data-satr-clip]") || v.parentElement;
      if (box) { const b = box.getBoundingClientRect(); clip = { left: Math.max(r.left, b.left), top: Math.max(r.top, b.top), right: Math.min(r.right, b.right), bottom: Math.min(r.bottom, b.bottom) }; }
      const cw = clip.right - clip.left, ch = clip.bottom - clip.top;
      if (cw < 2 || ch < 2) { ov.style.display = "none"; return; }
      const dpr = Math.min(devicePixelRatio || 1, 2), sc = Math.min(dpr, 1600 / cw);
      const W = Math.round(cw * sc), H = Math.round(ch * sc);
      if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; this.tmp.width = W; this.tmp.height = H; }
      Object.assign(ov.style, { display: "block", left: clip.left + "px", top: clip.top + "px", width: cw + "px", height: ch + "px" });
      const [cx, cy, cbw, cbh] = this.contentBox(r);
      const bx = (r.left + cx - clip.left) * sc, by = (r.top + cy - clip.top) * sc, bw = cbw * sc, bh = cbh * sc;
      const t = this.tmp.getContext("2d"), k = S.intensity / 100;
      t.globalCompositeOperation = "source-over"; t.clearRect(0, 0, W, H); t.filter = "none";
      if (S.style === "solid") { t.fillStyle = S.solidColor; t.fillRect(bx, by, bw, bh); }
      else if (S.style === "pixel") {
        const b = Math.max(4, Math.round(Math.max(bw, bh) * (0.012 + 0.05 * k)));
        const sm = this.small || (this.small = document.createElement("canvas"));
        sm.width = Math.max(1, Math.round(bw / b)); sm.height = Math.max(1, Math.round(bh / b));
        sm.getContext("2d").drawImage(v, 0, 0, sm.width, sm.height);
        t.imageSmoothingEnabled = false; if (S.grayscale) t.filter = "grayscale(1)";
        t.drawImage(sm, bx, by, bw, bh); t.filter = "none"; t.imageSmoothingEnabled = true;
      } else {
        t.drawImage(v, bx, by, bw, bh);
        t.filter = `blur(${Math.max(2, Math.round(Math.max(bw, bh) * (0.008 + 0.045 * k)))}px)${S.grayscale ? " grayscale(1)" : ""}`;
        t.drawImage(v, bx, by, bw, bh); t.filter = "none";
      }
      t.globalCompositeOperation = "destination-in"; t.drawImage(this.mask, bx, by, bw, bh);
      const o = ov.getContext("2d"); o.clearRect(0, 0, W, H); o.drawImage(this.tmp, 0, 0);
    }
  }
  function watchVideo(v) {
    if (!active) return;
    if (!S.media.videos) return ok(v);
    if (!videos.has(v)) videos.set(v, new VideoGuard(v));
  }

  // ---------------------------------------------------------- scanning
  const io = new IntersectionObserver((ents) => {
    for (const e of ents) if (e.isIntersecting) { io.unobserve(e.target); enqueue(e.target); }
  }, { rootMargin: "800px 0px" });
  function handle(el) {
    if (!active) return;
    if (el.tagName === "IMG") { if (!el.hasAttribute("data-satr-ok")) io.observe(el); }
    else if (el.tagName === "VIDEO") watchVideo(el);
  }
  function scanAll() { document.querySelectorAll("img,video").forEach(handle); }

  new MutationObserver((muts) => {
    if (!active) return;
    for (const m of muts) {
      if (m.type === "attributes") {
        const el = m.target;
        if (el.tagName === "IMG") {
          const st = state.get(el), now = el.getAttribute("src");
          if (st && st.out === now) continue;                // تغيير قمنا به
          if (st) { state.delete(el); tracked.delete(el); }
          el.removeAttribute("data-satr-ok"); el.removeAttribute("data-satr-whole");
          io.unobserve(el); io.observe(el);
        }
        continue;
      }
      m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.tagName === "IMG" || n.tagName === "VIDEO") handle(n);
        else if (n.querySelectorAll) n.querySelectorAll("img,video").forEach(handle);
      });
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset"] });

  // ---------------------------------------------------------- Alt + click reveal
  document.addEventListener("click", (e) => {
    if (!active || !S.altReveal || !e.altKey) return;
    const el = e.target.closest ? e.target : null; if (!el) return;
    let target = el.tagName === "IMG" || el.tagName === "VIDEO" ? el : null;
    if (!target) {                                            // النقر على طبقة فوق الفيديو
      for (const [v] of videos) { const r = v.getBoundingClientRect(); if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) target = v; }
    }
    if (!target) return;
    e.preventDefault(); e.stopPropagation();
    if (target.tagName === "VIDEO") { const g = videos.get(target); if (g) g.revealed = !g.revealed; target.toggleAttribute("data-satr-reveal"); return; }
    const st = state.get(target);
    if (st && st.blob) {
      st.revealed = !st.revealed;
      st.out = st.revealed ? st.orig : st.blob;
      target.setAttribute("src", st.out);
    } else target.toggleAttribute("data-satr-reveal");
  }, true);

  // ---------------------------------------------------------- right-click → training data
  let lastCtx = null;
  document.addEventListener("contextmenu", (e) => { lastCtx = e.target; }, true);
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (!msg || msg.type !== "satterCapture") return;
    let el = lastCtx;
    if (el && el.tagName !== "VIDEO" && el.tagName !== "IMG") {
      // the click may land on an overlay above the video
      const vids = [...videos.keys()];
      el = vids.find((v) => { const r = v.getBoundingClientRect(), c = lastCtx.getBoundingClientRect(); return c.left >= r.left - 2 && c.top >= r.top - 2 && c.right <= r.right + 2 && c.bottom <= r.bottom + 2; }) || el;
    }
    try {
      if (el && el.tagName === "VIDEO") {
        const c = document.createElement("canvas"); const sc = Math.min(1, 1600 / Math.max(el.videoWidth, el.videoHeight));
        c.width = Math.round(el.videoWidth * sc); c.height = Math.round(el.videoHeight * sc);
        c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
        reply({ ok: true, dataUrl: c.toDataURL("image/jpeg", 0.92), source: location.href + " @" + el.currentTime.toFixed(1) + "s" });
      } else if (el && el.tagName === "IMG") {
        const st = state.get(el);
        const url = (st && st.orig) || el.currentSrc || el.src;
        if (/^https?:/i.test(url)) reply({ ok: true, url, source: url });
        else { const d = dataUrlFromElement(el); reply(d ? { ok: true, dataUrl: d, source: location.href } : { ok: false, error: "تعذّر قراءة الصورة" }); }
      } else reply({ ok: false, error: "لم يُحدَّد عنصر صورة أو فيديو" });
    } catch (e) { reply({ ok: false, error: "الفيديو محمي (cross-origin) ولا يمكن التقاط إطاره" }); }
  });

  chrome.storage.onChanged.addListener((ch) => { if (ch.satr) applySettings(); });
  applySettings();
})();
