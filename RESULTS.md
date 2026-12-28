# Orbital rendering results

## 1,000 views around Earth

[The camera audit](scripts/audit.py) used seed 7218 and 960 × 600 pixels. Each pair uses the same target, altitude, lens, bearing, tilt, roll and local solar time. The run covered 8.5 m to 39,964 km, 87.2° S to 84.9° N and all 24 hours. It used the 10 March 2025 overview and bundled terrain. Only the Sun moved with the clock. Of the 1,000 targets, 467 had a solar elevation of at least 4°, 403 were below −12° and 130 were in between.

The original renderer was `176ad06`. The revised one was `406cf9a`. I reviewed the contact sheets and inspected individual frames at full size. These checks flag very dark images and potential texture problems. They cannot measure realism on their own.

| Check | Original | Revised |
|---|---:|---:|
| Images with all three color channels zero at every pixel | 200 | 0 |
| Images with the 99th percentile of grayscale below 5 out of 255 | 319 | 0 |
| Daytime views with very little fine detail, out of 467 | 31 | 5 |
| Repetition score in the sunlit Atlantic, frame 0397 | 0.485 | 0.134 |
| Fine contrast in the same frame | 11.83 | 11.57 |

Fine contrast is the standard deviation of the high-pass image after reducing to 480 × 300 pixels and subtracting a Gaussian blur with a two-pixel standard deviation. The low-detail threshold is 0.5 gray levels. The remaining five views (0285, 0361, 0424, 0912 and 0946) have the camera in cloud or dense mist. The repetition score is the largest normalized autocorrelation away from the center of that high-pass image. Long straight horizons can also score highly. In 0397 the drop in correlation with little change in contrast agrees with what the eye sees in the reflections.

| Frames | What changed |
|---|---|
| 0125, 0268, 0271 | GridSat infrared observations place cloud banks outside the detailed scans. Loading the same views with the infrared file blocked confirmed that GFS still supplies a fallback. Frame 0045 inside the GOES-18 disk was identical with and without the infrared file. |
| 0045, 0134, 0670 | Local scan contrast limits grain, thin ice grows continuously into thick ice, and tall updrafts widen toward their base. Some storm profiles still look angular when seen from below. |
| 0265, 0397, 0827 | A ray to the Sun checks nearby cloud layers separately. Ocean waves sample different orientations on a warped surface, removing regular rows and the black stripes through glint. |
| 0440, 0778 | The weather projection includes the whole visible cloud shell. The outer edge of the map no longer smears across the limb. |
| 0111, 0225, 0526 | Fully shaded views receive more exposure. Synthetic variations in albedo and slope continue below the resolution of the terrain maps. They do not resolve real individual objects. |
| 0266, 0496 | A faint blue fill gives the dark side some definition. Black Marble locates the city lights. Their color and fine structure are estimates. |

### ISS checks after the audit

The average 32 × 20 RGB error fell from **29.84 to 28.63**. Most of the gain came from Western Australia. The exposure meter reserves more range for a broad reflection while leaving a narrow path of glare alone. Six comparisons improved. The seven increases were at most 0.35 on the 8-bit scale. The brightest view in this set had 1.67% of pixels above 250 in all three channels, below the 2% test limit.

| ISS072-E | Scene | Original | Revised |
|---|---|---:|---:|
| 617674 | South Pacific | 28.97 | 28.98 |
| 1000000 | Western Cuba | 35.99 | 36.15 |
| 862232 | Orange River | 16.28 | 16.40 |
| 862085 | Coastal Angola | 36.88 | 35.85 |
| 742575 | Bismarck Sea | 30.66 | 30.77 |
| 838362 | Indian Ocean | 33.86 | 29.74 |
| 769023 | Southern Indian Ocean | 39.53 | 39.88 |
| 487315 | Namibia | 20.37 | 19.51 |
| 421839 | Hawaiʻi | 28.01 | 28.09 |
| 420661 | Cuba at dawn | 18.75 | 18.53 |
| 394498 | Falcón | 29.92 | 29.68 |
| 394484 | New England | 26.19 | 26.23 |
| 145182 | Western Australia | 42.56 | 32.34 |

### Sentinel-2C and motion checks after the audit

The nine [Sentinel-2C windows](scripts/satellite/windows.py) had a mean brightness correlation of 0.877 at 500 m sampling and an average absolute difference of 0.024 in mean brightness on a scale of 0 to 1. At 500 m, average contrast matched the reference. At 120 m it was 33% higher, and at 1 km it was 9% lower. The windows guided development, so these figures describe the fit to familiar examples.

The control, solar occlusion, camera continuity, Descent and zoom tests passed. The zoom check covered the Atlantic, Indian and Pacific oceans.

## Earlier comparison of satellite scans with forecasts

The following photo, Sentinel and frame-rate tables describe the earlier satellite release before the randomized audit.

Nine of the 13 photographs, the overview and Descent grew their clouds from geostationary scans in that release. Mean error over all 13 photographs fell from 34.16 to 29.84 on the large-scale RGB metric. The original renderer had 57.97. Over the nine photographs with a scan it fell from 37.48 to 31.18. Eight of them improved and one, Western Australia, got worse.

The scans cost speed. The nine photographs run at 109 to 203 FPS at 1920 × 1080 on an RTX 5090, about a quarter to a half of what they ran at with forecast clouds. Descent runs at 62 FPS, down from 79. Views without a scan kept their speed.

### Photo comparisons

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

### Comparison with Sentinel-2C

[`windows.py`](scripts/satellite/windows.py) renders nine 48 km squares of the central Pacific from the position of Sentinel-2C, with clouds grown from GOES-18 alone. The correlation of brightness at 0.5 km averages 0.875, from 0.79 to 0.97. Mean brightness differs by 0.023 on average, on a scale from 0 to 1. Contrast from 0.5 to 4 km is within 4% on average, and detail below 250 m is too strong. [The satellite notes](scripts/satellite/README.md#agreement-with-sentinel-2c) list each window. These windows guided the tuning, so they are not an independent test.

### Frame rates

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
