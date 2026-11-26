"""Writes intermediate results of homr 0.7.1 as reference data for the Rust port (native-omr).

Run with the Python environment that has `homr[cpu]==0.7.1` and its models (setup-notes-ocr.ps1):

    python tooling/homr_golden.py native-omr/tests/fixtures

For every fixture image `<name>.png|jpg` it writes `<name>.golden/`:
- `meta.json`: crop offset and image sizes
- `cropped.png`: after autocrop, only when something was cut away
- `clahe.png`: resized to 1920 px width and contrast-adjusted (grayscale), the segmentation input
- `classes.png`: segmentation result, one class per pixel (0 background, 1 stems/rests,
  2 noteheads, 3 clefs/keys, 4 staff, 5 symbols)

It also creates `desk.png`, a score on a desk, so that autocrop has something to cut away.
homr is AGPL-3.0; this script only calls it.
"""

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from homr import color_adjust
from homr.autocrop import autocrop_with_offset
from homr.resize import resize_image
from homr.segmentation.inference_segnet import inference


def make_desk(folder: Path) -> None:
    """A scanned score, slightly rotated, on a brown desk with a lamp gradient."""
    page = cv2.imread(str(folder / "synth.png"))
    h, w = page.shape[:2]
    canvas_h, canvas_w = int(h * 1.6), int(w * 1.4)
    yy, xx = np.mgrid[0:canvas_h, 0:canvas_w].astype(np.float32)
    shade = 0.85 + 0.15 * (xx / canvas_w)
    desk = np.stack([60 * shade, 95 * shade, 140 * shade], axis=-1).astype(np.uint8)
    center = (canvas_w / 2, canvas_h / 2)
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), 3.0, 1.0)
    matrix[0, 2] += center[0] - w / 2
    matrix[1, 2] += center[1] - h / 2
    paper = cv2.warpAffine(page, matrix, (canvas_w, canvas_h), borderValue=(0, 0, 0))
    mask = cv2.warpAffine(np.full((h, w), 255, np.uint8), matrix, (canvas_w, canvas_h))
    result = desk.copy()
    result[mask > 0] = paper[mask > 0]
    cv2.imwrite(str(folder / "desk.png"), result)


def golden(image_path: Path) -> None:
    out = image_path.with_suffix(".golden")
    out.mkdir(exist_ok=True)
    image = cv2.imread(str(image_path))
    cropped, offset = autocrop_with_offset(image)
    resized = resize_image(cropped)
    clahe = color_adjust.apply_clahe(resized)
    staff, symbols, stems, notehead, clefs = inference(
        clahe, use_gpu_inference=False, batch_size=8, step_size=320, win_size=320
    )
    classes = (stems * 1 + notehead * 2 + clefs * 3 + staff * 4 + symbols * 5).astype(np.uint8)
    if offset != (0, 0) or cropped.shape != image.shape:
        cv2.imwrite(str(out / "cropped.png"), cropped)
    cv2.imwrite(str(out / "clahe.png"), clahe)
    cv2.imwrite(str(out / "classes.png"), classes)
    meta = {
        "homr": "0.7.1",
        "input": [int(image.shape[1]), int(image.shape[0])],
        "offset": [int(offset[0]), int(offset[1])],
        "cropped": [int(cropped.shape[1]), int(cropped.shape[0])],
        "resized": [int(resized.shape[1]), int(resized.shape[0])],
        "classes": [int(classes.shape[1]), int(classes.shape[0])],
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(image_path.name, meta)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    make_desk(folder)
    for path in sorted(folder.iterdir()):
        if path.suffix.lower() in (".png", ".jpg") and path.is_file():
            golden(path)
