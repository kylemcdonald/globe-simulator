"""Learn local distribution parameters for a procedural cloud field, not an image decoder."""

import argparse

import cv2
import numpy as np
import torch
from download import ROOT, sites
from fields import blur
from torch import nn
from torch.nn import functional as F


def visible(folder):
    # Fixed display stretch. MSI L2A is a land/surface product, not cloud albedo.
    rgb = np.load(folder / "sentinel.npy", mmap_mode="r")
    return np.sqrt(np.clip(rgb.astype("f") / 10500, 0, 1))


def target(folder):
    """Moment supervision in 250 m squares. The finest statistic is at 50 m."""
    cache = folder / "targets.npy"
    if cache.exists():
        return np.load(cache)
    y = visible(folder).mean(-1)

    def reduce(a, n=128):
        return cv2.resize(a, (n, n), interpolation=cv2.INTER_AREA)

    mean = reduce(y)
    moment2 = reduce(y * y)
    vs = (moment2 - mean**2).clip(0)
    # RMS variation below 50 m and 250 m, local skewness and visible bright area.
    fine = (moment2 - reduce(reduce(y, 640) ** 2)).clip(0)
    smooth = lambda a: blur(a, 1.6)
    sd = np.sqrt(smooth(vs) + 1e-6)
    kurt = (reduce(y**3) - 3 * mean * moment2 + 2 * mean**3) / (vs + 0.00025) ** 1.5
    rough = np.sqrt(smooth(fine) + 1e-6) / sd
    result = np.stack(
        [
            mean,
            sd,
            rough,
            smooth(kurt.clip(-2, 2)),
            smooth(reduce((y > 0.38).astype("f"))),
        ]
    )
    np.save(cache, result)
    return result


def features(d):
    """Predictors depend only on ABI and scene geometry."""
    mu = d["mu"]
    vis = np.sqrt(np.maximum(0.002, d["B02"] / mu))
    texture = np.sqrt(np.maximum(0, blur(vis**2, 2) - blur(vis, 2) ** 2))
    color = np.sqrt(np.maximum(0.001, d["B05"] / mu))
    vals = [
        vis,
        vis - blur(vis, 1),
        texture,
        np.sqrt(np.maximum(0.001, d["raw"] / mu)),
        d["change"],
        color,
        np.sqrt(d["B04"].clip(0) / mu),
        np.sqrt(d["B06"].clip(0) / mu),
        d["B13"],
        d["B13"] - d["B07"],
        d["B15"] - d["B13"],
        d["B16"] - d["B13"],
        d["B08"],
        d["B09"],
        d["B10"],
        d["HT"],
        d["quality"],
        d["Phase"],
        d["ACM"],
        np.log1p(d["COD"]),
        d["CPS"],
        d["TEMP"],
        np.broadcast_to(mu, vis.shape),
        np.linalg.norm(d["motion"], axis=-1),
    ]
    return np.stack(vals).astype("f")


class Predictor(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.register_buffer("center", torch.zeros(1, n, 1, 1))
        self.register_buffer("scale", torch.ones(1, n, 1, 1))
        layers = []
        for k in (1, 3, 3, 3, 3):
            layers.extend((nn.Conv2d(n, 32, k, padding=k // 2), nn.SiLU()))
            n = 32
        self.net = nn.Sequential(*layers, nn.Conv2d(n, 5, 1))

    def forward(self, x):
        vis = x[:, :1]
        norm = ((x - self.center) / self.scale).clamp(-4, 4)
        z = self.net(norm)
        # The residual is bounded so the model cannot move a weather system.
        mean = (vis + 0.16 * torch.tanh(z[:, :1])).clamp(0.045, 1)
        rms = 0.095 * F.softplus(z[:, 1:2] - 0.7)
        rough = 0.22 + 0.62 * torch.sigmoid(z[:, 2:3])
        asym = 1.8 * torch.tanh(z[:, 3:4])
        bright = torch.sigmoid(z[:, 4:5])
        return torch.cat([mean, rms, rough, asym, bright], dim=1)


def loss(out, y):
    diff = out - y
    err = diff.abs().mean((0, 2, 3))
    coarse = F.avg_pool2d(diff[:, :1], 8).abs().mean()
    return (
        err[0]
        + coarse * 0.45
        + 1.4 * err[1]
        + 0.135 * err[2]
        + 0.027 * err[3]
        + 0.11 * err[4]
    )


def read(folder):
    with np.load(folder / "fields.npz") as d:
        return features(dict(d))


def learn(steps, seed):
    torch.manual_seed(seed)
    torch.set_num_threads(6)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print("device", device, flush=True)

    # The train/dev/test split is by region. No test images enter optimization or selection.
    def tensors(split):
        folders = [ROOT / s["key"] for s in sites() if s["split"] == split]
        x = torch.from_numpy(
            np.stack([read(f)[:, 16:-16, 16:-16] for f in folders])
        ).to(device)
        y = torch.from_numpy(np.stack([target(f) for f in folders])).to(device)
        return x, y

    x, y = tensors("train")
    v, w = tensors("dev")
    model = Predictor(x.shape[1]).to(device, memory_format=torch.channels_last)
    model.center.copy_(x.mean((0, 2, 3), keepdim=True))
    model.scale.copy_(x.std((0, 2, 3), keepdim=True).clamp_min(0.005))
    opt = torch.optim.AdamW(model.parameters(), lr=0.0016, weight_decay=0.012)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, steps, eta_min=0.00012)
    best = float("inf")
    rng = np.random.default_rng(seed)
    for i in range(steps + 1):
        if i % 50 == 0 or i == steps:
            with torch.no_grad():
                pred = model(v)
                score = loss(pred, w).item()
                print(
                    i,
                    f"dev {score:.5f}",
                    "MAEs",
                    (pred - w).abs().mean((0, 2, 3)).cpu().numpy().round(4),
                    flush=True,
                )
                if score < best:
                    best = score
                    torch.save(model.state_dict(), ROOT / "predictor.pt")
        if i == steps:
            break
        rows = torch.randint(len(x), (8,), device=device)
        r, c = rng.integers(0, 65, size=2)
        a = x[rows, :, r : r + 64, c : c + 64]
        b = y[rows, :, r : r + 64, c : c + 64]
        if rng.random() < 0.5:
            a, b = a.flip(2), b.flip(2)
        k = int(rng.integers(0, 4))
        a, b = torch.rot90(a, k, (2, 3)), torch.rot90(b, k, (2, 3))
        opt.zero_grad(set_to_none=True)
        pred = model(a)
        value = loss(pred[:, :, 4:-4, 4:-4], b[:, :, 4:-4, 4:-4])
        value.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
    print(
        "Best development loss",
        best,
        "parameters",
        sum(p.numel() for p in model.parameters()),
    )


def load_model():
    state = torch.load(ROOT / "predictor.pt", map_location="cpu", weights_only=True)
    net = Predictor(state["center"].shape[1])
    net.load_state_dict(state)
    return net.eval()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--steps", type=int, default=1600)
    p.add_argument("--seed", type=int, default=23)
    args = p.parse_args()
    learn(args.steps, args.seed)
