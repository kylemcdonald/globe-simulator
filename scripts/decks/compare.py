"""Compare the original and revised cloud decks from orbit and at 16 km."""

import argparse
import subprocess
from pathlib import Path

import cv2
import numpy as np
from capture import HELD_OUT, LIGHTS, OUT, capture, instrument, stage, view
from evaluate import by_altitude, measure

BASELINE = "6ed7eff"
SIDE = 512
PATHS = 8192
REVIEW = OUT / "review"

# Wider views from the two Pacific regression tests and the South Atlantic
# shot in the earlier film. Use the same pixel footprint as the original reports.
ORBIT = {
    "north": {
        "camera": [
            30.511614,
            -151.335822,
            1089.025,
            12.043966,
            -11.715222,
            5.134964,
            35,
        ],
        "options": {
            "sensor": 1.09769308,
            "mapOrigin": [33.014583, -155.578011],
            "stops": -2.994475,
        },
    },
    "date": {
        "camera": [
            35.991567,
            -177.785354,
            912.879,
            10.923505,
            -42.681676,
            -7.270140,
            35,
        ],
        "options": {
            "sensor": 1.09769308,
            "mapOrigin": [38.005235, -170.445339],
            "stops": -2.510458,
        },
    },
    "angola": {
        "camera": [-20, 5, 120, 45, 30, 0, 35],
        "sun": [0, -40],
        "utc": "2025-03-26T09:00:00Z",
        "options": {"sensor": 36 / 35, "stops": -2.55},
    },
}


def baseline(file):
    return subprocess.check_output(["git", "show", f"{BASELINE}:app/{file}"], text=True)


def edit(file, mode, compare):
    def change(source):
        if mode == "original":
            source = baseline(file)
        if compare and file == "earth.frag":
            source = instrument(source, network=mode == "preview", features=False)
        return source

    return file, change


def render(mode, bind, reuse, out):
    # Run the historical shaders through the same camera, canvas and
    # weather loader without switching the working tree to another commit.
    dest = OUT / mode
    dest.mkdir(exist_ok=True)
    compare = not reuse
    edits = [
        edit(file, mode, compare) for file in ("renderer.js", "passes.js", "earth.frag")
    ]
    if mode == "revised" and reuse:
        return
    with stage(edits=edits, bind=bind) as shot:
        for name in HELD_OUT:
            key = f"{name}-0"
            if compare:
                capture(
                    shot,
                    dest,
                    name,
                    [0],
                    SIDE,
                    volume=mode != "preview",
                    features=False,
                )
                if mode != "preview":
                    subprocess.run(
                        [
                            str(OUT / "trace"),
                            str(dest / f"{name}.u8"),
                            str(dest / f"{key}.f32"),
                            *map(str, [SIDE, PATHS, *LIGHTS[0]]),
                        ],
                        check=True,
                    )
            if mode != "revised":
                color = shot(**view(name, 0, 1024))
                if not cv2.imwrite(str(out / f"{name}-{mode}.png"), color):
                    raise OSError("Cannot save globe image")
                orbit = shot(id=0, size=[2355, 1359], **ORBIT[name])
                if not cv2.imwrite(
                    str(out / f"{name}-{mode}-orbit.webp"),
                    orbit,
                    [cv2.IMWRITE_WEBP_QUALITY, 95],
                ):
                    raise OSError("Cannot save orbital image")


def images(name, out):
    def radiance(folder):
        return np.load(OUT / f"{folder}/{name}-0.npy")[:, :, 0]

    def reference(folder):
        return (
            np.fromfile(OUT / f"{folder}/{name}-0.f32", "f")
            .reshape(SIDE, SIDE, 4)[:, :, :3]
            .sum(2)
        )

    layers = {
        "before": radiance("original"),
        "oldtrace": reference("original"),
        "shape": radiance("revised"),
        "net": radiance("preview"),
        "trace": reference("revised"),
    }
    for label, layer in layers.items():
        display = (np.sqrt(np.clip(layer * 2.75, 0, 1)) * 255).astype(np.uint8)
        if not cv2.imwrite(str(out / f"{name}-{label}.png"), display):
            raise OSError(f"Cannot save {name} {label}")


def report(out):
    labels = {"north": "North Pacific", "angola": "SE Atlantic", "date": "Date Line"}
    table = []
    total = 0
    for place in HELD_OUT:
        count, old, new = measure(place)
        total += count
        table.append(
            f'<tr id="{place}"><td>{labels[place]}</td><td>{old:.5f}</td>'
            f"<td>{new:.5f}</td><td>{1 - new / old:.1%}</td></tr>"
        )
    for label, count, old, new in by_altitude():
        table.append(
            f"<tr><td>{label}</td><td>{old:.5f}</td>"
            f"<td>{new:.5f}</td><td>{1 - new / old:.1%}</td></tr>"
        )
    template = Path(__file__).with_name("index.html").read_text()
    html = template.replace("<!--results-->", "\n".join(table))
    (out / "index.html").write_text(html.replace("<!--count-->", f"{total:,}"))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bind", default="127.0.0.1")
    p.add_argument("--out", type=Path, default=REVIEW)
    p.add_argument(
        "--reuse",
        action="store_true",
        help="Reuse previously traced 512 px comparisons",
    )
    args = p.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    for variant in ("original", "revised", "preview"):
        render(variant, args.bind, args.reuse, args.out)
    for place in HELD_OUT:
        images(place, args.out)
    report(args.out)
