// الإعدادات الافتراضية — مشتركة بين content / popup / background
var SATR_DEFAULTS = {
  enabled: true,
  // ماذا نخفي
  targets: {
    women: true, men: false,
    nsfwExplicit: true, nsfwSuggestive: false,
  },
  mode: "shape",          // shape | face | whole
  style: "blur",          // blur | pixel | solid
  intensity: 60,          // 0..100
  grayscale: true,
  solidColor: "#1f2937",
  strictness: 50,         // 0..100
  media: { images: true, videos: true },
  // متقدم
  preBlur: true,          // إخفاء الوسائط مؤقتًا حتى يتم تحليلها
  minSize: 80,            // تجاهل الصور الأصغر من هذا (px)
  altReveal: true,        // Alt + نقرة لإظهار/إخفاء عنصر
  videoFps: 6,            // معدل تحليل الفيديو (إطار/ث)
  lagWholeMs: 700,        // إذا تجاوز زمن تحليل الإطار هذا، يُغطّى الإطار كاملًا
  disabledSites: [],
  // النموذج المختار لكل خانة: builtin:* (مضمّن) أو extra:* (منزّل) أو user:* (مستورد/مدرَّب)
  models: { person: "builtin:yolo11n-seg", face: "builtin:det_500m", gender: "builtin:genderage", nudity: "builtin:nudenet320n" },
  pinHash: "",
};

function satrMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  if (!over) return out;
  for (const k of Object.keys(over)) {
    if (base && typeof base[k] === "object" && !Array.isArray(base[k]) && base[k] !== null)
      out[k] = satrMerge(base[k], over[k]);
    else out[k] = over[k];
  }
  return out;
}

async function satrLoad() {
  const r = await chrome.storage.local.get("satr");
  return satrMerge(SATR_DEFAULTS, r.satr || {});
}
