# Orbital rendering results

Nine of the 13 photographs, the overview and Descent now grow their clouds from geostationary scans. Mean error over all 13 photographs fell from 34.16 to 29.84 on the large-scale RGB metric. The original renderer had 57.97. Over the nine photographs with a scan it fell from 37.48 to 31.18. Eight of them improved and one, Western Australia, got worse.

The scans cost speed. The nine photographs run at 109 to 203 FPS at 1920 × 1080 on an RTX 5090, about a quarter to a half of what they ran at with forecast clouds. Descent runs at 62 FPS, down from 79. Views without a scan kept their speed.

## Photo comparisons

[The comparison test](scripts/check.py) renders each sensor aspect at 1,200 pixels wide, once all parts of the scan have loaded. It area-averages the reference and render to 480 × 300 and then 32 × 20, and computes the root-mean-square RGB difference in 8-bit units. Lower is better. This measures broad color, brightness and composition. It cannot verify individual clouds. The full photograph counts, including any spacecraft structure, glare and reflections.

"Forecast" is the previous build, which grew all clouds from the nearest hour of GFS weather. The cameras of South Pacific, Bismarck Sea and Southern Indian Ocean were fitted again to the clouds of their scans, so part of their gain comes from the camera. The photographs only enter the fits and the comparison.

| ISS072-E | Scene | Scan | Original | Forecast | Now | Visual review |
|---|---|---|---:|---:|---:|---|
| 617674 | South Pacific | GOES-18 | 62.62 | 42.27 | 28.97 | Each storm and the long bank at right are in place, with the arcs of small cloud between them. The station hardware at left is outside the model. |
| 1000000 | Western Cuba | GOES-19 | 61.91 | 48.36 | 35.99 | The cloud streets, the storms over the strait and the lines over the island follow the photograph. The sea is paler and bluer than in the photograph. |
| 862232 | Orange River | None | 32.61 | 16.28 | 16.28 | No scan. The colors agree. There are small clouds that the photograph does not have, and it has a few that are missing here. |
| 862085 | Coastal Angola | None | 46.23 | 36.34 | 36.88 | No scan. The coastline and horizon agree. The weather analysis gives small heaps where the photograph has a broad veil. |
| 742575 | Bismarck Sea | Himawari-9 | 37.04 | 33.00 | 30.66 | The storms stand in the right places and cast long shadows. The dark side is too brown, and some ice tops look like flat plates. |
| 838362 | Indian Ocean | None | 48.10 | 33.73 | 33.86 | No scan. The terminator is visible under the solar disk. The clouds are warmer than in the photograph. The lens flare is absent. |
| 769023 | Southern Indian Ocean | Himawari-9 | 87.40 | 59.50 | 39.53 | The bands at the horizon and the field of open cells agree. At the lower left, thick ice shows false outlines where the photograph has heaps. |
| 487315 | Namibia | None | 132.90 | 20.38 | 20.37 | No scan. The disk is rounder and the glowing band is dimmer than in the photograph. |
| 421839 | Hawaiʻi | GOES-18 | 64.78 | 34.44 | 28.01 | The clouds along the ridge, the bank off the southeast coast and the open sky to the west agree. Station hardware covers part of the photograph. |
| 420661 | Cuba at dawn | GOES-16 | 22.17 | 20.98 | 18.75 | The glint and the streaks of high cloud agree. The simulated high cloud is smoother. |
| 394498 | Falcón | GOES-16 | 53.10 | 38.13 | 29.92 | The scattered clouds inland and the line east of the peninsula agree. The sea is darker than in the photograph. |
| 394484 | New England | GOES-16 | 46.85 | 33.40 | 26.19 | Cape Cod stands out against the glint between the same cloud banks. The glint is warmer than in the photograph. |
| 145182 | Western Australia | Himawari-9 | 57.93 | 27.24 | 42.56 | The cloud bank, its shadow and the broken sheet in the glint agree better than before. The land and the whole scene are too bright, so the metric is worse. |

## Comparison with Sentinel-2C

[`windows.py`](scripts/satellite/windows.py) renders nine 48 km squares of the central Pacific from the position of Sentinel-2C, with clouds grown from GOES-18 alone. The correlation of brightness at 0.5 km averages 0.875, from 0.79 to 0.97. Mean brightness differs by 0.023 on average, on a scale from 0 to 1. Contrast from 0.5 to 4 km is within 4% on average, and detail below 250 m is too strong. [The satellite notes](scripts/satellite/README.md#agreement-with-sentinel-2c) list each window. These windows guided the tuning, so they are not an independent test.

## Frame rates

[The benchmark](scripts/benchmark.py) ran alone on one NVIDIA GeForce RTX 5090 in headless Chromium with ANGLE Vulkan at 1920 × 1080. Each view ran 24 warm-up frames, then 120 timed frames with a small camera oscillation. Descent used its full 26-second path, sampled 30 times per second for 780 timed frames. The exposure meter ran throughout. The browser yielded between frames so that WebGL fences could signal.

FPS is the number of frames divided by the sum of timed draw durations, including a one-pixel GPU readback after every draw. The timing excludes loading, waits between draws, interface work and display refresh. These figures measure renderer throughput. The refresh rate and hardware limit interactive playback.

"Original" is the first build (`ba8e248`), from an earlier run. "Forecast" is the previous build (`0cc747f`), measured again minutes before the current one. Views faster than about 300 FPS vary by tens of percent between runs with GPU clocks and scheduling, so small differences there mean nothing.

| Scene | Scan | Original FPS | Forecast FPS | Now FPS | Now p95, ms |
|---|---|---:|---:|---:|---:|
| Whole Earth | Yes | 523.6 | 1101.9 | 1468.8 | 0.9 |
| South Pacific | Yes | 139.5 | 306.5 | 139.8 | 8.2 |
| Western Cuba | Yes | 113.1 | 420.6 | 134.0 | 8.3 |
| Orange River |  | 442.8 | 385.9 | 395.1 | 3.1 |
| Coastal Angola |  | 108.3 | 307.7 | 484.9 | 3.1 |
| Bismarck Sea | Yes | 109.2 | 377.7 | 132.9 | 8.4 |
| Indian Ocean |  | 149.1 | 536.4 | 643.4 | 2.6 |
| Southern Indian Ocean | Yes | 168.8 | 401.2 | 200.5 | 6.1 |
| Namibia |  | 38.3 | 754.7 | 604.5 | 3.4 |
| Hawaiʻi | Yes | 107.5 | 762.4 | 203.1 | 5.8 |
| Cuba at dawn | Yes | 110.7 | 546.7 | 127.5 | 8.8 |
| Falcón | Yes | 151.0 | 433.2 | 170.8 | 7.1 |
| New England | Yes | 105.5 | 468.2 | 108.6 | 9.9 |
| Western Australia | Yes | 128.1 | 527.9 | 128.0 | 9.0 |
| Cape Town |  | 295.9 | 381.3 | 381.6 | 3.4 |
| Dubai |  | 73.9 | 573.6 | 772.7 | 2.1 |
| Istanbul |  | 316.3 | 396.0 | 356.0 | 3.9 |
| Lagos |  | 110.5 | 428.7 | 529.3 | 2.9 |
| London |  | 50.2 | 332.8 | 343.1 | 4.6 |
| Mumbai |  | 318.6 | 476.8 | 362.6 | 3.9 |
| Naples |  | 55.3 | 291.7 | 364.1 | 3.8 |
| New York |  | 123.6 | 309.5 | 354.1 | 3.7 |
| Rio de Janeiro |  | 70.7 | 429.9 | 519.3 | 2.9 |
| Rome |  | 42.8 | 378.7 | 446.9 | 3.6 |
| San Francisco |  | 376.4 | 457.5 | 580.0 | 3.0 |
| Shanghai |  | 64.7 | 679.9 | 651.1 | 2.7 |
| Sydney |  | 52.4 | 575.5 | 509.8 | 2.7 |
| Tokyo |  | 73.7 | 521.7 | 346.8 | 4.5 |
| Descent | Yes | 45.9 | 79.1 | 61.9 | 24.5 |
