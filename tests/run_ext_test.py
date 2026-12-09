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
              "--autoplay-policy=no-user-gesture-required", "--enable-unsafe-webgpu"])
    sw = ctx.service_workers[0] if ctx.service_workers else await ctx.wait_for_event("serviceworker", timeout=30000)
    eid = sw.url.split("/")[2]
    pop = await ctx.new_page()
    await pop.goto(f"chrome-extension://{eid}/popup.html")
    await pop.evaluate("async (o) => { const s = await satrLoad(); await chrome.storage.local.set({satr: satrMerge(s, o)}); }", override)
    await pop.close()
    page = await ctx.new_page()
    await page.goto("http://localhost:8765/index.html")
    t0 = time.time(); n = 0; total = await page.evaluate("document.images.length")
    while time.time() - t0 < 300:
        n = await page.evaluate("document.querySelectorAll('img[data-satr-ok]').length")
        if n >= total: break
        await asyncio.sleep(2)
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
    json.dump(report, open(f"{OUT}/report.json", "w"), ensure_ascii=False, indent=1)
    wb = report.get("women_balanced", {})
    replaced = sum(1 for i in wb.get("images", []) if i["replaced"] or i["whole"])
    print(f"balanced: hidden in {replaced}/{wb.get('images_total')} photos")
    sys.exit(0 if wb.get("images_total") and replaced >= 0.8 * wb["images_total"] else 1)

asyncio.run(main())
