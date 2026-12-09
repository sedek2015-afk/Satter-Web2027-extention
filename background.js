// خلفية ستر: تشغيل المحرك، العدّاد على الأيقونة، اختصار لوحة المفاتيح
if (typeof importScripts === "function") importScripts("defaults.js");

const HAS_OFFSCREEN = !!(chrome.offscreen && chrome.offscreen.createDocument);
let creating = null;

async function ensureEngine() {
  if (!HAS_OFFSCREEN) return true;                       // Firefox: المحرك داخل صفحة الخلفية نفسها
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (ctx.length) return true;
  }
  if (!creating) creating = chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS"],
    justification: "On-device image/video analysis with WebGPU (ONNX Runtime Web)",
  }).catch((e) => { if (!String(e).includes("single offscreen")) throw e; }).finally(() => (creating = null));
  await creating;
  return true;
}

const counts = new Map();
function setBadge(tabId) {
  const n = counts.get(tabId) || 0;
  chrome.action.setBadgeText({ tabId, text: n ? (n > 999 ? "999+" : String(n)) : "" });
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#10b981" });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.target === "engine") return;           // يعالجها المحرك
  if (msg.type === "ensureEngine") { ensureEngine().then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String(e) })); return true; }
  if (msg.type === "stat" && sender.tab) {
    const id = sender.tab.id;
    counts.set(id, msg.reset ? 0 : (counts.get(id) || 0) + (msg.n || 0));
    setBadge(id); return;
  }
  if (msg.type === "getStat") { reply({ n: counts.get(msg.tabId) || 0 }); return; }
});

chrome.tabs.onRemoved.addListener((id) => counts.delete(id));
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "loading") { counts.set(id, 0); setBadge(id); } });

chrome.commands && chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== "toggle") return;
  const s = await satrLoad();
  if (s.pinHash) return;                                  // مقفل بكلمة سر — التبديل من النافذة فقط
  s.enabled = !s.enabled;
  await chrome.storage.local.set({ satr: s });
});

// ------------------------------------------------------------------ right-click: add to training data
function setupMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "satter-train", title: "ستر: أضف إلى بيانات التدريب (حدّد النساء والرجال)", contexts: ["image", "video"] });
    chrome.contextMenus.create({ id: "satter-models", title: "ستر: النماذج والتدريب", contexts: ["action"] });
  });
}
chrome.contextMenus && chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "satter-models") { chrome.runtime.openOptionsPage(); return; }
  if (info.menuItemId !== "satter-train" || !tab) return;
  let item = null;
  try { item = await chrome.tabs.sendMessage(tab.id, { type: "satterCapture" }, { frameId: info.frameId || 0 }); } catch (_) {}
  if ((!item || !item.ok) && info.srcUrl && /^https?:/i.test(info.srcUrl) && info.mediaType === "image")
    item = { ok: true, url: info.srcUrl, source: info.srcUrl };
  const key = "label_" + Date.now();
  await chrome.storage.session.set({ [key]: item && item.ok ? [item] : [{ ok: false, error: (item && item.error) || "تعذّر الالتقاط" }] });
  chrome.tabs.create({ url: chrome.runtime.getURL("label.html?k=" + key) });
});

chrome.runtime.onInstalled.addListener(() => { ensureEngine(); setupMenus(); });
chrome.runtime.onStartup && chrome.runtime.onStartup.addListener(() => { ensureEngine(); setupMenus(); });
