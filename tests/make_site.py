"""Build a test page from the downloaded media: videos first (autoplay, muted, loop), then photos."""
import os, sys, html
d = sys.argv[1]
files = sorted(os.listdir(d))
vids = [f for f in files if f.endswith((".webm", ".mp4"))]
imgs = [f for f in files if f.endswith((".jpg", ".jpeg", ".png", ".webp"))]
cells = [f'<figure><video src="{html.escape(v)}" muted loop autoplay playsinline></video><figcaption>{html.escape(v)}</figcaption></figure>' for v in vids]
cells += [f'<figure><img src="{html.escape(i)}"><figcaption>{html.escape(i)}</figcaption></figure>' for i in imgs]
page = f"""<!doctype html><html><head><meta charset="utf-8"><title>Satter test page</title>
<style>body{{font-family:sans-serif;background:#eef1f5;margin:12px}} .g{{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}}
figure{{margin:0;background:#fff;border-radius:8px;overflow:hidden}} img,video{{width:100%;display:block}}
figcaption{{font-size:11px;color:#555;padding:4px 6px}}</style></head>
<body><h3>Satter test page — internet media (Wikimedia Commons)</h3><div class="g">{''.join(cells)}</div></body></html>"""
open(os.path.join(d, "index.html"), "w", encoding="utf-8").write(page)
print(len(vids), "videos,", len(imgs), "photos")
