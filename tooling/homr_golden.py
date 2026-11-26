"""Writes intermediate results of homr 0.7.1 as reference data for the Rust port (native-omr).

Run with the Python environment that has `homr[cpu]==0.7.1` and its models (setup-notes-ocr.ps1):

    python tooling/homr_golden.py native-omr/tests/fixtures

For every fixture image `<name>.png|jpg` it writes `<name>.golden/`:
- `meta.json`: crop offset and image sizes
- `cropped.png`: after autocrop, only when something was cut away
- `clahe.png`: resized to 1920 px width and contrast-adjusted (grayscale), the segmentation input
- `classes.png`: segmentation result, one class per pixel (0 background, 1 stems/rests,
  2 noteheads, 3 clefs/keys, 4 staff, 5 symbols)
- `contours.json`: OpenCV contours (RETR_TREE, CHAIN_APPROX_SIMPLE) of the strengthened staff
  mask and the notehead mask, with minAreaRect and fitEllipse per contour (geometry parity)
- `symbols.json`: homr's symbol boxes after noise filtering (stage 2 checkpoint): noteheads,
  staff fragments (also after break_wide_fragments), clefs/keys, stems/rests, bar lines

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
from homr.debug import Debug
from homr.main import predict_symbols
from homr.model import InputPredictions
from homr.noise_filtering import filter_predictions
from homr.segmentation.inference_segnet import inference
from homr.staff_detection import break_wide_fragments, make_lines_stronger


def rect(box) -> list:
    """An OpenCV RotatedRect as [cx, cy, w, h, angle]."""
    (cx, cy), (w, h), angle = box
    return [float(cx), float(cy), float(w), float(h), float(angle)]


def contour_data(mask) -> list:
    # fitEllipse perturbs degenerate point sets with cv::theRNG(); seed 0 is its initial state.
    cv2.setRNGSeed(0)
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    result = []
    for i, c in enumerate(contours):
        entry = {
            "points": c.reshape(-1, 2).tolist(),
            "parent": int(hierarchy[0][i][3]),
            "minAreaRect": rect(cv2.minAreaRect(c)),
        }
        if len(c) >= 5:
            entry["fitEllipse"] = rect(cv2.fitEllipse(c))
        result.append(entry)
    return result


def boxes(items) -> list:
    return [rect(b.box) for b in items]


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


def noise_golden(folder: Path) -> None:
    """A staff mask with noisy areas and homr's noise mask for it (noise.png, noise.mask.png)."""
    from homr.noise_filtering import create_noise_grid

    rng = np.random.default_rng(7)
    staff = np.zeros((300, 420), np.uint8)
    staff[::11, :] = 1
    staff[20:90, 30:160] = rng.integers(0, 2, (70, 130))
    staff[200:260, 300:400] = rng.integers(0, 2, (60, 100)) * rng.integers(0, 2, (60, 100))
    mask = create_noise_grid(255 * staff, Debug(staff, "noise", False))
    cv2.imwrite(str(folder / "noise.staff.png"), staff * 255)
    cv2.imwrite(str(folder / "noise.mask.png"), mask if mask is not None else np.full_like(staff, 255))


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

    # Stage 2 checkpoint: the same steps as homr's load_and_preprocess_predictions/predict_symbols.
    predictions = InputPredictions(
        original=resized,
        preprocessed=clahe,
        notehead=notehead.astype(np.uint8),
        symbols=symbols.astype(np.uint8),
        staff=staff.astype(np.uint8),
        clefs_keys=clefs.astype(np.uint8),
        stems_rest=stems.astype(np.uint8),
    )
    debug = Debug(resized, str(image_path), False)
    predictions = filter_predictions(predictions, debug)
    predictions.staff = make_lines_stronger(predictions.staff, (1, 2))
    (out / "contours.json").write_text(
        json.dumps({"staff": contour_data(predictions.staff), "notehead": contour_data(predictions.notehead)})
    )
    cv2.setRNGSeed(0)
    found = predict_symbols(debug, predictions)
    data = {
        "noteheads": boxes(found.noteheads),
        "staffFragments": boxes(found.staff_fragments),
        "brokenStaffFragments": boxes(break_wide_fragments(found.staff_fragments)),
        "clefsKeys": boxes(found.clefs_keys),
        "stemsRest": boxes(found.stems_rest),
        "barLines": boxes(found.bar_lines),
    }
    (out / "symbols.json").write_text(json.dumps(data) + "\n")
    print(image_path.name, {k: len(v) for k, v in data.items()})
    print(image_path.name, meta)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    make_desk(folder)
    noise_golden(folder)
    for path in sorted(folder.iterdir()):
        if path.suffix.lower() in (".png", ".jpg") and path.is_file() and not path.name.startswith("noise."):
            golden(path)
