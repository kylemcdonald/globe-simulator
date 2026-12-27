"""Compare appearance via distributions of local contrast and multiscale patches."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from download import ROOT, sites
from learn import visible


def signature(image):
    # Remove patch mean so the patch score responds to shape rather than tone.
    # The evaluation projections, patches and scales differ from synthesis.
    rng = np.random.default_rng(1703)
    directions = rng.normal(size=(9 * 9, 64)).astype("f")
    directions -= directions.mean(0)
    directions /= np.linalg.norm(directions, axis=0)
    intensity = np.sort(image[::4, ::4].flatten())
    patches = []
    grad = []
    for step in [1, 2, 4, 8, 16, 32]:
        m = 3200 // step
        a = cv2.resize(image, (m, m), interpolation=cv2.INTER_AREA)
        x, y = rng.integers(0, m - 8, size=(2, 4096))
        p = np.lib.stride_tricks.sliding_window_view(a, (9, 9))[y, x].reshape(-1, 81)
        projected = p @ directions
        projected.sort(axis=0)
        patches.append(projected[::4])
        delta = np.abs(np.diff(a, axis=1))
        grad.append(
            np.sort(delta.flatten())[np.linspace(0, delta.size - 1, 1024).astype(int)]
        )
    return intensity, np.stack(patches), np.stack(grad)


def compare(a, b):
    dist = [np.abs(i - j) for i, j in zip(a, b)]
    return np.array([d.mean() for d in dist] + list(dist[1].mean((1, 2))))


def run(args):
    measures = {}
    sets = [args.baseline, args.current]
    cv2.setNumThreads(2)
    for row in sites():
        k = row["key"]
        if args.scenes and k not in args.scenes:
            continue
        real = signature(visible(ROOT / k).mean(-1) * 255)
        scores = []
        for source in sets:
            rgb = cv2.imread(str(source / (k + "-simulation.png")))
            scores.append(compare(real, signature(rgb.mean(-1, dtype="f"))))
        measures[k] = np.stack(scores).round(5).tolist()
        print(k, np.array(scores)[:, :3].round(2).tolist(), flush=True)
    report = {
        "metrics": [
            "tone",
            "patch",
            "gradient",
            "p10",
            "p20",
            "p40",
            "p80",
            "p160",
            "p320",
        ],
        "scenes": measures,
    }
    for split in ("train", "dev", "test", "audit"):
        rows = [
            measures[r["key"]]
            for r in sites()
            if r["split"] == split and r["key"] in measures
        ]
        if rows:
            report[split] = np.mean(rows, axis=0).round(5).tolist()
            print(split, np.array(report[split]).round(3), flush=True)
    if not args.scenes:
        (ROOT / "public" / "appearance.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline", type=Path, required=True)
    p.add_argument("--current", type=Path, default=ROOT / "public")
    p.add_argument("--scenes", nargs="+")
    run(p.parse_args())
