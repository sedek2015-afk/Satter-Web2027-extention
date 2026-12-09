// نافذة إعدادات ستر
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let S, host = "", tabId = null;

const HINTS = [
  [0, "متساهل", "يُخفي فقط ما يتعرف عليه بثقة عالية. قد يفوته بعض الأشخاص البعيدين أو المُدبِرين."],
  [35, "متوازن", "توازن بين الدقة والتغطية. يناسب أغلب المواقع."],
  [60, "صارم", "يُخفي أيضًا أي شخص لا يظهر وجهه أو لا يُعرف جنسه، وأي صورة يتعذّر تحليلها."],
  [85, "صارم جدًا", "أعلى تغطية: يلتقط الأهداف الضعيفة والبعيدة، وقد يُخفي أشياء زائدة."],
];

async function sha256(t) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("satr:" + t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function save() { await chrome.storage.local.set({ satr: S }); renderPreview(); }

function render() {
  $("#enabled").checked = S.enabled;
  $$("[data-t]").forEach((el) => (el.checked = !!S.targets[el.dataset.t]));
  $$("input[name=mode]").forEach((el) => (el.checked = el.value === S.mode));
  $$("#style button").forEach((b) => b.classList.toggle("on", b.dataset.v === S.style));
  $("#solidColor").value = S.solidColor; $("#solidColor").style.display = S.style === "solid" ? "" : "none";
  $("#intensity").value = S.intensity; $("#intensityV").textContent = S.intensity + "%";
  $("#grayscale").checked = S.grayscale;
  $("#strictness").value = S.strictness; renderStrict();
  $("#mImages").checked = S.media.images; $("#mVideos").checked = S.media.videos;
  $("#preBlur").checked = S.preBlur; $("#altReveal").checked = S.altReveal;
  $("#minSize").value = S.minSize; $("#videoFps").value = S.videoFps; $("#fpsV").textContent = S.videoFps + " إطار/ث";
  renderSite(); renderSites();
  $("#pinState").textContent = S.pinHash ? "القفل مفعّل" : "بدون قفل";
  document.body.style.opacity = S.enabled ? 1 : 0.75;
  renderPreview();
}
function renderStrict() {
  const v = +S.strictness; let h = HINTS[0];
  for (const x of HINTS) if (v >= x[0]) h = x;
  $("#strictV").textContent = h[1]; $("#strictHint").textContent = h[2];
}
function siteOff() { return host && S.disabledSites.some((d) => host === d || host.endsWith("." + d)); }
function renderSite() {
  const btn = $("#siteBtn");
  if (!host) { btn.style.display = "none"; return; }
  const off = siteOff();
  btn.classList.toggle("off", off);
  $("#siteTxt").textContent = off ? `معطّل على ${host} — اضغط للتفعيل` : `مفعّل على ${host} — اضغط للتعطيل`;
}
function renderSites() {
  const box = $("#sitesList"); box.textContent = "";
  $("#sitesCount").textContent = S.disabledSites.length ? S.disabledSites.length + " موقع" : "لا يوجد";
  S.disabledSites.forEach((d) => {
    const t = document.createElement("span"); t.className = "site-tag"; t.textContent = d;
    const x = document.createElement("button"); x.textContent = "×"; x.title = "إزالة";
    x.onclick = () => { S.disabledSites = S.disabledSites.filter((y) => y !== d); save(); render(); };
    t.appendChild(x); box.appendChild(t);
  });
}

// ---------- معاينة حيّة للأسلوب
function drawScene(c, w, h) {
  const g = c.createLinearGradient(0, 0, w, h); g.addColorStop(0, "#0ea5e9"); g.addColorStop(1, "#6366f1");
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.fillStyle = "rgba(255,255,255,.25)"; c.beginPath(); c.arc(w * 0.85, h * 0.25, h * 0.14, 0, 7); c.fill();
  c.fillStyle = "#14532d"; c.fillRect(0, h * 0.78, w, h * 0.22);
}
function drawFigure(c, w, h) {
  c.fillStyle = "#f472b6"; c.beginPath(); c.arc(w * 0.38, h * 0.32, h * 0.13, 0, 7); c.fill();
  c.fillStyle = "#be185d"; c.beginPath(); c.ellipse(w * 0.38, h * 0.82, h * 0.26, h * 0.36, 0, Math.PI, 0); c.fill();
  c.fillStyle = "#fbbf24"; c.beginPath(); c.ellipse(w * 0.66, h * 0.72, h * 0.16, h * 0.11, 0, 0, 7); c.fill();
  c.beginPath(); c.arc(w * 0.75, h * 0.6, h * 0.08, 0, 7); c.fill();
}
function renderPreview() {
  const cv = $("#preview"), W = cv.width, H = cv.height, c = cv.getContext("2d");
  c.filter = "none"; c.globalCompositeOperation = "source-over";
  drawScene(c, W, H); drawFigure(c, W, H);
  const m = document.createElement("canvas"); m.width = W; m.height = H; const mc = m.getContext("2d");
  const fx = document.createElement("canvas"); fx.width = W; fx.height = H; const fc = fx.getContext("2d");
  const base = document.createElement("canvas"); base.width = W; base.height = H; const bc = base.getContext("2d");
  drawScene(bc, W, H); drawFigure(bc, W, H);
  if (S.mode === "whole") { mc.fillRect(0, 0, W, H); }
  else if (S.mode === "face") { mc.beginPath(); mc.ellipse(W * 0.38, H * 0.31, H * 0.17, H * 0.19, 0, 0, 7); mc.fill(); }
  else drawFigure(mc, W, H), mc.filter = "blur(2px)", mc.drawImage(m, 0, 0);
  const k = S.intensity / 100, gray = S.grayscale ? " grayscale(1)" : "";
  if (S.style === "solid") { fc.fillStyle = S.solidColor; fc.fillRect(0, 0, W, H); }
  else if (S.style === "pixel") {
    const b = Math.max(3, Math.round(W * (0.012 + 0.05 * k))); const sm = document.createElement("canvas");
    sm.width = Math.ceil(W / b); sm.height = Math.ceil(H / b); sm.getContext("2d").drawImage(base, 0, 0, sm.width, sm.height);
    fc.imageSmoothingEnabled = false; fc.filter = gray.trim() || "none"; fc.drawImage(sm, 0, 0, W, H);
  } else { fc.drawImage(base, 0, 0); fc.filter = `blur(${Math.round(2 + 14 * k)}px)${gray}`; fc.drawImage(base, 0, 0); }
  fc.filter = "none"; fc.globalCompositeOperation = "destination-in"; fc.drawImage(m, 0, 0);
  c.drawImage(fx, 0, 0);
}

// ---------- أحداث
function bind() {
  $("#enabled").onchange = (e) => { S.enabled = e.target.checked; save(); render(); };
  $$("[data-t]").forEach((el) => (el.onchange = () => { S.targets[el.dataset.t] = el.checked; save(); }));
  $$("input[name=mode]").forEach((el) => (el.onchange = () => { S.mode = el.value; save(); }));
  $$("#style button").forEach((b) => (b.onclick = () => { S.style = b.dataset.v; save(); render(); }));
  $("#solidColor").oninput = (e) => { S.solidColor = e.target.value; renderPreview(); };
  $("#solidColor").onchange = () => save();
  $("#intensity").oninput = (e) => { S.intensity = +e.target.value; $("#intensityV").textContent = S.intensity + "%"; renderPreview(); };
  $("#intensity").onchange = () => save();
  $("#grayscale").onchange = (e) => { S.grayscale = e.target.checked; save(); };
  $("#strictness").oninput = (e) => { S.strictness = +e.target.value; renderStrict(); };
  $("#strictness").onchange = () => save();
  $("#mImages").onchange = (e) => { S.media.images = e.target.checked; save(); };
  $("#mVideos").onchange = (e) => { S.media.videos = e.target.checked; save(); };
  $("#preBlur").onchange = (e) => { S.preBlur = e.target.checked; save(); };
  $("#altReveal").onchange = (e) => { S.altReveal = e.target.checked; save(); };
  $("#minSize").onchange = (e) => { S.minSize = Math.max(16, +e.target.value || 80); save(); };
  $("#videoFps").oninput = (e) => { S.videoFps = +e.target.value; $("#fpsV").textContent = S.videoFps + " إطار/ث"; };
  $("#videoFps").onchange = () => save();
  $("#siteBtn").onclick = () => {
    if (siteOff()) S.disabledSites = S.disabledSites.filter((d) => !(host === d || host.endsWith("." + d)));
    else S.disabledSites = [...S.disabledSites, host];
    save(); render();
  };
  $("#pinSet").onclick = async () => {
    const v = $("#pinNew").value.trim(); if (v.length < 4) { $("#pinState").textContent = "الرمز 4 خانات على الأقل"; return; }
    S.pinHash = await sha256(v); $("#pinNew").value = ""; save(); render();
  };
  $("#pinClear").onclick = () => { S.pinHash = ""; save(); render(); };
  $("#modelsBtn").onclick = () => chrome.runtime.openOptionsPage();
  $("#reset").onclick = () => { const pin = S.pinHash; S = satrMerge(SATR_DEFAULTS, { pinHash: pin }); save(); render(); };
}

async function status() {
  try { await chrome.runtime.sendMessage({ type: "ensureEngine" }); } catch (_) {}
  try {
    const r = await chrome.runtime.sendMessage({ target: "engine", type: "status" });
    const el = $("#backend");
    if (r && r.backend) { el.textContent = (r.backend.startsWith("WebGPU") ? "⚡ " : "🐢 ") + r.backend; el.className = "chip " + (r.backend.startsWith("WebGPU") ? "gpu" : "cpu"); }
  } catch (_) {}
  if (tabId != null) {
    const upd = async () => { try { const r = await chrome.runtime.sendMessage({ type: "getStat", tabId }); $("#count").textContent = r.n; } catch (_) {} };
    upd(); setInterval(upd, 1000);
  }
}

(async () => {
  S = await satrLoad();
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) { tabId = tab.id; const u = new URL(tab.url); if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/^www\./, ""); }
  } catch (_) {}
  bind(); render(); status();
  if (S.pinHash) {
    $("#lock").hidden = false; $("#app").inert = true; $("#pinIn").focus();
    const tryUnlock = async () => {
      if ((await sha256($("#pinIn").value)) === S.pinHash) { $("#lock").hidden = true; $("#app").inert = false; }
      else { $("#pinErr").hidden = false; $("#pinIn").select(); }
    };
    $("#unlock").onclick = tryUnlock; $("#pinIn").onkeydown = (e) => e.key === "Enter" && tryUnlock();
  }
})();
