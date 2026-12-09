"""Turn a folder of ordinary photos into a face dataset for satter_train.py.

  photos/woman/*.jpg   photos where the main (largest) face is a woman
  photos/man/*.jpg     photos where the main face is a man
→ out/faces/woman/*.png, out/faces/man/*.png  (aligned 96x96 crops, same alignment as the engines)

Usage: python satter_prepare.py photos out [--face-model ../models/det_500m.onnx] [--all-faces]
--all-faces keeps every face in a photo (use only when all faces in that folder have the same gender).
"""
import argparse, os, sys, cv2
from satter_align import FaceDetector, align

ap = argparse.ArgumentParser()
ap.add_argument("src"); ap.add_argument("out")
ap.add_argument("--face-model", default=os.path.join(os.path.dirname(__file__), "..", "models", "det_500m.onnx"))
ap.add_argument("--all-faces", action="store_true")
a = ap.parse_args()
det = FaceDetector(a.face_model)
total = 0
for label in ("woman", "man"):
    d = os.path.join(a.src, label)
    if not os.path.isdir(d): continue
    od = os.path.join(a.out, "faces", label); os.makedirs(od, exist_ok=True)
    for name in sorted(os.listdir(d)):
        img = cv2.imread(os.path.join(d, name))
        if img is None: continue
        faces = det(img)
        if not faces: print("  no face:", name); continue
        if not a.all_faces:
            faces = [max(faces, key=lambda f: (f[1][2] - f[1][0]) * (f[1][3] - f[1][1]))]
        for k, (score, box, kps) in enumerate(faces):
            cv2.imwrite(os.path.join(od, f"{os.path.splitext(name)[0]}_{k}.png"), align(img, box, kps)); total += 1
print(f"{total} face crops written to {a.out}/faces")
sys.exit(0 if total else 1)
