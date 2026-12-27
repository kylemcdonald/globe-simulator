"""Fit periodic random fields to distributions of high-pass MSI patches.

Only projections of patch statistics are matched. Each field starts from random
noise. There is no matching of pixel coordinates or copying of source tiles.
"""

import math

import cv2
import numpy as np
import torch
from download import ROOT, sites
from learn import visible
from torch.nn import functional as F

# Training examples of scattered water clouds, decks, deep cloud and high wisps.
GROUPS = (
    ("descent", "trades", "line", "puffs"),
    ("deck", "stratus", "rift", "layer"),
    ("edge", "tower", "anvil", "cells"),
    ("plume", "wisps", "ice", "streamer"),
)
SIDE = 1024


def example(key):
    y = visible(ROOT / key).mean(-1)

    def large(a, r):
        small = cv2.resize(a, (400, 400), interpolation=cv2.INTER_AREA)
        return cv2.resize(
            cv2.GaussianBlur(small, (0, 0), r / 8),
            y.shape,
            interpolation=cv2.INTER_CUBIC,
        )

    # Remove the resolved weather and normalize local contrast. Reject clear sky
    # and coastlines when sampling a representative distribution of textures.
    hp = y - large(y, 24.0)
    local = np.sqrt(np.maximum(0.000025, large(hp * hp, 68.0)))
    start = max(
        (local[y : y + SIDE, x : x + SIDE].mean(), y, x)
        for x in [80, 648, 1088, 1552, 2096]
        for y in [80, 648, 1088, 1552, 2096]
    )
    _, r, c = start
    normalized = hp / np.maximum(local, 0.007)
    return normalized[r : r + SIDE, c : c + SIDE].clip(-4.5, 4.5)


def double(x):
    return F.interpolate(
        F.pad(x, (1, 1, 1, 1), mode="circular"),
        scale_factor=2,
        mode="bicubic",
        align_corners=False,
    )[:, :, 2:-2, 2:-2]


def level(references, previous, steps, rng):
    n = references.shape[-1]
    prior = (
        double(previous).detach()
        if previous is not None
        else torch.zeros_like(references[:1])
    )
    x = (
        prior + torch.randn_like(prior) * (0.09 if previous is not None else 0.45)
    ).requires_grad_()
    opt = torch.optim.Adam([x], lr=0.035)
    for i in range(steps):
        # Compare one-dimensional histograms along new random patch directions.
        # The center, edges and broad gradients receive explicit projections.
        sample = references[i % len(references) : i % len(references) + 1]
        k = 7 if i % 2 else 5
        stride = max(1, n // 192)
        f = torch.randn((20, 1, k, k), device=x.device)
        f[:12] -= f[:12].mean((2, 3), keepdim=True)
        f[12:16] = F.avg_pool2d(f[12:16], 3, 1, 1)
        f[16:] = 0
        f[16:, 0, k // 2, k // 2] = 1
        f[17, 0, k // 2, k // 2 + 1] = -1
        f[18, 0, k // 2 + 1, k // 2] = -1
        f[19, 0, k // 2 + 2, k // 2 - 2] = -1
        f = F.normalize(f.flatten(1), dim=1).view_as(f)
        r, c = rng.integers(0, stride, size=2)

        def projections(a, k=k, r=r, c=c, f=f, stride=stride):
            p = F.pad(a, (k // 2,) * 4, mode="circular")
            z = F.conv2d(
                p[:, :, r:, c:].reshape(4, 1, n + k - 1 - r, n + k - 1 - c),
                f,
                stride=stride,
            )
            return z.flatten(2).sort(dim=-1).values

        gap = projections(x) - projections(sample)
        err = (gap.abs() + gap.square() * 0.4).mean()
        if previous is not None:
            err = err + 0.17 * (F.avg_pool2d(x, 2) - previous).square().mean()
        opt.zero_grad(set_to_none=True)
        err.backward()
        opt.param_groups[0]["lr"] = (
            0.085 if n <= 64 else 0.032 if n <= 256 else 0.016
        ) * (0.05 + 0.95 * math.cos(i / steps * math.pi / 2) ** 2)
        opt.step()
    result = x.detach()
    sigma = result.std((2, 3), keepdim=True)
    print(n, err.item(), sigma.flatten().tolist(), flush=True)
    return (
        (result - result.mean((2, 3), keepdim=True))
        / sigma
        * references.std((0, 2, 3), keepdim=True)
    )


def build():
    train = {s["key"] for s in sites() if s["split"] == "train"}
    assert all(k in train for group in GROUPS for k in group)
    rng = np.random.default_rng(47)
    torch.manual_seed(47)
    torch.set_num_threads(6)
    cv2.setNumThreads(3)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    a = np.stack([np.stack([example(k) for k in group]) for group in GROUPS], axis=1)
    bank = torch.from_numpy(a).to(device)
    x = None
    for factor, steps in ((16, 200), (8, 160), (4, 150), (2, 180), (1, 240)):
        target = F.avg_pool2d(bank, factor)
        x = level(target, x, steps, rng)
    out = x[0].cpu().numpy().transpose(1, 2, 0)
    print("field", out.min(), out.max(), flush=True)
    tmp = ROOT / "staging" / "detail.bin"
    np.clip(np.rint(128 + out * 28), 0, 255).astype(np.uint8).tofile(tmp)
    tmp.replace(ROOT / "public" / tmp.name)


if __name__ == "__main__":
    build()
