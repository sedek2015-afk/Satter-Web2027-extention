// صفحة تحديد الوجوه للتدريب
import { putSample } from "./modeldb.mjs";

const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search);
const key = q.get("k");
let items = [], idx = 0, faces = [], labels = [], current = null;

async function engine(msg) {
  try { await chrome.runtime.sendMessage({ type: "ensureEngine" }); } catch (_) {}
  for (let i = 0; i < 8; i++) {
    try { const r = await chrome.runtime.sendMessage({ target: "engine", ...msg }); if (r) return r; } catch (_) {}
    await new Promise((r) => setTimeout(r, 300 * (i + 1)));
  }
  return { ok: false, error: "المحرك غير متاح" };
}
const say = (t, cls = "") => { $("#msg").innerHTML = t ? `<div class="msg ${cls}">${t}</div>` : ""; };

async function show() {
  $("#faces").textContent = ""; $("#stage").textContent = ""; say("");
  if (idx >= items.length) {
    say(`تم. <a href="models.html#data">افتح بيانات التدريب ←</a>`, "ok");
    $("#save").disabled = $("#skip").disabled = true;
    if (q.get("back") === "models") setTimeout(() => (location.href = "models.html#data"), 900);
    return;
  }
  $("#pos").textContent = items.length > 1 ? `${idx + 1} / ${items.length}` : "";
  current = items[idx];
  if (!current.ok) { say("تعذّر التقاط هذه الصورة: " + (current.error || ""), "err"); return; }
  say("جارٍ اكتشاف الوجوه…");
  const s = await satrLoad();
  const r = await engine({ type: "faces", src: current.url ? { url: current.url } : { dataUrl: current.dataUrl }, models: s.models });
  if (!r.ok) { say("فشل التحليل: " + (r.error || ""), "err"); return; }
  faces = r.faces; labels = faces.map((f) => (f.pFemale >= 0.5 ? "woman" : "man"));
  say(faces.length ? "" : "لم يُكتشف أي وجه في هذه الصورة.", faces.length ? "" : "err");
  const img = document.createElement("img"); img.src = current.url || current.dataUrl;
  $("#stage").append(img);
  img.onload = () => draw(r.w, r.h);
  renderFaces();
}
function draw(w, h) {
  const st = $("#stage"); st.querySelectorAll(".fbox").forEach((x) => x.remove());
  const img = st.querySelector("img"); const k = img.clientWidth / w;
  faces.forEach((f, i) => {
    const [x1, y1, x2, y2] = f.box; const b = document.createElement("div");
    b.className = "fbox " + labels[i];
    Object.assign(b.style, { left: x1 * k + "px", top: y1 * k + "px", width: (x2 - x1) * k + "px", height: (y2 - y1) * k + "px" });
    b.innerHTML = `<span>${i + 1}</span>`; b.onclick = () => { labels[i] = labels[i] === "woman" ? "man" : labels[i] === "man" ? "skip" : "woman"; renderFaces(); draw(w, h); };
    st.append(b);
  });
  window.onresize = () => draw(w, h);
}
function renderFaces() {
  const box = $("#faces"); box.textContent = "";
  faces.forEach((f, i) => {
    const d = document.createElement("div"); d.className = "face";
    const unsure = Math.abs(f.pFemale - 0.5) < 0.3;
    d.innerHTML = `<img src="${f.crop}"><div><b>وجه ${i + 1}</b> <span class="muted">امرأة ${(f.pFemale * 100).toFixed(0)}%</span>${unsure ? ' <span class="badge">غير متأكد</span>' : ""}
      <div class="seg"><button data-l="woman" class="woman">👩 امرأة</button><button data-l="man" class="man">👨 رجل</button><button data-l="skip" class="skip">تجاهل</button></div></div>`;
    d.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("on", b.dataset.l === labels[i]);
      b.onclick = () => { labels[i] = b.dataset.l; renderFaces(); redraw(); };
    });
    box.append(d);
  });
}
function redraw() { const im = $("#stage img"); if (im && im.complete) { const fb = $("#stage").querySelectorAll(".fbox"); fb.forEach((b, i) => { b.className = "fbox " + labels[i]; }); } }

$("#allW").onclick = () => { labels = labels.map(() => "woman"); renderFaces(); redraw(); };
$("#allM").onclick = () => { labels = labels.map(() => "man"); renderFaces(); redraw(); };
$("#skip").onclick = () => { idx++; show(); };
$("#save").onclick = async () => {
  let n = 0;
  for (let i = 0; i < faces.length; i++) {
    if (labels[i] === "skip") continue;
    await putSample({ id: crypto.randomUUID(), label: labels[i], crop: faces[i].crop, pFemale: faces[i].pFemale,
                      corrected: (faces[i].pFemale >= 0.5 ? "woman" : "man") !== labels[i], source: current.source || "", created: Date.now() });
    n++;
  }
  say(`حُفظ ${n} وجه.`, "ok"); idx++; setTimeout(show, 500);
};

(async () => {
  const got = key ? await chrome.storage.session.get(key) : {};
  items = got[key] || [];
  if (key) chrome.storage.session.remove(key);
  if (!items.length) { say("لا توجد صورة. استخدم زر الفأرة الأيمن على صورة أو فيديو ← «ستر: أضف إلى بيانات التدريب».", "err"); return; }
  show();
})();
