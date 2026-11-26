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


def staff_golden(out: Path, debug, predictions, found) -> None:
    """Stage 3 checkpoint: notes with stems, bar lines, staff anchors and resampled staffs."""
    from homr import staff_detection as sd
    from homr.bar_line_detection import detect_bar_lines
    from homr.note_detection import combine_noteheads_with_stems

    fragments = break_wide_fragments(found.staff_fragments)
    with_stems = combine_noteheads_with_stems(found.noteheads, found.stems_rest)
    unit = float(np.median([n.notehead.size[1] for n in with_stems]))
    heads = [n.notehead for n in with_stems]
    stems = [n.stem for n in with_stems if n.stem is not None]
    candidates = [
        line
        for line in found.bar_lines
        if not line.is_overlapping_with_any(heads) and not line.is_overlapping_with_any(stems)
    ]
    bar_lines = detect_bar_lines(candidates, unit)
    clef_anchors = sd.find_staff_anchors(fragments, found.clefs_keys, are_clefs=True)
    other_clefs = sd.predict_other_anchors_from_clefs(clef_anchors, predictions.staff)
    anchors = list(clef_anchors)
    anchors += sd.find_staff_anchors(fragments, other_clefs, are_clefs=True)
    anchors += sd.find_staff_anchors(fragments, bar_lines, are_clefs=False)
    filtered = sd.filter_unusual_anchors(anchors)
    staffs = sd.detect_staff(debug, predictions.staff, fragments, found.clefs_keys, bar_lines, predictions.symbols)
    data = {
        "noteheadsWithStems": [
            {"notehead": rect(n.notehead.box), "stem": rect(n.stem.box) if n.stem is not None else None,
             "up": None if n.stem_direction is None else n.stem_direction.name == "UP"}
            for n in with_stems
        ],
        "unitSize": unit,
        "barLines": boxes(bar_lines),
        "clefAnchors": [rect(a.symbol.box) + [float(a.average_unit_size)] for a in clef_anchors],
        "otherClefs": boxes(other_clefs),
        "anchors": [rect(a.symbol.box) + [float(a.average_unit_size)] for a in filtered],
        "staffs": [[[float(p.x)] + [float(y) for y in p.y] + [float(p.angle)] for p in s.grid] for s in staffs],
    }
    (out / "staffs.json").write_text(json.dumps(data) + "\n")
    system_golden(out, debug, predictions, staffs)
    print(out.name, {k: len(v) if isinstance(v, list) else v for k, v in data.items()})


def lines_golden(folder: Path) -> None:
    """Five-line groups (staffs found by their lines alone) on a noisy line image."""
    from homr import staff_detection as sd

    rng = np.random.default_rng(3)
    image = np.zeros((400, 300), np.uint8)
    for top in (40, 170, 300):
        for line in range(5):
            y = top + line * 14 + int(rng.integers(-1, 2))
            image[y : y + 2, 20:280] = 1
    image[(rng.random(image.shape) < 0.04)] = 1
    image[120:126, 50:120] = 1  # a stray thick line
    zones = [range(30, 60), range(100, 130), range(200, 260)]
    groups = [sd.find_horizontal_lines(image[:, zone], 14.0) for zone in zones]
    found = sd._find_five_line_groups(image, zones, 14.0)
    cv2.imwrite(str(folder / "lines.png"), image * 255)
    data = {"zones": [[z.start, z.stop] for z in zones], "groups": [[[int(v) for v in g] for g in z] for z in groups],
            "boxes": boxes(found)}
    (folder / "lines.json").write_text(json.dumps(data) + "\n")


_transformer = None


def transformer():
    """homr's transformer on the CPU (fp32 models), as homr runs it without a GPU."""
    global _transformer
    if _transformer is None:
        from homr.transformer.configs import Config
        from homr.transformer.staff2score import Staff2Score

        config = Config()
        config.use_gpu_inference = False
        _transformer = Staff2Score(config)
    return _transformer


def system_golden(out: Path, debug, predictions, staffs) -> None:
    """Stage 4 checkpoint: braces, systems, their repair and the staff images for the transformer."""
    from homr.brace_dot_detection import find_braces_brackets_and_grand_staff_lines, prepare_brace_dot_image
    from homr.bounding_boxes import create_rotated_bounding_boxes
    from homr.staff_parsing import prepare_staff_image
    from homr.staff_regions import StaffRegions
    from homr.system_repair import repair_systems

    brace_dot_img = prepare_brace_dot_image(predictions.symbols, predictions.staff)
    brace_dot = create_rotated_bounding_boxes(brace_dot_img, skip_merging=True, max_size=(100, -1))
    systems = find_braces_brackets_and_grand_staff_lines(debug, staffs, brace_dot)
    repaired = repair_systems(debug, systems)

    def describe(rows):
        return [[{"minY": float(s.min_y), "maxY": float(s.max_y), "grand": bool(s.is_grandstaff),
                  "points": len(s.grid)} for s in row.staffs] for row in rows]

    regions = StaffRegions(repaired)
    images = []
    index = 0
    for voice in range(max(len(row.staffs) for row in repaired)):
        for row in repaired:
            if voice >= len(row.staffs):
                continue
            image, transformed, _ = prepare_staff_image(debug, index, row.staffs[voice], predictions.preprocessed, regions)
            cv2.imwrite(str(out / f"staff-{index}.png"), image)
            symbols = transformer().predict(image)
            images.append({"file": f"staff-{index}.png", "unitSize": float(transformed.average_unit_size),
                           "grand": bool(row.staffs[voice].is_grandstaff),
                           "symbols": [[s.rhythm, s.pitch, s.lift, s.articulation, s.slur, s.position]
                                       + [float(v) for v in np.asarray(s.coordinates).reshape(-1)] for s in symbols],
                           "grid": [[float(p.x)] + [float(y) for y in p.y] for p in transformed.grid]})
            index += 1
    data = {"braceDot": boxes(brace_dot), "systems": describe(systems), "repaired": describe(repaired), "images": images}
    (out / "systems.json").write_text(json.dumps(data) + "\n")
    print(out.name, "systems", [len(r) for r in data["repaired"]], "images", len(images))


def repair_golden(folder: Path) -> None:
    """Random pages of single and grand staffs, grouped in various ways, through repair_systems."""
    import random

    from homr.model import MultiStaff, Staff, StaffPoint
    from homr.system_repair import repair_systems

    rnd = random.Random(11)
    cases = []
    for _ in range(150):
        unit = rnd.choice([12.0, 15.0, 18.0])
        layout = [rnd.random() < 0.5 for _ in range(rnd.randint(1, 3))]
        rows = rnd.randint(1, 5)
        flat = []
        y = 50.0
        for _row in range(rows):
            for grand in layout:
                parts = 2 if grand else 1
                staff_ys = []
                for k in range(parts):
                    staff_ys.append([y + i * unit for i in range(5)])
                    y += 4 * unit + rnd.choice([4, 5, 6, 7]) * unit * (1 if k + 1 < parts else 0)
                x0 = rnd.choice([100, 110, 160])
                x1 = rnd.choice([400, 450])
                grid = []
                for x in range(x0, x1, 10):
                    ys = [round(v + rnd.uniform(-0.3, 0.3), 1) for line in staff_ys for v in line]
                    grid.append(StaffPoint(float(x), sorted(ys), 0.0))
                staff = Staff(grid)
                staff.is_grandstaff = grand
                if grand and rnd.random() < 0.3:
                    upper, lower = staff.split()
                    flat.extend([upper, lower])
                else:
                    flat.append(staff)
                y += rnd.choice([6, 7, 9, 12]) * unit
            y += rnd.choice([0, 2, 6]) * unit
        systems = []
        i = 0
        while i < len(flat):
            size = rnd.choice([1, 1, 2, len(layout)])
            systems.append(MultiStaff(flat[i : i + size], []))
            i += size
        index = {id(s): k for k, s in enumerate(flat)}

        def dump(rows):
            return [[{"grand": bool(s.is_grandstaff), "points": len(s.grid), "minY": float(s.min_y),
                      "source": index.get(id(s), -1)} for s in r.staffs] for r in rows]

        before = dump(systems)
        staffs_in = [[[float(p.x)] + [float(v) for v in p.y] for p in s.grid] for s in flat]
        repaired = repair_systems(Debug(np.zeros((10, 10, 3), np.uint8), "x", False), systems)
        cases.append({"staffs": staffs_in, "grand": [bool(s.is_grandstaff) for s in flat],
                      "systems": [[index[id(s)] for s in r.staffs] for r in systems],
                      "before": before, "after": dump(repaired)})
    (folder / "repair.json").write_text(json.dumps(cases) + "\n")


def opencv_golden(folder: Path) -> None:
    """Random inputs for the OpenCV functions the staff images use (opencv.json)."""
    rng = np.random.default_rng(5)
    resize, warp, fill, delaunay = [], [], [], []
    for _ in range(40):
        h, w = (int(v) for v in rng.integers(2, 40, 2))
        image = rng.integers(0, 256, (h, w), dtype=np.uint8)
        size = (int(rng.integers(1, 80)), int(rng.integers(1, 80)))
        if rng.random() < 0.2:
            size = (w // 2 or 1, h // 2 or 1) if w > 1 and h > 1 else size
        resize.append({"image": image.tolist(), "size": size, "out": cv2.resize(image, size).tolist()})
    for _ in range(40):
        h, w = (int(v) for v in rng.integers(5, 40, 2))
        image = rng.integers(0, 256, (h, w), dtype=np.uint8)
        src = np.float32(rng.uniform(0, max(w, h), (3, 2)))
        dst = np.float32(src + rng.uniform(-6, 6, (3, 2)))
        m = cv2.getAffineTransform(src, dst)
        size = (int(rng.integers(5, 40)), int(rng.integers(5, 40)))
        out = cv2.warpAffine(image, m, size, flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=1)
        warp.append({"image": image.tolist(), "src": src.tolist(), "dst": dst.tolist(), "m": m.reshape(-1).tolist(),
                     "size": size, "out": out.tolist()})
    for _ in range(60):
        h, w = (int(v) for v in rng.integers(3, 30, 2))
        mask = np.zeros((h, w), np.uint8)
        pts = rng.integers(-3, max(w, h) + 3, (3, 2)).astype(np.int32)
        cv2.fillConvexPoly(mask, pts, 255)
        fill.append({"size": [w, h], "points": pts.tolist(), "out": mask.tolist()})
    for _ in range(30):
        width = int(rng.integers(100, 900))
        height = int(rng.integers(60, 200))
        lines = []
        for y in range(2, height - 2, max(1, height // 6)):
            line = [(0, y + int(rng.integers(-3, 4)))]
            line += [(x, y + int(rng.integers(-3, 4))) for x in range(2, width, 80)]
            line.append((width, line[-1][1]))
            lines.append(line)
        lines.insert(0, [(0, 0), (width, 0)])
        lines.append([(0, height), (width, height)])
        points = np.float32(np.concatenate(lines))
        rect = cv2.boundingRect(points.reshape(-1, 1, 2))
        rect = (rect[0] - 10, rect[1] - 10, rect[2] + 20, rect[3] + 20)
        subdiv = cv2.Subdiv2D(rect)
        for point in points:
            subdiv.insert((float(point[0]), float(point[1])))
        delaunay.append({"rect": rect, "points": points.tolist(), "triangles": subdiv.getTriangleList().tolist()})
    data = {"resize": resize, "warp": warp, "fill": fill, "delaunay": delaunay}
    (folder / "opencv.json").write_text(json.dumps(data) + "\n")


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
    staff_golden(out, debug, predictions, found)
    print(image_path.name, {k: len(v) for k, v in data.items()})
    print(image_path.name, meta)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    make_desk(folder)
    noise_golden(folder)
    lines_golden(folder)
    repair_golden(folder)
    opencv_golden(folder)
    for path in sorted(folder.iterdir()):
        if path.suffix.lower() in (".png", ".jpg") and path.is_file() and not path.name.startswith(("noise.", "lines.")):
            golden(path)
