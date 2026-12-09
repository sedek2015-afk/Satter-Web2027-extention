// محرك ستر — يعمل داخل offscreen document (Chrome/Edge) أو صفحة الخلفية (Firefox)
// ONNX Runtime Web على WebGPU مع رجوع تلقائي إلى WASM.
import * as ort from "./lib/ort.webgpu.bundle.min.mjs";
import { DEFAULT_MODELS, modelBytes, onnxMetadata } from "./modeldb.mjs";

ort.env.wasm.wasmPaths = chrome.runtime.getURL("lib/");
ort.env.wasm.numThreads = 1;          // لا يوجد cross-origin isolation داخل الإضافة
ort.env.logLevel = "error";

const PERSON = 0;   // COCO class id
const NUDE_LABELS = ["FEMALE_GENITALIA_COVERED", "FACE_FEMALE", "BUTTOCKS_EXPOSED", "FEMALE_BREAST_EXPOSED",
  "FEMALE_GENITALIA_EXPOSED", "MALE_BREAST_EXPOSED", "ANUS_EXPOSED", "FEET_EXPOSED", "BELLY_COVERED",
  "FEET_COVERED", "ARMPITS_COVERED", "ARMPITS_EXPOSED", "FACE_MALE", "BELLY_EXPOSED",
  "MALE_GENITALIA_EXPOSED", "ANUS_COVERED", "FEMALE_BREAST_COVERED", "BUTTOCKS_COVERED"];
const NUDE_EXPLICIT = new Set(["BUTTOCKS_EXPOSED", "FEMALE_BREAST_EXPOSED", "FEMALE_GENITALIA_EXPOSED",
  "ANUS_EXPOSED", "MALE_GENITALIA_EXPOSED"]);
const NUDE_SUGGESTIVE = new Set(["FEMALE_GENITALIA_COVERED", "FEMALE_BREAST_COVERED", "BUTTOCKS_COVERED",
  "BELLY_EXPOSED", "ANUS_COVERED"]);

// ------------------------------------------------------------------ sessions
let providers = null, backend = "…";
const sessions = {};
async function getProviders() {
  if (providers) return providers;
  let gpu = false;
  try { gpu = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (_) {}
  providers = gpu ? ["webgpu", "wasm"] : ["wasm"];
  backend = gpu ? "WebGPU" : "WASM (CPU)";
  return providers;
}
// النموذج المختار لكل خانة (يأتي مع الإعدادات في كل طلب)؛ الجلسات تُحفظ حسب معرّف النموذج
let current = { ...DEFAULT_MODELS };
function setModels(m) {
  const next = { ...DEFAULT_MODELS, ...(m || {}) };
  for (const slot of Object.keys(current)) {
    const old = current[slot];
    if (old !== next[slot] && sessions[old]) {      // حرّر نموذجًا لم يعد مستخدمًا
      const p = sessions[old]; delete sessions[old];
      p.then((x) => x.release && x.release()).catch(() => {});
    }
  }
  current = next;
}
function sessionById(id) {
  if (!sessions[id]) sessions[id] = (async () => {
    let buf = await modelBytes(id);
    if (!buf) throw new Error("model not available: " + id);
    const eps = await getProviders();
    try {
      return await ort.InferenceSession.create(buf, { executionProviders: eps, graphOptimizationLevel: "all" });
    } catch (e) {
      console.warn("[satr] fallback to wasm for", id, e);
      return await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] });
    }
  })();
  sessions[id].catch(() => delete sessions[id]);
  return sessions[id];
}
/** Session for a slot (person | face | gender | nudity); falls back to the built-in model if the chosen one is missing. */
async function session(slot) {
  try { return await sessionById(current[slot]); }
  catch (e) {
    console.warn("[satr] using built-in model for", slot, e);
    return await sessionById(DEFAULT_MODELS[slot]);
  }
}
function inputSize(sess, fallback) {
  try {
    const md = sess.inputMetadata && (sess.inputMetadata[0] || sess.inputMetadata[sess.inputNames[0]]);
    const d = md && md.shape && md.shape[2];
    return typeof d === "number" && d > 0 ? d : fallback;
  } catch (_) { return fallback; }
}

// ------------------------------------------------------------------ helpers
const cnv = (w, h) => new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function toCHW(imgData, size, mean, std) {
  const { data } = imgData, n = size * size, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = (data[i * 4] - mean) / std;
    out[i + n] = (data[i * 4 + 1] - mean) / std;
    out[i + 2 * n] = (data[i * 4 + 2] - mean) / std;
  }
  return out;
}
function iou(a, b) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return u > 0 ? inter / u : 0;
}
function nms(dets, thr) {
  dets.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const d of dets) if (!keep.some((k) => k.cls === d.cls && iou(k.box, d.box) > thr)) keep.push(d);
  return keep;
}

// ------------------------------------------------------------------ YOLO11-seg
async function runYolo(bmp, classes, conf) {
  const sess = await session("person");
  const S = inputSize(sess, 640), W = bmp.width, H = bmp.height, r = Math.min(S / W, S / H);
  const nw = Math.round(W * r), nh = Math.round(H * r), dx = (S - nw) / 2, dy = (S - nh) / 2;
  const c = cnv(S, S), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "rgb(114,114,114)"; ctx.fillRect(0, 0, S, S);
  ctx.drawImage(bmp, dx, dy, nw, nh);
  const input = new ort.Tensor("float32", toCHW(ctx.getImageData(0, 0, S, S), S, 0, 255), [1, 3, S, S]);
  const res = await sess.run({ [sess.inputNames[0]]: input });
  const o0 = res[sess.outputNames[0]], o1 = res[sess.outputNames[1]];
  // الأبعاد من النموذج نفسه (يدعم نماذج YOLO-seg مدرّبة بعدد فئات مختلف)
  const out = o0.data, proto = o1.data, C = o0.dims[1], N = o0.dims[2], NM = o1.dims[1], P = o1.dims[2], NC = C - 4 - NM;
  classes = classes.filter((k) => k < NC);
  let dets = [];
  for (let i = 0; i < N; i++) {
    let best = -1, bs = conf;
    for (const k of classes) { const s = out[(4 + k) * N + i]; if (s > bs) { bs = s; best = k; } }
    if (best < 0) continue;
    const cx = out[i], cy = out[N + i], w = out[2 * N + i], h = out[3 * N + i];
    dets.push({ i, cls: best, score: bs, box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2] });
  }
  dets = nms(dets, 0.5).slice(0, 60);
  const PP = P * P, st = S / P;
  for (const d of dets) {
    const coef = new Float32Array(NM);
    for (let k = 0; k < NM; k++) coef[k] = out[(4 + NC + k) * N + d.i];
    const m = new Float32Array(PP);
    const x1 = Math.max(0, Math.floor(d.box[0] / st)), y1 = Math.max(0, Math.floor(d.box[1] / st));
    const x2 = Math.min(P, Math.ceil(d.box[2] / st)), y2 = Math.min(P, Math.ceil(d.box[3] / st));
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) {
      let s = 0; const p = y * P + x;
      for (let k = 0; k < NM; k++) s += coef[k] * proto[k * PP + p];
      m[p] = sigmoid(s);
    }
    d.mask = m;
    // صندوق بإحداثيات الصورة الأصلية
    d.obox = [(d.box[0] - dx) / r, (d.box[1] - dy) / r, (d.box[2] - dx) / r, (d.box[3] - dy) / r];
  }
  return { dets, lb: { dx, dy, r, nw, nh, P, st } };
}

// ------------------------------------------------------------------ SCRFD faces + genderage
async function runFaces(bmp, thr = 0.5, withCrops = false) {
  const S = 640, W = bmp.width, H = bmp.height;
  const scale = Math.min(S / W, S / H), nw = Math.round(W * scale), nh = Math.round(H * scale);
  const c = cnv(S, S), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, S, S);
  ctx.drawImage(bmp, 0, 0, nw, nh);
  const sess = await session("face");
  const input = new ort.Tensor("float32", toCHW(ctx.getImageData(0, 0, S, S), S, 127.5, 128), [1, 3, S, S]);
  const res = await sess.run({ [sess.inputNames[0]]: input });
  const outs = sess.outputNames.map((n) => res[n].data);
  const strides = [8, 16, 32]; let faces = [];
  strides.forEach((st, si) => {
    const sc = outs[si], bb = outs[si + 3], kp = outs[si + 6], fw = S / st, fh = S / st;
    for (let j = 0; j < fw * fh * 2; j++) {
      if (sc[j] < thr) continue;
      const loc = j >> 1, cx = (loc % fw) * st, cy = Math.floor(loc / fw) * st;
      const box = [cx - bb[j * 4] * st, cy - bb[j * 4 + 1] * st, cx + bb[j * 4 + 2] * st, cy + bb[j * 4 + 3] * st].map((v) => v / scale);
      const kps = []; for (let k = 0; k < 5; k++) kps.push([(cx + kp[j * 10 + k * 2] * st) / scale, (cy + kp[j * 10 + k * 2 + 1] * st) / scale]);
      faces.push({ cls: 0, score: sc[j], box, kps });
    }
  });
  faces = nms(faces, 0.4).slice(0, 30);
  if (faces.length) {
    const ga = await session("gender");
    const G = 96, gc = cnv(G, G), gx = gc.getContext("2d", { willReadFrequently: true });
    for (const f of faces) {
      const [x1, y1, x2, y2] = f.box, cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
      const s = G / (Math.max(x2 - x1, y2 - y1) * 1.5);
      // تصحيح ميلان الوجه: نجعل العينين أفقيتين قبل تقدير الجنس
      const ang = Math.atan2(f.kps[1][1] - f.kps[0][1], f.kps[1][0] - f.kps[0][0]);
      // متوسط الوجه المحاذى وصورته المعكوسة (أثبت مع الوجوه الصعبة)
      let pf = 0;
      for (const flip of [1, -1]) {
        gx.setTransform(1, 0, 0, 1, 0, 0); gx.fillStyle = "#000"; gx.fillRect(0, 0, G, G);
        gx.translate(G / 2, G / 2); gx.scale(s * flip, s); gx.rotate(-ang); gx.translate(-cx, -cy);   // flip=-1: mirror of the aligned crop
        gx.drawImage(bmp, 0, 0);
        gx.setTransform(1, 0, 0, 1, 0, 0);
        const t = new ort.Tensor("float32", toCHW(gx.getImageData(0, 0, G, G), G, 0, 1), [1, 3, G, G]);
        if (withCrops && flip === 1) f.crop = await toDataURL(gc, "image/png");   // نفس محاذاة التدريب
        const o = (await ga.run({ [ga.inputNames[0]]: t }))[ga.outputNames[0]].data;
        const e0 = Math.exp(o[0]), e1 = Math.exp(o[1]);
        pf += e0 / (e0 + e1) / 2;
      }
      f.pFemale = pf;
    }
  }
  return faces;
}

// ------------------------------------------------------------------ NudeNet
async function runNude(bmp, labels, thr) {
  const sess = await session("nudity");
  const S = inputSize(sess, 320), W = bmp.width, H = bmp.height, M = Math.max(W, H);
  const c = cnv(S, S), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, S, S);
  ctx.drawImage(bmp, 0, 0, (W / M) * S, (H / M) * S);
  const t = new ort.Tensor("float32", toCHW(ctx.getImageData(0, 0, S, S), S, 0, 255), [1, 3, S, S]);
  const out = (await sess.run({ [sess.inputNames[0]]: t }))[sess.outputNames[0]];
  const d = out.data, N = out.dims[2], f = M / S; let dets = [];
  for (let i = 0; i < N; i++) {
    let best = -1, bs = thr;
    for (let k = 0; k < 18; k++) { const s = d[(4 + k) * N + i]; if (s > bs && labels.has(NUDE_LABELS[k])) { bs = s; best = k; } }
    if (best < 0) continue;
    const cx = d[i] * f, cy = d[N + i] * f, w = d[2 * N + i] * f, h = d[3 * N + i] * f;
    dets.push({ cls: best, label: NUDE_LABELS[best], score: bs, box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2] });
  }
  return nms(dets, 0.45);
}

// ------------------------------------------------------------------ analysis
function params(s) {
  const k = s.strictness / 100;                 // 0 متساهل .. 1 صارم
  return {
    conf: 0.5 - 0.25 * k,                       // ثقة الكشف
    femaleThr: 0.62 - 0.24 * k,                 // احتمال الأنثى المطلوب
    maleThr: 0.62 - 0.24 * k,
    unknownBlur: k >= 0.6,                      // بلّر من لا يُعرف جنسه
    nudeThr: 0.5 - 0.3 * k,
    // أخفِ الشخص إلا إذا كان النموذج واثقًا أنه من الجنس الآخر.
    // قياسات صور الاختبار: الرجال ≥ 0.92 ذكر، والنساء بين 0.55 و0.99 أنثى؛
    // فقيمة 0.65 (متوازن) تلتقط النساء الملتبسات (وجه مائل/مستلقية) دون إخفاء الرجال.
    confirmOther: k >= 0.6 ? 0.85 : k >= 0.35 ? 0.65 : 0,
  };
}

async function analyze(bmp, s, isVideo) {
  const p = params(s), t = s.targets;
  const wantGender = t.women || t.men;
  const yoloClasses = wantGender && s.mode !== "face" ? [PERSON] : [];
  const nudeLabels = new Set([...(t.nsfwExplicit ? NUDE_EXPLICIT : []), ...(t.nsfwSuggestive ? NUDE_SUGGESTIVE : [])]);

  const regions = { masks: [], ellipses: [], lb: null };
  let hits = 0;

  // تشغيل متتابع (جلسات WebGPU لا تُشغَّل بالتوازي بأمان)
  const yolo = yoloClasses.length ? await runYolo(bmp, yoloClasses, p.conf) : null;
  const faces = wantGender ? await runFaces(bmp, 0.55) : [];
  const nude = nudeLabels.size ? await runNude(bmp, nudeLabels, p.nudeThr) : [];

  const isTarget = (pF) =>
    (t.women && (pF >= p.femaleThr || 1 - pF < p.confirmOther)) ||
    (t.men && (1 - pF >= p.maleThr || pF < p.confirmOther));
  // وجه بدون جسم مكتشف يحتاج ثقة عالية في الجنس (وجوه بعض الحيوانات تمر من كاشف الوجوه)
  const strongTarget = (pF) =>
    (t.women && pF >= Math.max(p.femaleThr + 0.2, 0.8)) || (t.men && 1 - pF >= Math.max(p.maleThr + 0.2, 0.8));

  if (yolo) {
    regions.lb = yolo.lb;
    const persons = yolo.dets;
    // ربط كل وجه بالشخص الذي يحتويه (الثلث العلوي من الصندوق، أصغر مساحة)
    const votes = new Map(), used = new Set();
    // قيمة قناع الشخص عند نقطة من الصورة الأصلية
    const { dx, dy, r, P: MP, st: MS } = yolo.lb;
    const maskAt = (d, x, y) => {
      const px = Math.floor((x * r + dx) / MS), py = Math.floor((y * r + dy) / MS);
      return px >= 0 && py >= 0 && px < MP && py < MP ? d.mask[py * MP + px] : 0;
    };
    // ربط الوجه بصاحبه: الشخص الذي يغطي قناعُه مركز الوجه (وليس مجرد صندوقه).
    // عند العناق يقع رأس المرأة داخل صندوق الرجل؛ القناع يفرّق بينهما.
    faces.forEach((f, fi) => {
      const fx = (f.box[0] + f.box[2]) / 2, fy = (f.box[1] + f.box[3]) / 2;
      let best = null, bestM = 0.3, area = Infinity, byBox = null;
      for (const d of persons) {
        const [x1, y1, x2, y2] = d.obox;
        if (fx < x1 || fx > x2 || fy < y1 || fy > y1 + (y2 - y1) * 0.6) continue;
        const m = maskAt(d, fx, fy);
        if (m > bestM) { bestM = m; best = d; }
        // احتياط بالصندوق فقط إذا كان القناع يصل إلى الوجه ولو قليلًا؛ وإلا فالوجه ليس لهذا الشخص
        const a = (x2 - x1) * (y2 - y1); if (m > 0.1 && a < area) { area = a; byBox = d; }
      }
      best = best || byBox;   // لا مالك ⇒ وجه بلا جسم (يُخفى وحده إذا كانت ثقة الجنس عالية)
      if (best) { used.add(fi); (votes.get(best) || votes.set(best, []).get(best)).push(f); }
    });
    for (const d of yolo.dets) {
      const fs = votes.get(d);
      let blur;
      if (!fs) blur = p.unknownBlur;
      else {
        const pF = fs.reduce((a, f) => a + f.pFemale * f.score, 0) / fs.reduce((a, f) => a + f.score, 0);
        blur = isTarget(pF);
      }
      if (blur) { regions.masks.push(d.mask); hits++; }
    }
    // وجوه مستهدفة لم يلتقط YOLO أجسادها — نغطي الوجه على الأقل
    faces.forEach((f, fi) => { if (!used.has(fi) && strongTarget(f.pFemale)) { regions.ellipses.push(faceEllipse(f)); hits++; } });
  } else if (wantGender) {
    // وضع "الوجه فقط"
    for (const f of faces) if (isTarget(f.pFemale)) { regions.ellipses.push(faceEllipse(f)); hits++; }
  }
  for (const n of nude) {
    const [x1, y1, x2, y2] = n.box, pad = 0.2 * Math.max(x2 - x1, y2 - y1);
    regions.ellipses.push([(x1 + x2) / 2, (y1 + y2) / 2, (x2 - x1) / 2 + pad, (y2 - y1) / 2 + pad]);
    hits++;
  }
  return { hits, regions };
}
const faceEllipse = (f) => {
  const [x1, y1, x2, y2] = f.box, w = x2 - x1, h = y2 - y1;
  return [(x1 + x2) / 2, (y1 + y2) / 2 - h * 0.05, w * 0.75, h * 0.85];
};

// ------------------------------------------------------------------ mask & compositing
function buildMask(W, H, regions, dilate) {
  const m = cnv(W, H), mx = m.getContext("2d");
  if (regions.masks.length && regions.lb) {
    const P = regions.lb.P || 160, ST = regions.lb.st || 4, u = new Uint8Array(P * P);
    for (const mk of regions.masks) for (let i = 0; i < u.length; i++) if (mk[i] > 0.5) u[i] = 1;
    // تمديد القناع (dilation) لتغطية الحواف والحركة
    let cur = u;
    for (let it = 0; it < dilate; it++) {
      const nx = new Uint8Array(P * P);
      for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) {
        const i = y * P + x;
        nx[i] = cur[i] || (x > 0 && cur[i - 1]) || (x < P - 1 && cur[i + 1]) || (y > 0 && cur[i - P]) || (y < P - 1 && cur[i + P]) ? 1 : 0;
      }
      cur = nx;
    }
    const pc = cnv(P, P), px = pc.getContext("2d"), id = px.createImageData(P, P);
    for (let i = 0; i < P * P; i++) { id.data[i * 4 + 3] = cur[i] * 255; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = 255; }
    px.putImageData(id, 0, 0);
    const { dx, dy, nw, nh } = regions.lb;
    mx.imageSmoothingEnabled = true;
    mx.filter = `blur(${Math.max(1, Math.round(Math.max(W, H) / 220))}px)`;
    mx.drawImage(pc, dx / ST, dy / ST, nw / ST, nh / ST, 0, 0, W, H);
    mx.filter = "none";
  }
  mx.fillStyle = "#fff";
  for (const [cx, cy, rx, ry] of regions.ellipses) {
    mx.beginPath(); mx.ellipse(cx, cy, Math.max(2, rx), Math.max(2, ry), 0, 0, Math.PI * 2); mx.fill();
  }
  return m;
}

function effectLayer(src, W, H, s) {
  const fx = cnv(W, H), c = fx.getContext("2d"), k = s.intensity / 100, M = Math.max(W, H);
  const gray = s.grayscale ? " grayscale(1)" : "";
  if (s.style === "solid") { c.fillStyle = s.solidColor; c.fillRect(0, 0, W, H); }
  else if (s.style === "pixel") {
    const b = Math.max(4, Math.round(M * (0.012 + 0.05 * k)));
    const sm = cnv(W / b, H / b), sx = sm.getContext("2d");
    sx.drawImage(src, 0, 0, sm.width, sm.height);
    c.imageSmoothingEnabled = false; c.filter = gray.trim() || "none";
    c.drawImage(sm, 0, 0, W, H);
  } else {
    c.drawImage(src, 0, 0, W, H);                 // أساس يمنع شفافية الحواف
    c.filter = `blur(${Math.max(2, Math.round(M * (0.008 + 0.045 * k)))}px)${gray}`;
    c.drawImage(src, 0, 0, W, H);
  }
  c.filter = "none";
  return fx;
}

async function toDataURL(canvas, type, q) {
  const blob = await canvas.convertToBlob({ type, quality: q });
  return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
}

async function loadBitmap(src, maxSide) {
  let blob;
  if (src.url) {
    const r = await fetch(src.url, { credentials: "include", referrerPolicy: "no-referrer-when-downgrade" });
    if (!r.ok) throw new Error("http " + r.status);
    blob = await r.blob();
  } else blob = await (await fetch(src.dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const sc = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  if (sc < 1) {
    const b2 = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * sc), resizeHeight: Math.round(bmp.height * sc), resizeQuality: "high" });
    bmp.close(); return b2;
  }
  return bmp;
}

// ------------------------------------------------------------------ queue + cache
const cache = new Map();
// جدولة عادلة: الفيديو لحظي فلا ينتظر خلف عشرات الصور المصغرة.
// نتناوب: إطار ثم صورة ثم إطار... وإطارات الفيديو القديمة تُستبدل بالأحدث.
const frameJobs = [], imageJobs = []; let busy = false, lastWasFrame = false;
function schedule(msg) {
  return new Promise((resolve, reject) => {
    const job = { msg, resolve, reject, t: performance.now() };
    if (msg.kind === "frame") {
      const i = frameJobs.findIndex((j) => j.msg.vid === msg.vid);
      if (i >= 0) { frameJobs[i].resolve({ ok: false, dropped: true }); frameJobs.splice(i, 1); }
      frameJobs.push(job);
    } else imageJobs.push(job);
    pumpJobs();
  });
}
/** Run any other engine task in the image queue, so models never run concurrently. */
function serialRun(fn) { return schedule({ kind: "task", fn }); }
async function pumpJobs() {
  if (busy) return; busy = true;
  while (frameJobs.length || imageJobs.length) {
    const useFrame = frameJobs.length && (!lastWasFrame || !imageJobs.length);
    const j = useFrame ? frameJobs.shift() : imageJobs.shift();
    lastWasFrame = !!useFrame;
    const wait = performance.now() - j.t;
    try {
      if (j.msg.kind === "task") { j.resolve(await j.msg.fn()); continue; }
      const r = await handleProcess(j.msg); r.wait = Math.round(wait); j.resolve(r);
    } catch (e) { j.reject(e); }
  }
  busy = false;
}

async function handleProcess(msg) {
  const s = msg.settings, isVideo = msg.kind === "frame";
  setModels(s.models);
  const key = !isVideo && msg.src.url ? msg.src.url + "|" + msg.skey : null;
  if (key && cache.has(key)) return { ...cache.get(key) };
  const t0 = performance.now();
  const bmp = await loadBitmap(msg.src, isVideo ? 640 : 2560);
  const W = bmp.width, H = bmp.height;
  const { hits, regions } = await analyze(bmp, s, isVideo);
  let out = { ok: true, action: "none", hits, w: W, h: H };
  if (hits) {
    if (s.mode === "whole") out.action = "whole";
    else if (isVideo) {
      out.action = "mask";
      const mw = Math.min(320, W), mh = Math.round(H * mw / W);
      const sc = mw / W;
      const rs = { masks: regions.masks, lb: regions.lb && { ...regions.lb },
                   ellipses: regions.ellipses.map(([a, b, c, d]) => [a * sc, b * sc, c * sc * 1.15, d * sc * 1.15]) };
      out.mask = await toDataURL(buildMask(mw, mh, rs, 3), "image/png");
    } else {
      out.action = "replace";
      const mask = buildMask(W, H, regions, 2);
      const fx = effectLayer(bmp, W, H, s), fc = fx.getContext("2d");
      fc.globalCompositeOperation = "destination-in"; fc.drawImage(mask, 0, 0);
      const o = cnv(W, H), oc = o.getContext("2d");
      oc.drawImage(bmp, 0, 0); oc.drawImage(fx, 0, 0);
      out.dataUrl = await toDataURL(o, "image/webp", 0.92);
    }
  }
  bmp.close();
  out.ms = Math.round(performance.now() - t0);
  out.backend = backend;
  if (key) { cache.set(key, out); if (cache.size > 80) cache.delete(cache.keys().next().value); }
  return { ...out };
}

// ------------------------------------------------------------------ faces for labelling + model checks
async function handleFaces(msg) {
  setModels(msg.models);
  const bmp = await loadBitmap(msg.src, 2048);
  const faces = await runFaces(bmp, msg.thr || 0.45, true);
  const out = { ok: true, w: bmp.width, h: bmp.height,
    faces: faces.map((f) => ({ box: f.box, score: f.score, pFemale: f.pFemale, crop: f.crop })) };
  bmp.close();
  return out;
}

const EXPECT = {
  person: { size: 640, check: (outs) => outs.length >= 2 && outs[0].dims.length === 3 && outs[1].dims.length === 4 && outs[0].dims[1] > 4 + outs[1].dims[1] },
  face:   { size: 640, check: (outs) => outs.length === 9 },
  gender: { size: 96,  check: (outs) => outs[0].dims[outs[0].dims.length - 1] >= 2 },
  nudity: { size: 320, check: (outs) => outs[0].dims.length === 3 && outs[0].dims[1] === 22 },
};
/** Load a model and run it once on a blank input of the slot's shape; reports whether it fits the slot. */
async function validateModel(id, slot) {
  const buf = await modelBytes(id);
  if (!buf) return { ok: false, error: "الملف غير موجود" };
  const meta = onnxMetadata(buf).satter;
  let sess;
  try { sess = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] }); }
  catch (e) { return { ok: false, error: "ليس نموذج ONNX صالحًا: " + (e.message || e) }; }
  try {
    const S = inputSize(sess, EXPECT[slot].size);
    const t = new ort.Tensor("float32", new Float32Array(3 * S * S), [1, 3, S, S]);
    const r = await sess.run({ [sess.inputNames[0]]: t });
    const outs = sess.outputNames.map((n) => r[n]);
    const ok = EXPECT[slot].check(outs);
    return { ok, meta, input: [1, 3, S, S], outputs: outs.map((o) => o.dims),
             error: ok ? null : "شكل مخرجات النموذج لا يناسب خانة «" + slot + "»" };
  } catch (e) { return { ok: false, meta, error: "فشل التشغيل التجريبي: " + (e.message || e) }; }
  finally { sess.release && sess.release(); }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.target !== "engine") return;
  if (msg.type === "status") { getProviders().then(() => reply({ ok: true, backend, models: Object.keys(sessions), current })); return true; }
  if (msg.type === "faces") { serialRun(() => handleFaces(msg)).then(reply, (e) => reply({ ok: false, error: String(e && e.message || e) })); return true; }
  if (msg.type === "validateModel") { serialRun(() => validateModel(msg.id, msg.slot)).then(reply, (e) => reply({ ok: false, error: String(e && e.message || e) })); return true; }
  if (msg.type === "dropModel") { const p = sessions[msg.id]; delete sessions[msg.id]; if (p) p.then((x) => x.release && x.release()).catch(() => {}); cache.clear(); reply({ ok: true }); return; }
  if (msg.type === "clearCache") { cache.clear(); reply({ ok: true }); return; }
  if (msg.type === "process") {
    schedule(msg).then(reply, (e) => reply({ ok: false, error: String(e && e.message || e), backend }));
    return true;
  }
});
getProviders();
