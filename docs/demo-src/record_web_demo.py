"""Record the extension demo: settings window tour, then photos, video, live settings change, Alt+click.

Runs in CI (needs the internet media in SITE_DIR). Writes OUT_DIR/popup.webm, OUT_DIR/page.webm and
OUT_DIR/marks.json: [{"file","label","t","speed"}] — the composer cuts each file at the marks and plays
each piece at its speed (waiting / slowed-video pieces are sped up). Captions and a pointer are drawn
inside the pages, so they are part of the recording.
Usage: python3 record_web_demo.py EXT_DIR SITE_DIR OUT_DIR
"""
import asyncio, json, os, shutil, subprocess, sys, time
from playwright.async_api import async_playwright

EXT, SITE, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
W, H = 1280, 800
marks = []

OVERLAY_JS = """
(() => {
  if (window.__demo) return; window.__demo = true;
  const st = document.createElement('style');
  st.textContent = `
   #__cap{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;max-width:88%;
     background:rgba(8,13,24,.92);color:#f1f5f9;border:1px solid rgba(52,211,153,.45);border-radius:16px;
     padding:14px 26px;font:600 26px/1.5 'Noto Kufi Arabic','Noto Sans Arabic','DejaVu Sans',Tahoma,sans-serif;
     direction:rtl;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.45);transition:opacity .25s;opacity:0}
   #__cap small{display:block;font-weight:400;font-size:19px;color:#a7b4c8}
   #__cur{position:fixed;z-index:2147483647;width:22px;height:22px;border-radius:50%;pointer-events:none;
     background:rgba(255,255,255,.9);border:3px solid #0ea5e9;box-shadow:0 0 0 6px rgba(14,165,233,.25);
     transform:translate(-50%,-50%);left:-50px;top:-50px;transition:width .12s,height .12s}
   #__cur.down{width:14px;height:14px;background:#34d399}`;
  document.documentElement.appendChild(st);
  const cap = document.createElement('div'); cap.id='__cap'; document.documentElement.appendChild(cap);
  const cur = document.createElement('div'); cur.id='__cur'; document.documentElement.appendChild(cur);
  addEventListener('mousemove', e => { cur.style.left = e.clientX+'px'; cur.style.top = e.clientY+'px'; }, true);
  addEventListener('mousedown', () => cur.classList.add('down'), true);
  addEventListener('mouseup', () => cur.classList.remove('down'), true);
  window.__cap = (t, s) => { cap.innerHTML = t + (s ? '<small>'+s+'</small>' : ''); cap.style.opacity = t ? 1 : 0; };
})();
"""

STAGE_CSS = """
html{background:radial-gradient(1100px 700px at 75% 10%,#123a33 0%,#0b1220 55%,#070b14 100%) !important;min-height:100%}
body{margin:16px auto !important;max-height:none !important;border-radius:18px;zoom:1.45;box-shadow:0 0 0 1px #273449,0 30px 80px rgba(0,0,0,.6)}
"""

async def move_click(page, sel, dwell=900, click=True):
    box = await page.locator(sel).first.bounding_box()
    if not box: return
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    await page.mouse.move(x, y, steps=18)
    await page.wait_for_timeout(250)
    if click: await page.mouse.click(x, y)
    await page.wait_for_timeout(dwell)

async def drag(page, sel, frac_from, frac_to):
    box = await page.locator(sel).first.bounding_box()
    y = box["y"] + box["height"] / 2
    # RTL range: value grows to the left
    xa = box["x"] + box["width"] * (1 - frac_from); xb = box["x"] + box["width"] * (1 - frac_to)
    await page.mouse.move(xa, y, steps=15); await page.mouse.down()
    await page.mouse.move(xb, y, steps=30); await page.mouse.up()
    await page.wait_for_timeout(900)

async def main():
    srv = subprocess.Popen(["python3", "-m", "RangeHTTPServer", "8765"], cwd=SITE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    prof = "/tmp/satter-demo-prof"; shutil.rmtree(prof, ignore_errors=True)
    async with async_playwright() as p:
        exe = os.environ.get("CHROME_PATH")   # local runs: a Chrome for Testing binary; CI: Playwright's Chromium
        kw = {"executable_path": exe} if exe else {"channel": "chromium"}
        ctx = await p.chromium.launch_persistent_context(
            prof, headless=True, viewport={"width": W, "height": H}, **kw,
            record_video_dir=OUT + "/raw", record_video_size={"width": W, "height": H},
            args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--autoplay-policy=no-user-gesture-required"])
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker", timeout=30000)
        eid = sw.url.split("/")[2]
        popup_url = f"chrome-extension://{eid}/popup.html"

        # a hidden helper page to change settings (its recording is discarded)
        helper = await ctx.new_page(); await helper.goto(popup_url)
        async def setp(o):
            await helper.evaluate("async (o) => { const s = await satrLoad(); await chrome.storage.local.set({satr: satrMerge(s, o)}); }", o)
        # demo-friendly: CPU-only server — keep the shape mask even when analysis is slow (the video is slowed down too)
        await setp({"lagWholeMs": 100000, "videoFps": 4, "intensity": 70})
        await helper.evaluate("chrome.runtime.sendMessage({type:'ensureEngine'})")

        # ---------------- scene 1: settings window tour
        pop = await ctx.new_page(); t0 = time.time()
        def mark(label, speed=1.0, page_file="popup"):
            marks.append({"file": page_file, "label": label, "t": round(time.time() - (t0 if page_file == "popup" else t1), 2), "speed": speed})
        await pop.goto(popup_url)
        await pop.add_style_tag(content=STAGE_CSS); await pop.evaluate(OVERLAY_JS)
        await pop.wait_for_timeout(1500)
        mark("start")
        await pop.evaluate("__cap('افتح نافذة ستر من أيقونة الإضافة', 'زر التشغيل في الأعلى، وعدد العناصر المخفية في الصفحة الحالية')")
        await move_click(pop, ".power", 1200, click=False)
        await move_click(pop, "#count", 1500, click=False)
        await pop.evaluate("__cap('اختر ماذا تريد إخفاءه', 'النساء، الرجال، والعري الظاهر عليهم — يمكن اختيار أكثر من هدف')")
        await move_click(pop, "label.pick:has([data-t=women])", 900, click=False)
        await move_click(pop, "label.pick:has([data-t=men])", 1100)
        await move_click(pop, "label.pick:has([data-t=men])", 900)
        await move_click(pop, "label.pick:has([data-t=nsfwSuggestive])", 1100)
        await move_click(pop, "label.pick:has([data-t=nsfwSuggestive])", 900)
        await pop.evaluate("__cap('نطاق الإخفاء', 'الجسم على حدود الشخص، أو الوجه فقط، أو الصورة كاملة')")
        await move_click(pop, "label.mode:has(input[value=face])", 1200)
        await move_click(pop, "label.mode:has(input[value=whole])", 1200)
        await move_click(pop, "label.mode:has(input[value=shape])", 1000)
        await pop.evaluate("document.querySelector('#style').scrollIntoView({block:'center'})"); await pop.wait_for_timeout(500)
        await pop.evaluate("__cap('الأسلوب مع معاينة حيّة', 'ضبابي، بكسلة، أو لون مصمت — والشدة، وأبيض وأسود')")
        await move_click(pop, "#style button[data-v=pixel]", 1300)
        await move_click(pop, "#style button[data-v=solid]", 1300)
        await move_click(pop, "#style button[data-v=blur]", 900)
        await drag(pop, "#intensity", 0.7, 0.25); await drag(pop, "#intensity", 0.25, 0.7)
        await pop.evaluate("document.querySelector('#strictness').scrollIntoView({block:'center'})"); await pop.wait_for_timeout(500)
        await pop.evaluate("__cap('الصرامة', 'متساهل ← متوازن ← صارم: الشرح يتغير مع كل مستوى')")
        await drag(pop, "#strictness", 0.5, 0.1); await pop.wait_for_timeout(600)
        await drag(pop, "#strictness", 0.1, 0.8); await pop.wait_for_timeout(600)
        await drag(pop, "#strictness", 0.8, 0.5)
        await pop.evaluate("__cap('الوسائط والإعدادات المتقدمة', 'تعطيل على موقع معيّن، Alt+نقرة للإظهار، قفل الإعدادات برمز سري')")
        await move_click(pop, "details.adv summary", 600)
        await pop.evaluate("window.scrollTo({top: document.body.scrollHeight, behavior: 'smooth'})"); await pop.wait_for_timeout(2600)
        mark("end")
        popup_video = pop.video; await pop.close()
        await setp({"intensity": 70, "style": "blur", "mode": "shape", "strictness": 50,
                    "targets": {"women": True, "men": False, "nsfwExplicit": True, "nsfwSuggestive": False}})

        # ---------------- scene 2..6: a page with photos and video
        page = await ctx.new_page(); t1 = time.time()
        await page.goto("http://localhost:8765/index.html")
        await page.evaluate(OVERLAY_JS)
        # the people clip gets a full-width row so the video part is easy to see
        await page.add_style_tag(content="figure:has(video[src*=v0_people]){grid-column:1/-1} figure:has(video[src*=v0_people]) video{max-height:560px;object-fit:contain;background:#000}")
        await page.wait_for_timeout(800)
        mark("page", 1.0, "page")
        await page.evaluate("__cap('الصور: تُخفى مؤقتًا إلى أن تُحلَّل', 'ثم يُبلَّر الشخص المستهدف فقط ويظهر الباقي')")
        await page.wait_for_timeout(3000)
        mark("wait-images", 6.0, "page")                       # CPU-only server: speed up the analysis wait
        total = await page.evaluate("document.images.length"); tw = time.time()
        await page.evaluate("document.querySelector('figure img').scrollIntoView({block:'center'})")
        while time.time() - tw < 240:
            n = await page.evaluate("[...document.images].slice(0,3).filter(i => i.hasAttribute('data-satr-ok')).length")
            if n >= 3: break
            await page.wait_for_timeout(1000)
        await page.wait_for_timeout(1500)
        mark("images-result", 1.0, "page")
        await page.evaluate("__cap('النتيجة: المرأة مخفية والرجل ظاهر', 'البلور داخل حدود الشخص فقط')")
        await page.wait_for_timeout(4500)
        await page.evaluate("__cap('أثناء التمرير تُحلَّل الصور القريبة من الشاشة', '')")
        mark("scroll", 3.0, "page")
        for k in range(10):
            await page.mouse.wheel(0, 260); await page.wait_for_timeout(2500)
        await page.wait_for_timeout(4000)
        mark("scroll-result", 1.0, "page")
        await page.wait_for_timeout(3000)

        # video (the people clip is played at 1/4 speed; this piece is sped up 4x so it looks real-time)
        await page.evaluate("""(() => { const v = document.querySelector('video[src*="v0_people"]') || document.querySelector('video');
            v.scrollIntoView({block:'center'}); v.currentTime = 0; v.playbackRate = 0.25; v.play(); })()""")
        await page.evaluate("__cap('الفيديو: طبقة فوق الفيديو تتبع الأشخاص أثناء التشغيل', '')")
        mark("video", 4.0, "page")
        await page.wait_for_timeout(44000)
        await page.evaluate("""(() => { const v = document.querySelector('video[src*="v0_people"]') || document.querySelector('video'); v.pause(); v.currentTime = 6.5; })()""")
        await page.evaluate("__cap('عند الإيقاف أو القفز يُحلَّل الإطار الحالي فورًا', '')")
        mark("seek", 2.0, "page")
        await page.wait_for_timeout(9000)
        mark("seek-result", 1.0, "page")
        await page.wait_for_timeout(3000)

        # live settings change
        await page.evaluate("""(() => { const v = document.querySelector('video[src*="v0_people"]') || document.querySelector('video'); v.playbackRate = 1; })()""")
        await page.evaluate("document.querySelector('figure img').scrollIntoView({block:'center'})"); await page.wait_for_timeout(600)
        await page.evaluate("__cap('تغيير الإعدادات يُطبَّق فورًا', 'هنا: الأسلوب «بكسلة» بالألوان')")
        mark("change", 1.0, "page")
        await page.wait_for_timeout(2500)
        await setp({"style": "pixel", "grayscale": False})
        mark("change-wait", 6.0, "page")
        tw = time.time()
        await page.wait_for_timeout(2000)
        while time.time() - tw < 200:
            n = await page.evaluate("[...document.images].slice(0,3).filter(i => i.hasAttribute('data-satr-ok')).length")
            if n >= 3: break
            await page.wait_for_timeout(1000)
        await page.wait_for_timeout(1500)
        mark("change-result", 1.0, "page")
        await page.wait_for_timeout(4000)

        # Alt + click reveal
        img = page.locator("figure img").nth(1)
        box = await img.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        await page.evaluate("__cap('Alt + نقرة: إظهار صورة واحدة أو إعادة إخفائها', '')")
        mark("alt", 1.0, "page")
        await page.mouse.move(x, y, steps=20); await page.wait_for_timeout(700)
        await page.keyboard.down("Alt"); await page.mouse.click(x, y); await page.keyboard.up("Alt")
        await page.wait_for_timeout(2500)
        await page.keyboard.down("Alt"); await page.mouse.click(x, y); await page.keyboard.up("Alt")
        await page.wait_for_timeout(2500)
        mark("end", 1.0, "page")
        page_video = page.video
        await page.close(); await helper.close()
        await ctx.close()
        shutil.move(await popup_video.path(), OUT + "/popup.webm")
        shutil.move(await page_video.path(), OUT + "/page.webm")
    srv.terminate()
    json.dump(marks, open(OUT + "/marks.json", "w"), ensure_ascii=False, indent=1)
    print(json.dumps(marks, ensure_ascii=False))

asyncio.run(main())
