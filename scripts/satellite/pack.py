"""Export small GOES-only controls separately from the 10 m evaluation images."""

import argparse
import json
import os
import subprocess
from pathlib import Path

import cv2
import numpy as np
import torch
from download import ROOT, sites
from fields import blur
from learn import features, load_model, visible
from PIL import Image
from pyproj import Transformer

PUBLIC = ROOT / "public"
LINK = Path("app/cloud-lab/samples")


def velocity(folder, meta, motion, band="B02"):
    """Convert a 10 minute ABI pixel displacement into local east/south m/s."""
    with np.load(folder / (band + ".npz")) as scan:
        project = Transformer.from_crs(meta["epsg"], str(scan["crs"]), always_xy=True)
        x, y = meta["x"], meta["y"]
        uv = np.asarray(project.transform([x, x + 1000, x], [y, y, y - 1000]))
        steps = np.array([scan["x"][1], scan["y"][1]])
        jacobian = (uv[:, 1:] - uv[:, :1]) / steps[:, None]
    speed = blur(motion, 3.0) @ np.linalg.inv(jacobian).T * (1000 / 600)
    return speed.astype("f")


def cirrus_velocity(folder, meta):
    """Estimate the local ice drift, checking the match in both directions."""
    frames = []
    for key in ("B04", "ice_neighbor"):
        with np.load(folder / (key + ".npz")) as scan:
            refl = np.where(scan["dqf"] <= 1, scan["values"], 0)
            value = np.nan_to_num(refl)
            frames.append(
                np.uint8(255 * np.sqrt(np.clip((value - 0.001) / 0.32, 0, 1)))
            )
    first, second = frames

    def flow(a, b):
        return cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 3, 11, 5, 5, 1.25, 0)

    forward = flow(first, second)
    backward = flow(second, first)
    y, x = np.indices(first.shape, dtype="f")
    u, v = x + forward[..., 0], y + forward[..., 1]
    reverse = cv2.remap(backward, u, v, cv2.INTER_LINEAR)
    match = cv2.remap(second, u, v, cv2.INTER_LINEAR)
    error = np.linalg.norm(forward + reverse, axis=2)
    # A flat or nearly black return gives no useful motion estimate.
    brightness = first.astype("f")
    contrast = blur(brightness**2, 2) - blur(brightness, 2) ** 2
    valid = (
        (brightness > 18)
        & (contrast > 49)
        & (error < 0.7)
        & (abs(match - brightness) < 26)
    )
    # Use the central 40 km of the 120 km ABI neighborhood.
    center = np.s_[
        len(first) // 2 - 10 : len(first) // 2 + 10,
        len(first[0]) // 2 - 10 : len(first[0]) // 2 + 10,
    ]
    if valid[center].sum() < 20:
        return None
    sign = 1 if meta["lag"] >= 0 else -1
    vectors = velocity(folder, meta, sign * forward, "B04")[center][valid[center]]
    estimate = np.median(vectors, axis=0)
    if (
        np.linalg.norm(estimate) > 65
        or np.median(np.linalg.norm(vectors - estimate, axis=1)) > 6
    ):
        return None
    return estimate.astype(float).round(2).tolist()


def vertical_profile(folder, meta, d, wind):
    """Use confident single-layer samples to constrain overlapped columns."""
    h = d["HT"]
    retrieved = d["quality"] > 0.5
    clear_ice = d["B04"] < 0.004
    low = (
        retrieved
        & (h > 0.25)
        & (h < 3.1)
        & clear_ice
        & (d["Phase"] < 2)
        & (d["B02"] > 0.065)
    )
    high = retrieved & (h > 5.4) & (d["Phase"] >= 2) & (d["B04"] > 0.005)
    # Avoid relying on just one oversampled 2 km retrieval.
    result = {}
    if low.sum() >= 192:
        result["lowKm"] = round(float(np.median(h[low])), 2)
        result["lowMps"] = np.median(wind[low], axis=0).astype(float).round(2).tolist()
    if high.sum() >= 192:
        result["iceKm"] = round(float(np.median(h[high])), 2)
        flow = cirrus_velocity(folder, meta)
        if flow is not None:
            result["iceMps"] = flow
    return result


def controls(net, d, wind):
    inputs = features(d)
    with torch.no_grad():
        y = net(torch.from_numpy(inputs[None]))[0].numpy()
    mean, sd, rough, skew, cover = y
    vis = inputs[0]
    # Restore some of the contrast lost at edges by conditional averaging.
    mean += 0.28 * (mean - blur(mean, 2.2))
    phi = cv2.GaussianBlur(d["Phase"], (0, 0), 1.5)
    ice = np.clip((phi - 1.5) / 2.5, 0, 1)
    thickness = np.clip(np.log1p(d["COD"]) / 5, 0, 1)
    # Orient procedural streaks by the local structure tensor.
    x, y = np.gradient(blur(vis, 1.2))[::-1]
    ax = blur(y * y - x * x, 6.0)
    ay = blur(-2 * x * y, 6.0)
    en = blur(x * x + y * y, 6.0) + 0.00002
    rel = d["quality"]
    # Missing cloud tops get a low marine prior of 1 km.
    h = blur(np.maximum(0.35, d["HT"]) * rel, 3.5)
    w = blur(rel, 3.5)
    h = (h + 0.05) / (w + 0.05)
    h = blur(h, 2)
    channels = [
        mean,
        sd * 5,
        rough,
        skew * 0.25 + 0.5,
        h / 18,
        thickness,
        ice,
        cover,
        0.5 + 0.5 * ax / en,
        0.5 + 0.5 * ay / en,
        d["raw"] / d["mu"],
        vis,
        d["B04"] / 0.4,
        d["B05"] / 0.8,
        (d["B07"] - 215) / 100,
        (d["B13"] - 205) / 100,
        (128 + wind[..., 0] * 2.5) / 255,
        (128 + wind[..., 1] * 2.5) / 255,
        d["B06"] / 0.6,
        0.5 + (d["B15"] - d["B13"]) / 20,
    ]
    return np.rint(
        np.clip(np.stack(channels).reshape(5, 4, *h.shape).transpose(0, 2, 3, 1), 0, 1)
        * 255
    ).astype("uint8")


def export(folder, net, refs):
    meta = json.loads((folder / "pass.json").read_text())
    key = meta["key"]
    with np.load(folder / "fields.npz") as f:
        d = dict(f)
    wind = velocity(folder, meta, d["motion"])
    maps = controls(net, d, wind)
    meta["profile"] = vertical_profile(folder, meta, d, wind)
    meta["speed"] = round(
        float(np.median(np.linalg.norm(wind[16:-16, 16:-16], axis=-1))), 1
    )
    path = PUBLIC / key
    maps.tofile(path.with_suffix(".bin"))
    staging = ROOT / "staging"
    staging.mkdir(exist_ok=True)
    if refs and not path.with_suffix(".webp").exists():
        reference = np.rint(255 * visible(folder)).astype("uint8")
        Image.fromarray(reference).save(staging / (key + ".webp"), quality=91, method=4)
    preview = PUBLIC / (key + "-small.webp")
    if refs and not preview.exists():
        preview_rgb = cv2.resize(
            visible(folder), (160, 160), interpolation=cv2.INTER_AREA
        )
        Image.fromarray(np.rint(preview_rgb * 255).astype("uint8")).save(
            staging / preview.name, quality=88
        )
    meta.pop("rgb")
    meta["height"] = round(float(np.median(maps[1, 16:-16, 16:-16, 0])) * 18 / 255, 2)
    meta["bright"] = round(float(np.mean(maps[1, 16:-16, 16:-16, 3])) / 255, 4)
    meta["frozen"] = round(float(np.mean(maps[1, 16:-16, 16:-16, 2])) / 255, 4)
    meta["depth"] = round(float(np.percentile(d["COD"][16:-16, 16:-16], 90)), 2)
    print(key, meta["height"], meta["bright"], meta["frozen"], flush=True)
    return meta


def check_gps(files):
    if not files:
        return
    subprocess.run(
        [
            "exiftool",
            "-P",
            "-overwrite_original",
            "-gps:all=",
            "-xmp:geotag=",
            "-xmp:gps*=",
            *files,
        ],
        check=True,
    )
    result = subprocess.check_output(
        [
            "exiftool",
            "-q",
            "-q",
            "-ee",
            "-a",
            "-G1",
            "-s",
            "-*gps*",
            "-*location*",
            *files,
        ]
    )
    if result.strip():
        raise ValueError("Location metadata in exported imagery")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--controls-only", action="store_true")
    args = p.parse_args()
    torch.set_num_threads(4)
    PUBLIC.mkdir(exist_ok=True)
    model = load_model()
    index = [
        export(ROOT / site["key"], model, not args.controls_only) for site in sites()
    ]
    (PUBLIC / "index.json").write_text(json.dumps(index, indent=2))
    new = list((ROOT / "staging").glob("*.webp"))
    check_gps(new)
    for image in new:
        image.replace(PUBLIC / image.name)
    check_gps(list(PUBLIC.glob("*.webp")))
    if not LINK.is_symlink():
        LINK.symlink_to(os.path.relpath(PUBLIC, LINK.parent), target_is_directory=True)
