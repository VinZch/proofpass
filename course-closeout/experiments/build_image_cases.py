"""Generate fictional paired stimuli for SIM-07A/B with auditable byte changes."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

parser = argparse.ArgumentParser()
parser.add_argument("--output-dir", required=True, type=Path)
options = parser.parse_args()
folder = options.output_dir
folder.mkdir(parents=True, exist_ok=True)

original = Image.new("RGB", (720, 420), "#f5f4ec")
art = ImageDraw.Draw(original)
art.rectangle((28, 27, 692, 393), outline="#203445", width=3)
art.text((72, 87), "FICTIONAL CERTIFICATE - TEST ONLY", fill="#203445", font_size=23)
art.text((72, 172), "Innovation Design Challenge", fill="#203445", font_size=20)
art.text((72, 221), "Holder: STUDENT A     Result: FIRST PRIZE", fill="#203445", font_size=15)
art.text((72, 311), "Training material / no institution has issued this file", fill="#465967", font_size=13)
original.save(folder / "certificate.png", compress_level=2)
original.save(folder / "certificate-resaved.png", compress_level=9)
watermarked = ImageOps.expand(original, border=15, fill="#dcebea")
ImageDraw.Draw(watermarked).text((490, 363), "TRAINING COPY", fill="#a64b4b", font_size=17)
watermarked.save(folder / "certificate-watermarked.png")

files = {
    name: sha256((folder / name).read_bytes()).hexdigest()
    for name in ("certificate.png", "certificate-resaved.png", "certificate-watermarked.png")
}
assert len(set(files.values())) == 3
with Image.open(folder / "certificate.png") as primary, Image.open(folder / "certificate-resaved.png") as variant:
    assert primary.size == variant.size and primary.tobytes() == variant.tobytes()
manifest = {
    "synthetic": True,
    "files": files,
    "cases": [
        {"caseId": "SIM-07", "variant": "A", "file": "certificate-resaved.png", "sameDecodedPixels": True,
         "change": "相同像素，PNG 压缩参数从 2 改为 9", "expectedDisposition": "人工复核"},
        {"caseId": "SIM-07", "variant": "B", "file": "certificate-watermarked.png", "sameDecodedPixels": False,
         "change": "增加外边框并添加 TRAINING COPY 水印", "expectedDisposition": "人工复核"},
    ],
}
(folder / "index.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
