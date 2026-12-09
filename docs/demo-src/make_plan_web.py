"""Build the compose plan for the extension demo from marks.json."""
import json, sys
rec = sys.argv[1]; cards = sys.argv[2]; out = sys.argv[3]
marks = json.load(open(f"{rec}/marks.json"))
items = [{"still": f"{cards}/web_title.png", "dur": 4.5}, {"still": f"{cards}/web_install.png", "dur": 5.5}]
for f in ("popup", "page"):
    ms = [m for m in marks if m["file"] == f]
    for a, b in zip(ms, ms[1:]):
        if b["t"] - a["t"] > 0.3:
            items.append({"video": f"{rec}/{f}.webm", "start": a["t"], "end": b["t"], "speed": a["speed"]})
items.append({"still": f"{cards}/web_end.png", "dur": 5})
json.dump({"size": [1280, 800], "out": out, "items": items}, open(f"{rec}/plan.json", "w"), indent=1)
print(len(items), "pieces")
