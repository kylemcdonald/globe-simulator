"""Compare the integrated browser shader against the matching CUDA images."""

import argparse
from pathlib import Path

import numpy as np
from capture import HELD_OUT, LIGHTS, OUT


def errors(name, base, shader):
    for idx in range(len(LIGHTS)):
        key = f"{name}-{idx}"
        old = np.load(base / f"{key}.npy")
        new = np.load(shader / f"{key}.npy")
        np.testing.assert_array_equal(old[:, :, 1:], new[:, :, 1:])
        trace = np.fromfile(base / f"{key}.f32", "f").reshape(*old.shape[:2], 4)
        mask = (trace[:, :, 3] > 0.1) & (old[:, :, 1] > 0.1) & (old[:, :, 2] < 0.55)
        ref = trace[:, :, :3].sum(2)
        yield np.abs(np.stack([old[:, :, 0] - ref, new[:, :, 0] - ref], 2)[mask])


def measure(name, base=OUT / "raw", shader=OUT / "shader"):
    err = np.concatenate(list(errors(name, base, shader)))
    before, after = err.mean(0, dtype=np.float64)
    return len(err), before, after


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--reference", type=Path, default=OUT / "raw")
    p.add_argument("--shader", type=Path, default=OUT / "shader")
    args = p.parse_args()
    for name in HELD_OUT:
        count, before, after = measure(name, args.reference, args.shader)
        print(
            f"{name} {count:,} rays, MAE {before:.5f} -> {after:.5f} ({1 - after / before:.1%} reduction)"
        )
        if not (0 <= after < before):
            raise SystemExit("No improvement against path tracing")
