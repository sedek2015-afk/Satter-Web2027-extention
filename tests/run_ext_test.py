"""Load the extension in Chromium, open the test page, and record what gets hidden.

Outputs (OUT dir): full-page screenshots for each settings preset, video frames while playing,
after pause+seek, popup screenshots (dark/light) and report.json.
Usage: python3 tests/run_ext_test.py SITE_DIR OUT_DIR
"""
import asyncio, json, os, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
PRESETS = {
    "women_balanced": {},
    "women_strict": {"strictness": 75},
    "men": {"targets": {"women": False, "men": True}},
    "women_pixel_face": {"mode": "face", "style": "pixel", "grayscale": False},
}

async def run_preset(p, name, override, report):
    prof = f"/tmp/satter-prof-{name}"
    subprocess.run(["rm", "-rf", prof])
    # channel="chromium": full Chromium in new headless mode (the default headless shell can't load extensions)
    ctx = await p.chromium.launch_persistent_context(prof, headless=True, channel="chromium", viewport={"width": 1400, "height": 1000},
        args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}",
              "--autoplay-policy=no-user-gesture-required"])   # no GPU on CI: WASM is faster than software WebGPU
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker", timeout=30000)
    eid = sw.url.split("/")[2]
    pop = await ctx.new_page()
    await pop.goto(f"chrome-extension://{eid}/popup.html")
    await pop.evaluate("async (o) => { const s = await satrLoad(); await chrome.storage.local.set({satr: satrMerge(s, o)}); }", override)
    await pop.close()
    page = await ctx.new_page()
    await page.goto("http://localhost:8765/index.html")
    t0 = time.time(); n = 0; total = await page.evaluate("document.images.length")
    # the extension only analyses images near the viewport (like a reader scrolling), so scroll through the page
    step = 0
    while time.time() - t0 < 600:   # CI has no GPU: WASM on a shared CPU is slow
        n = await page.evaluate("document.querySelectorAll('img[data-satr-ok]').length")
        if n >= total: break
        await page.evaluate("(y) => window.scrollTo(0, y)", step * 500); step = (step + 1) % 12
        await asyncio.sleep(3)
    await page.evaluate("window.scrollTo(0, 0)")
    await asyncio.sleep(8)
    hidden_imgs = await page.evaluate("""[...document.images].map(i => ({name: i.closest('figure').querySelector('figcaption').textContent,
        replaced: i.src.startsWith('blob:'), whole: i.hasAttribute('data-satr-whole')}))""")
    await page.screenshot(path=f"{OUT}/{name}_page.png", full_page=True)
    vids = await page.query_selector_all("video")
    vinfo = []
    for i, v in enumerate(vids):
        await v.scroll_into_view_if_needed(); await asyncio.sleep(6)
        await v.screenshot(path=f"{OUT}/{name}_video{i+1}_playing.png")
        await page.evaluate("(i) => { const v = document.querySelectorAll('video')[i]; v.pause(); v.currentTime = 7.5; }", i)
        await asyncio.sleep(10)
        await v.screenshot(path=f"{OUT}/{name}_video{i+1}_paused_seek.png")
        vinfo.append(await page.evaluate("(i) => document.querySelectorAll('video')[i].hasAttribute('data-satr-whole')", i))
        await page.evaluate("(i) => document.querySelectorAll('video')[i].play()", i)
    report[name] = {"images_done": n, "images_total": total, "images": hidden_imgs, "video_whole_after_seek": vinfo,
                    "seconds": round(time.time() - t0)}
    if name == "women_balanced":
        for scheme in ("dark", "light"):
            pg = await ctx.new_page(); await pg.emulate_media(color_scheme=scheme)
            await pg.set_viewport_size({"width": 392, "height": 1600})
            await pg.goto(f"chrome-extension://{eid}/popup.html"); await asyncio.sleep(3)
            await pg.evaluate("document.body.style.maxHeight='none'; document.querySelector('details').open=true")
            h = await pg.evaluate("document.body.scrollHeight"); await pg.set_viewport_size({"width": 392, "height": h})
            await pg.screenshot(path=f"{OUT}/popup_{scheme}.png")
            report["backend"] = await pg.evaluate("document.querySelector('#backend').textContent")
    await ctx.close()

async def main():
    srv = subprocess.Popen(["python3", "-m", "RangeHTTPServer", "8765"], cwd=SITE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    report = {}
    try:
        async with async_playwright() as p:
            for name, o in PRESETS.items():
                print("preset", name, flush=True)
                await run_preset(p, name, o, report)
    finally:
        srv.terminate()
    # ground truth from file names: _wm = women and men in the photo, _w = women only
    def hit(preset, cond):
        imgs = report.get(preset, {}).get("images", [])
        sel = [i for i in imgs if cond(i["name"])]
        return sum(1 for i in sel if i["replaced"] or i["whole"]), len(sel)
    allp = lambda n: True
    wm = lambda n: n.rsplit(".", 1)[0].endswith("_wm")
    w = lambda n: n.rsplit(".", 1)[0].endswith("_w")
    summary = {
        "women_balanced": hit("women_balanced", allp),
        "women_strict": hit("women_strict", allp),
        "men_hit_photos_with_men": hit("men", wm),
        "men_false_alarm_women_only": hit("men", w),
    }
    report["summary"] = summary
    json.dump(report, open(f"{OUT}/report.json", "w"), ensure_ascii=False, indent=1)
    for k, (a, b) in summary.items(): print(f"{k}: {a}/{b}")
    wb, nb = summary["women_balanced"]; ws, ns = summary["women_strict"]; mh, nm = summary["men_hit_photos_with_men"]
    ok = nb and wb >= 0.8 * nb and ws == ns and mh >= 0.7 * nm
    sys.exit(0 if ok else 1)

asyncio.run(main())
