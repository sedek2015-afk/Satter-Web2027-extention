// قاعدة بيانات ستر المحلية (IndexedDB): النماذج المنزّلة/المستوردة + بيانات التدريب الملتقطة.
// كل شيء يبقى داخل المتصفح.

export const SLOTS = {
  person: { title: "كشف الأشخاص", hint: "يكتشف الأشخاص وحدود أجسامهم (قناع)" },
  face:   { title: "كشف الوجوه", hint: "يكتشف الوجوه و5 نقاط مميزة" },
  gender: { title: "تقدير الجنس", hint: "احتمال أن يكون الوجه لامرأة — هذا ما يُدرَّب على بياناتك" },
  nudity: { title: "كشف العري", hint: "مناطق العري الصريح والإيحائي" },
};

// نماذج مضمّنة في الإضافة + نماذج أدق تُنزَّل عند الطلب من مستودع المشروع
const EXTRA_BASE = "https://raw.githubusercontent.com/sedek2015-afk/Satter-Web2027-extention/main/models-extra/";
export const CATALOG = [
  { id: "builtin:yolo11n-seg", slot: "person", name: "YOLO11n-seg (مضمّن)", size: 11.2e6, note: "سريع — الافتراضي", file: "models/yolo11n-seg.onnx" },
  { id: "extra:yolo11s-seg",   slot: "person", name: "YOLO11s-seg (أدق)",   size: 40.6e6, note: "أدق في الأشخاص الصغار والمتداخلين، أبطأ نحو 2.5×", url: EXTRA_BASE + "yolo11s-seg.onnx" },
  { id: "builtin:det_500m",    slot: "face",   name: "SCRFD-500M (مضمّن)",  size: 2.5e6,  note: "سريع — الافتراضي", file: "models/det_500m.onnx" },
  { id: "extra:det_10g",       slot: "face",   name: "SCRFD-10G (أدق)",     size: 16.9e6, note: "يلتقط الوجوه الصغيرة والجانبية أفضل، أبطأ", url: EXTRA_BASE + "det_10g.onnx" },
  { id: "builtin:genderage",   slot: "gender", name: "InsightFace genderage (مضمّن)", size: 1.3e6, note: "الافتراضي", file: "models/genderage.onnx" },
  { id: "builtin:nudenet320n", slot: "nudity", name: "NudeNet 320n (مضمّن)", size: 12.2e6, note: "الافتراضي", file: "models/nudenet320n.onnx" },
];
export const DEFAULT_MODELS = { person: "builtin:yolo11n-seg", face: "builtin:det_500m", gender: "builtin:genderage", nudity: "builtin:nudenet320n" };

// ------------------------------------------------------------------ IndexedDB
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open("satter", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("models")) d.createObjectStore("models", { keyPath: "id" });
      if (!d.objectStoreNames.contains("samples")) d.createObjectStore("samples", { keyPath: "id" });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
export const putModel = (m) => tx("models", "readwrite", (s) => s.put(m));
export const getModel = (id) => tx("models", "readonly", (s) => s.get(id));
export const deleteModel = (id) => tx("models", "readwrite", (s) => s.delete(id));
export async function listModels() {
  // بدون البايتات (قد تكون عشرات الميغابايت)
  const all = await tx("models", "readonly", (s) => s.getAll());
  return all.map(({ bytes, ...m }) => m);
}
export const putSample = (x) => tx("samples", "readwrite", (s) => s.put(x));
export const deleteSample = (id) => tx("samples", "readwrite", (s) => s.delete(id));
export const listSamples = () => tx("samples", "readonly", (s) => s.getAll());
export const clearSamples = () => tx("samples", "readwrite", (s) => s.clear());

/** Bytes of a model id: built-in file, downloaded extra, or user-imported. null if not available. */
export async function modelBytes(id) {
  const c = CATALOG.find((m) => m.id === id);
  if (c && c.file) return await (await fetch(chrome.runtime.getURL(c.file))).arrayBuffer();
  const m = await getModel(id);
  return m ? m.bytes : null;
}

// ------------------------------------------------------------------ ONNX metadata (metadata_props → "satter")
/** Minimal protobuf scan of ModelProto field 14 (metadata_props: key=1, value=2). */
export function onnxMetadata(buf) {
  const b = new Uint8Array(buf); let i = 0; const out = {};
  const varint = () => { let r = 0, s = 0, x; do { x = b[i++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  const td = new TextDecoder();
  while (i < b.length) {
    const tag = varint(), f = Math.floor(tag / 8), wt = tag & 7;
    if (wt === 0) varint();
    else if (wt === 1) i += 8;
    else if (wt === 5) i += 4;
    else if (wt === 2) {
      const len = varint(), end = i + len;
      if (f === 14) {
        let k = "", v = "";
        while (i < end) {
          const t2 = varint(), l2 = varint();
          const str = td.decode(b.subarray(i, i + l2)); i += l2;
          if (t2 >> 3 === 1) k = str; else if (t2 >> 3 === 2) v = str;
        }
        out[k] = v;
      }
      i = end;
    } else break;   // groups (deprecated) — stop scanning
  }
  let satter = null;
  try { satter = out.satter ? JSON.parse(out.satter) : null; } catch (_) {}
  return { props: out, satter };
}

// ------------------------------------------------------------------ ZIP (store, no compression)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** files: [{name, data: Uint8Array}] → Blob (application/zip) */
export function makeZip(files) {
  const enc = new TextEncoder(), chunks = [], central = []; let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); // UTF-8 names
    h.setUint32(14, crc, true); h.setUint32(18, n, true); h.setUint32(22, n, true); h.setUint16(26, name.length, true);
    chunks.push(h.buffer, name, f.data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, n, true); c.setUint32(24, n, true); c.setUint16(28, name.length, true);
    c.setUint32(42, off, true);
    central.push(c.buffer, name);
    off += 30 + name.length + n;
  }
  const csize = central.reduce((a, x) => a + x.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...chunks, ...central, e.buffer], { type: "application/zip" });
}
