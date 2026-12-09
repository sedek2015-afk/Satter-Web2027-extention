"""End-to-end test of model selection, capture/labelling, dataset export, training and import.

usage: python3 tests/run_features_test.py SITE_DIR OUT_DIR
SITE_DIR comes from tests/fetch_media.py + tests/make_site.py (internet media, never committed).
Set CHROME_PATH to use a local Chrome instead of Playwright's Chromium.
Writes screenshots and summary.json to OUT_DIR; exits 1 if a check fails.
"""
import asyncio, base64, json, os, subprocess, sys, time, zipfile
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
os.makedirs(OUT, exist_ok=True)
checks = {}


def check(name, ok, detail=""):
    checks[name] = {"ok": bool(ok), "detail": detail}
    print(("PASS " if ok else "FAIL ") + name, detail)


async def wait_text(pg, sel, words, secs):
    t = ""
    for _ in range(secs):
        t = await pg.inner_text(sel)
        if any(w in t for w in words):
            break
        await asyncio.sleep(1)
    return t


async def main():
    srv = subprocess.Popen([sys.executable, "-m", "RangeHTTPServer", "8765"], cwd=SITE,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    kw = {"executable_path": os.environ["CHROME_PATH"]} if os.environ.get("CHROME_PATH") else {"channel": "chromium"}
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            "/tmp/satter-features-prof", headless=True, viewport={"width": 1200, "height": 900}, accept_downloads=True,
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"], **kw)
        sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker")
        base = "chrome-extension://" + sw.url.split("/")[2]
        pg = await ctx.new_page()
        await pg.goto(base + "/models.html")
        await pg.wait_for_selector(".opt")
        await asyncio.sleep(1)
        await pg.screenshot(path=f"{OUT}/1_models.png", full_page=True)

        # --- capture: right-click target on an image and on a playing video of the test page
        tp = await ctx.new_page()
        await tp.goto("http://localhost:8765/index.html")
        await asyncio.sleep(5)
        cap = "async(u)=>{const [t]=await chrome.tabs.query({url:u});return await chrome.tabs.sendMessage(t.id,{type:'satterCapture'});}"
        await tp.evaluate("document.querySelector('img').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))")
        r = await pg.evaluate(cap, "http://localhost:8765/*")
        check("capture_image", r.get("ok") and r.get("dataUrl", "").startswith("data:image"), r.get("source", r.get("error", "")))
        await tp.evaluate("document.querySelector('video').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}))")
        r = await pg.evaluate(cap, "http://localhost:8765/*")
        check("capture_video_frame", r.get("ok") and r.get("dataUrl", "").startswith("data:image"), r.get("source", r.get("error", "")))
        await tp.close()

        # --- labelling: every test photo goes through the label page (same path as the right-click menu)
        photos = sorted(f for f in os.listdir(SITE) if f.endswith(".jpg"))
        items = []
        for f in photos:
            b = base64.b64encode(open(os.path.join(SITE, f), "rb").read()).decode()
            items.append({"ok": True, "dataUrl": "data:image/jpeg;base64," + b, "source": f})
        await pg.evaluate("(it)=>chrome.storage.session.set({label_ci: it})", items)
        lp = await ctx.new_page()
        await lp.goto(base + "/label.html?k=label_ci")
        saved = 0
        for i, f in enumerate(photos):
            try:
                await lp.wait_for_selector(".face", timeout=120000)
            except Exception:
                print("no face found in", f)
                await lp.click("#skip")
                continue
            await asyncio.sleep(0.8)
            if f.endswith("_w.jpg"):        # ground truth from the file name: women only
                await lp.click("#allW")
            if i == 0:
                await lp.screenshot(path=f"{OUT}/2_label.png", full_page=True)
            saved += await lp.locator(".face").count()
            await lp.click("#save")
            await asyncio.sleep(1.5)
        check("label_saved_faces", saved >= 6, f"{saved} faces from {len(photos)} photos")

        await pg.bring_to_front()
        await pg.click('.tabs button[data-tab="data"]')
        await asyncio.sleep(1.5)
        nw, nm = int(await pg.inner_text("#nWomen")), int(await pg.inner_text("#nMen"))
        check("dataset_counts", nw > 0 and nm > 0, f"women={nw} men={nm}")
        await pg.screenshot(path=f"{OUT}/3_data.png", full_page=True)

        async with pg.expect_download() as dl:
            await pg.click("#exportZip")
        zpath = f"{OUT}/satter-dataset.zip"
        await (await dl.value).save_as(zpath)
        z = zipfile.ZipFile(zpath)
        pngs = [n for n in z.namelist() if n.endswith(".png")]
        check("zip_export", len(pngs) == nw + nm and "satter-dataset/samples.json" in z.namelist(), f"{len(pngs)} crops")
        z.extractall("/tmp/satter-ci-ds")

        # --- train on the exported folder with the trainer, then import the result
        tuned = f"{OUT}/my_gender.onnx"
        t0 = time.time()
        tr = subprocess.run([sys.executable, os.path.join(ROOT, "trainer/satter_train.py"), "/tmp/satter-ci-ds/satter-dataset",
                             "--out", tuned, "--name", "مدرَّب على صور الاختبار", "--epochs", "15"],
                            capture_output=True, text=True, cwd=os.path.join(ROOT, "trainer"))
        print(tr.stdout[-1500:], tr.stderr[-1500:])
        check("train", tr.returncode == 0 and os.path.exists(tuned), f"{time.time()-t0:.0f}s")
        meta = json.load(open(tuned.replace(".onnx", ".json"))) if os.path.exists(tuned.replace(".onnx", ".json")) else {}

        await pg.click('.tabs button[data-tab="models"]')
        await pg.set_input_files("#impFile", tuned)
        t = await wait_text(pg, "#impMsg", ["تم استيراد", "لم يُقبل"], 60)
        check("import_tuned", "تم استيراد" in t and "تقدير الجنس" in t, t)
        await pg.locator(".opt", has_text="مدرَّب").locator("input").check()
        await asyncio.sleep(1)
        models = await pg.evaluate("satrLoad().then(s=>s.models)")
        check("select_tuned", models["gender"].startswith("user:"), models["gender"])

        # a gender model in the face slot must be refused
        await pg.select_option("#impSlot", "face")
        await pg.set_input_files("#impFile", tuned)
        t = await wait_text(pg, "#impMsg", ["لم يُقبل"], 60)
        check("reject_wrong_slot", "لم يُقبل" in t, t)
        await pg.select_option("#impSlot", "auto")
        await pg.screenshot(path=f"{OUT}/4_models_tuned.png", full_page=True)

        # --- the page is processed with the selected (tuned) model
        tp = await ctx.new_page()
        await tp.goto("http://localhost:8765/index.html")
        t0 = time.time()
        n = 0
        while time.time() - t0 < 300:
            for _ in range(3):
                await tp.mouse.wheel(0, 600); await asyncio.sleep(0.3)
            await tp.evaluate("window.scrollTo(0,0)")
            n = await tp.evaluate("document.querySelectorAll('img[data-satr-ok]').length")
            if n >= len(photos):
                break
            await asyncio.sleep(3)
        await asyncio.sleep(2)
        await tp.screenshot(path=f"{OUT}/5_page_tuned.png", full_page=True)
        st = await pg.evaluate("chrome.runtime.sendMessage({target:'engine',type:'status'})")
        check("engine_uses_tuned", st.get("current", {}).get("gender", "").startswith("user:") and n >= len(photos),
              f"{n}/{len(photos)} photos processed, backend {st.get('backend')}")
        await ctx.close()
    srv.terminate()
    json.dump({"checks": checks, "trained_model": meta}, open(f"{OUT}/summary.json", "w"), ensure_ascii=False, indent=1)
    sys.exit(0 if all(c["ok"] for c in checks.values()) else 1)


asyncio.run(main())
