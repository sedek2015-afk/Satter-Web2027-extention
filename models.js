// صفحة النماذج والتدريب
import { SLOTS, CATALOG, DEFAULT_MODELS, putModel, getModel, deleteModel, listModels,
         listSamples, putSample, deleteSample, clearSamples, onnxMetadata, makeZip } from "./modeldb.mjs";

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mb = (n) => (n / 1e6).toFixed(1) + " MB";

async function engine(msg) {
  try { await chrome.runtime.sendMessage({ type: "ensureEngine" }); } catch (_) {}
  for (let i = 0; i < 6; i++) {
    try { const r = await chrome.runtime.sendMessage({ target: "engine", ...msg }); if (r) return r; } catch (_) {}
    await new Promise((r) => setTimeout(r, 300 * (i + 1)));
  }
  return { ok: false, error: "المحرك غير متاح" };
}
async function settings() { return await satrLoad(); }
async function saveModels(models) {
  const s = await settings(); s.models = { ...DEFAULT_MODELS, ...s.models, ...models };
  await chrome.storage.local.set({ satr: s });
}

// ------------------------------------------------------------------ tabs
document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === "tab-" + b.dataset.tab));
  history.replaceState(null, "", "#" + b.dataset.tab);
});
const openHash = () => { if (location.hash) document.querySelector(`.tabs button[data-tab="${location.hash.slice(1)}"]`)?.click(); };
openHash(); addEventListener("hashchange", openHash);

// ------------------------------------------------------------------ models
const downloading = {};
async function renderSlots() {
  const s = await settings(); const cur = { ...DEFAULT_MODELS, ...(s.models || {}) };
  const stored = await listModels(); const have = new Set(stored.map((m) => m.id));
  const box = $("#slots"); box.textContent = "";
  for (const [slot, info] of Object.entries(SLOTS)) {
    const card = document.createElement("div"); card.className = "card";
    card.innerHTML = `<h2>${esc(info.title)} <span class="badge">${slot}</span></h2><div class="hint">${esc(info.hint)}</div>`;
    const opts = [
      ...CATALOG.filter((c) => c.slot === slot).map((c) => ({ ...c, kind: c.file ? "builtin" : "extra", available: !!c.file || have.has(c.id) })),
      ...stored.filter((m) => m.slot === slot && m.id.startsWith("user:")).map((m) => ({ ...m, kind: "user", available: true })),
    ];
    for (const o of opts) {
      const row = document.createElement("div"); row.className = "opt" + (cur[slot] === o.id ? " sel" : "");
      const meta = o.meta || {};
      const val = meta.validation ? ` · دقة الاختبار: ${(meta.validation.acc_before * 100).toFixed(0)}% ← <b>${(meta.validation.acc_after * 100).toFixed(0)}%</b> (${meta.validation.n} وجه${meta.validation.held_out ? "" : "، على بيانات التدريب"})` : "";
      const samples = meta.samples ? ` · دُرّب على ${meta.samples.woman} امرأة و${meta.samples.man} رجل` : "";
      const badge = o.kind === "builtin" ? `<span class="badge ok">مضمّن</span>` : o.kind === "user" ? `<span class="badge user">مستورد</span>` :
                    o.available ? `<span class="badge ok">منزّل</span>` : `<span class="badge">غير منزّل · ${mb(o.size)}</span>`;
      row.innerHTML = `<input type="radio" name="m-${slot}" ${cur[slot] === o.id ? "checked" : ""} ${o.available ? "" : "disabled"}>
        <div class="grow"><div class="nm">${esc(o.name)} ${badge}</div>
        <div class="meta">${esc(o.note || (o.created ? "أُضيف " + new Date(o.created).toLocaleString("ar") : ""))}${o.size ? " · " + mb(o.size) : ""}${samples}${val}</div></div>`;
      const radio = row.querySelector("input");
      radio.onchange = async () => { await saveModels({ [slot]: o.id }); renderSlots(); };
      if (o.kind === "extra" && !o.available) {
        const b = document.createElement("button"); b.className = "btn"; b.textContent = "⬇️ تنزيل";
        const pr = document.createElement("progress"); pr.max = 1; pr.value = 0; pr.hidden = true;
        b.onclick = () => download(o, b, pr);
        if (downloading[o.id]) { b.disabled = true; pr.hidden = false; }
        row.append(pr, b);
      }
      if (o.kind === "extra" && o.available) {
        const b = document.createElement("button"); b.className = "btn danger"; b.textContent = "حذف التنزيل";
        b.onclick = async () => { if (cur[slot] === o.id) await saveModels({ [slot]: DEFAULT_MODELS[slot] }); await engine({ type: "dropModel", id: o.id }); await deleteModel(o.id); renderSlots(); };
        row.append(b);
      }
      if (o.kind === "user") {
        const b = document.createElement("button"); b.className = "btn danger"; b.textContent = "حذف";
        b.onclick = async () => {
          if (!confirm(`حذف النموذج «${o.name}»؟`)) return;
          if (cur[slot] === o.id) await saveModels({ [slot]: DEFAULT_MODELS[slot] });
          await engine({ type: "dropModel", id: o.id }); await deleteModel(o.id); renderSlots();
        };
        row.append(b);
      }
      card.append(row);
    }
    box.append(card);
  }
}

async function download(o, btn, pr) {
  downloading[o.id] = true; btn.disabled = true; pr.hidden = false;
  try {
    const r = await fetch(o.url);
    if (!r.ok) throw new Error("HTTP " + r.status);
    const total = +r.headers.get("content-length") || o.size; const reader = r.body.getReader(); const parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; pr.value = got / total; }
    const bytes = await new Blob(parts).arrayBuffer();
    await putModel({ id: o.id, slot: o.slot, name: o.name, size: bytes.byteLength, created: Date.now(), bytes });
    const v = await engine({ type: "validateModel", id: o.id, slot: o.slot });
    if (!v.ok) { await deleteModel(o.id); throw new Error(v.error); }
  } catch (e) { alert("فشل التنزيل: " + (e.message || e)); }
  delete downloading[o.id];
  renderSlots();
}

$("#impFile").onchange = async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  const msg = $("#impMsg"); msg.innerHTML = `<div class="msg">جارٍ فحص ${esc(f.name)}…</div>`;
  const bytes = await f.arrayBuffer();
  const meta = onnxMetadata(bytes).satter;
  let slot = $("#impSlot").value;
  if (slot === "auto") slot = (meta && meta.slot) || "gender";
  const id = "user:" + crypto.randomUUID();
  await putModel({ id, slot, name: (meta && meta.name) || f.name.replace(/\.onnx$/i, ""), size: bytes.byteLength, created: Date.now(), meta, bytes });
  const v = await engine({ type: "validateModel", id, slot });
  if (!v.ok) {
    await deleteModel(id);
    msg.innerHTML = `<div class="msg err">لم يُقبل النموذج: ${esc(v.error || "خطأ")}</div>`; return;
  }
  msg.innerHTML = `<div class="msg ok">تم استيراد «${esc((meta && meta.name) || f.name)}» إلى خانة «${esc(SLOTS[slot].title)}». اختره من القائمة أدناه.</div>`;
  renderSlots();
};

// ------------------------------------------------------------------ training data
async function renderData() {
  const all = (await listSamples()).sort((a, b) => b.created - a.created);
  const w = all.filter((x) => x.label === "woman").length, m = all.length - w;
  $("#nWomen").textContent = w; $("#nMen").textContent = m; $("#dataCount").textContent = all.length;
  const g = $("#grid"); g.textContent = "";
  for (const x of all) {
    const d = document.createElement("div"); d.className = "sample " + x.label; d.title = x.source || "";
    d.innerHTML = `<img src="${x.crop}"><div class="lb">${x.label === "woman" ? "امرأة" : "رجل"}</div><button class="x" title="حذف">×</button>`;
    d.onclick = async (e) => {
      if (e.target.classList.contains("x")) { await deleteSample(x.id); renderData(); return; }
      x.label = x.label === "woman" ? "man" : "woman"; await putSample(x); renderData();
    };
    g.append(d);
  }
}
$("#clearAll").onclick = async () => { if (confirm("حذف كل بيانات التدريب؟")) { await clearSamples(); renderData(); } };
$("#exportZip").onclick = async () => {
  const all = await listSamples();
  if (!all.length) { alert("لا توجد بيانات بعد."); return; }
  const files = [];
  for (const x of all) {
    const bin = Uint8Array.from(atob(x.crop.split(",")[1]), (c) => c.charCodeAt(0));
    files.push({ name: `satter-dataset/faces/${x.label}/${x.id}.png`, data: bin });
  }
  const meta = all.map(({ crop, ...r }) => r);
  files.push({ name: "satter-dataset/samples.json", data: new TextEncoder().encode(JSON.stringify(meta, null, 1)) });
  files.push({ name: "satter-dataset/README.txt", data: new TextEncoder().encode(
    "Satter training data — aligned 96x96 face crops.\nTrain:  python trainer/satter_train.py satter-dataset --out my_gender.onnx\n") });
  const a = document.createElement("a"); a.href = URL.createObjectURL(makeZip(files));
  a.download = `satter-dataset-${new Date().toISOString().slice(0, 10)}.zip`; a.click();
};
$("#addFiles").onchange = async (ev) => {
  const items = [];
  for (const f of ev.target.files) items.push({ ok: true, dataUrl: await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }), source: f.name });
  ev.target.value = ""; if (!items.length) return;
  const key = "label_" + Date.now(); await chrome.storage.session.set({ [key]: items });
  location.href = "label.html?k=" + key + "&back=models";
};

// ------------------------------------------------------------------ init
engine({ type: "status" }).then((r) => { if (r && r.backend) $("#backend").textContent = (r.backend.startsWith("WebGPU") ? "⚡ " : "🐢 ") + r.backend; });
chrome.storage.onChanged.addListener((ch) => { if (ch.satr) renderSlots(); });
renderSlots(); renderData();
// faces are saved from the label page (another tab): refresh when this page is shown again
addEventListener("focus", () => renderData());
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderData(); });
document.querySelector('.tabs button[data-tab="data"]').addEventListener("click", () => renderData());
