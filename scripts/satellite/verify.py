"""Check that the downloaded scenes, default PNG frames and browser measurements agree."""

import json
from collections import defaultdict

import cv2
import numpy as np
from download import BANDS, PRODUCTS, ROOT, sites
from evaluate import compare
from learn import target, visible
from pack import check_gps
from PIL import Image


def diagram(path, brightness, observed):
    """Summarize 10 m agreement in 100 m display cells, with no RGB imagery."""
    labels = (brightness > 0.38).astype(np.uint8) + 2 * (observed > 0.38).astype(
        np.uint8
    )
    colors = np.array(
        [[16, 24, 36], [255, 166, 98], [92, 182, 255], [235, 240, 243]], dtype=np.uint8
    )
    pixels = cv2.resize(colors[labels], (320, 320), interpolation=cv2.INTER_AREA)
    Image.fromarray(pixels).save(path)


def footprint(brightness, observed):
    # Use the same fixed threshold as the bright-fraction training target.
    # This measures bright area and misses some thin clouds.
    a = brightness > 0.38
    b = observed > 0.38
    union = np.count_nonzero(a | b)
    overlap = np.count_nonzero(a & b) / union if union else 1.0
    return {
        "mae10": float(255 * np.abs(brightness - observed).mean()),
        "iou": overlap,
        "bright": float(a.mean() * 100),
        "reference": float(b.mean() * 100),
        "area_error": float(abs(a.mean() - b.mean()) * 100),
    }


def red(path, aligned):
    # CPU copy of the two visual red-band comparisons. Interpolate all
    # 40 km first, preserving the half-texel registration at the crop.
    layers = np.fromfile(path, np.uint8).reshape(5, 160, 160, 4)
    field = layers[2, :, :, 3 if aligned else 2].astype("f") / 255
    view = cv2.resize(field, (4000, 4000), interpolation=cv2.INTER_LINEAR)[
        400:-400, 400:-400
    ]
    return np.rint(255 * (view if aligned else np.sqrt(view))) / 255


def check():
    static = ROOT / "public"
    report = json.loads((static / "metrics.json").read_text())
    assert report["images"]
    areas = defaultdict(set)
    diagrams = []
    splits = defaultdict(list)
    for s in sites():
        key = s["key"]
        areas[s["area"]].add(s["split"])
        folder = ROOT / key
        for field in [
            "neighbor",
            "ice_neighbor",
            *PRODUCTS.values(),
            *[f"B{band:02d}" for band in BANDS],
        ]:
            with np.load(folder / (field + ".npz")) as d:
                assert "_G18_" in str(d["url"]) and d["values"].size
        assert (static / (key + ".bin")).stat().st_size == 160 * 160 * 20
        frame = cv2.imread(str(static / (key + "-simulation.png")))
        assert frame.shape == (3200, 3200, 3)
        y = frame.mean(-1)
        y /= 255

        def pool(a, n):
            size = a.shape[0] // n
            return a.reshape(n, size, n, size).mean((1, 3))

        stats = compare(
            np.stack([pool(y, 128), pool(y * y, 128), pool(pool(y, 640) ** 2, 128)]),
            target(folder),
        )
        for k, v in stats.items():
            expected = report["scenes"][key]["simulated"][k]
            assert abs(expected - v) < 1e-5, (key, k, expected, v)
        observed = visible(folder).mean(-1)
        splits[s["split"]].append(key)
        path = ROOT / "staging" / (key + "-overlap.png")
        diagram(path, y, observed)
        diagrams.append(path)
        scores = report["scenes"][key]
        scores["simulated"].update(footprint(y, observed))
        for mode in ["red", "aligned"]:
            a = red(static / (key + ".bin"), mode == "aligned")
            # The CPU and GPU interpolate and round slightly differently.
            error = 255 * np.abs(pool(a, 32) - pool(observed, 32)).mean()
            assert abs(error - scores[mode]["mae1k"]) < 0.12, (
                key,
                mode,
                error,
                scores[mode]["mae1k"],
            )
            scores[mode].update(footprint(a, observed))
    assert all(len(x) == 1 for x in areas.values())
    for group, keys in splits.items():
        for method in ["red", "aligned", "simulated"]:
            extra = {
                metric: round(
                    float(np.mean([report["scenes"][k][method][metric] for k in keys])),
                    4,
                )
                for metric in ["mae10", "iou", "bright", "reference", "area_error"]
            }
            report[group][method].update(extra)
            print(group, method, extra, flush=True)
    check_gps(diagrams)
    for path in diagrams:
        path.replace(static / path.name)
    report["diagrams"] = True
    out = ROOT / "staging" / "metrics.json"
    out.write_text(json.dumps(report, indent=2, allow_nan=False))
    out.replace(static / "metrics.json")
    print(
        len(areas), "regions. All source files and saved simulation metrics verified."
    )


if __name__ == "__main__":
    check()
