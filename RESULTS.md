# Orbital rendering results

All 13 photo comparisons improved on the large-scale RGB metric. Mean error fell 41.1%, from 57.97 to 34.16. The median frame rate of the photo views rose from 113.1 to 495.1 FPS. Descent rose from 45.9 to 80.0 FPS. Its 95th-percentile frame time fell from 33.8 to 19.1 ms.

## Photo comparisons

The original camera fits and Sun positions are unchanged. Every view uses the same cloud, light, surface and exposure rules. The clock selects the nearest bundled hour of global GFS weather. The photographs only enter the comparison.

[The comparison test](scripts/check.py) renders each sensor aspect at 1,200 pixels wide. It area-averages the reference and render to 480 × 300 and then 32 × 20, and computes the root-mean-square RGB difference in 8-bit units. Lower is better. This measures broad color, brightness and composition. It cannot verify individual clouds. The full photograph counts, including any spacecraft structure, glare and reflections.

| ISS072-E | Scene | Error before | Error after | Visual review |
|---|---|---:|---:|---|
| 617674 | South Pacific | 62.62 | 42.27 | The storm belt is more distinct. The large storm towers still differ in spacing and the station hardware at left is outside the model. |
| 1000000 | Western Cuba | 61.91 | 48.36 | The shoals follow the coast, but the simulated water is lighter and the parallel cloud streets break up too early. |
| 862232 | Orange River | 32.61 | 16.28 | The desert color is much closer. The glint along the river remains intermittent and there are extra small clouds. |
| 862085 | Coastal Angola | 46.23 | 36.34 | The coastline and curved horizon agree. The simulated haze obscures less of the desert than in the photograph. |
| 742575 | Bismarck Sea | 37.04 | 33.00 | The low Sun now casts long shadows. The foreground is too bright, especially near the left edge. |
| 838362 | Indian Ocean | 48.10 | 33.73 | The terminator is visible under the solar disk. The clouds are warmer than in the photograph. The lens flare and window reflections are absent. |
| 769023 | Southern Indian Ocean | 87.40 | 59.50 | The foreground breaks into cells. The main bank remains too far to the right and should leave more dark water exposed. This is the largest remaining error. |
| 487315 | Namibia | 132.90 | 20.38 | The Sun no longer washes out the frame. The glowing atmospheric band is dimmer and the disk appears rounder than in the photograph. |
| 421839 | Hawaiʻi | 64.78 | 34.44 | The island outline and ocean brightness are closer. The ridge clouds are weaker. Station hardware obscures part of the reference. |
| 420661 | Cuba at dawn | 22.17 | 20.98 | The glint follows the coast but is smoother than the photographed reflection. This view changed the least on the image metric. |
| 394498 | Falcón | 53.10 | 38.13 | The peninsula and the turquoise margin are visible. The reference has paler water and a more distinct cloud line to the east. |
| 394484 | New England | 46.85 | 33.40 | Cape Cod stands out against the reflection. The simulated glint is warmer and the offshore haze is thinner. |
| 145182 | Western Australia | 57.93 | 27.24 | The golden reflection reaches the islands. The simulated foreground has less cloud texture and the reflection is broader. |

## Frame rates

[The benchmark](scripts/benchmark.py) ran sequentially on one NVIDIA GeForce RTX 5090 in headless Chromium 160.0.8195.19 with ANGLE Vulkan at 1920 × 1080. Each view ran 24 warm-up frames, then 120 timed frames with a small camera oscillation. Descent used its full 26-second path, sampled 30 times per second for 780 timed frames. The exposure meter ran throughout. The browser yielded between frames so that WebGL fences could signal.

FPS is the number of frames divided by the sum of timed draw durations, including a one-pixel GPU readback after every draw. The timing excludes loading, waits between draws, interface work and display refresh. These figures measure renderer throughput. The refresh rate and hardware limit interactive playback.

The first column of measurements uses the original build (`ba8e248`). The middle column pairs the original renderer with timestamped weather (`ecde7a9`). The last uses the revised renderer (`18f8ef8`). All three runs used the same benchmark. Speedup compares the final run with the original. It was above 1× in all 29 views, with a median of 4.52×. With the weather inputs held constant the median speedup was 4.90×. Small differences in fast views can vary with GPU clocks and scheduling.

| Scene | Original FPS | Original renderer with dated weather, FPS | New FPS | Speedup | New p95, ms |
|---|---:|---:|---:|---:|---:|
| Whole Earth | 523.6 | 567.9 | 1033.6 | 1.97× | 1.91 |
| South Pacific | 139.5 | 120.8 | 518.8 | 3.72× | 2.81 |
| Western Cuba | 113.1 | 144.5 | 445.4 | 3.94× | 3.01 |
| Orange River | 442.8 | 147.3 | 495.1 | 1.12× | 3.20 |
| Coastal Angola | 108.3 | 115.0 | 625.3 | 5.78× | 1.80 |
| Bismarck Sea | 109.2 | 97.3 | 455.8 | 4.17× | 3.41 |
| Indian Ocean | 149.1 | 133.7 | 767.8 | 5.15× | 1.91 |
| Southern Indian Ocean | 168.8 | 194.8 | 762.4 | 4.52× | 1.80 |
| Namibia | 38.3 | 39.0 | 444.9 | 11.61× | 3.30 |
| Hawaiʻi | 107.5 | 195.1 | 385.1 | 3.58× | 4.61 |
| Cuba at dawn | 110.7 | 131.4 | 643.8 | 5.82× | 2.30 |
| Falcón | 151.0 | 110.0 | 596.4 | 3.95× | 2.41 |
| New England | 105.5 | 95.0 | 387.2 | 3.67× | 3.21 |
| Western Australia | 128.1 | 155.8 | 479.6 | 3.74× | 3.30 |
| Cape Town | 295.9 | 274.8 | 450.8 | 1.52× | 4.21 |
| Dubai | 73.9 | 330.3 | 932.4 | 12.61× | 1.30 |
| Istanbul | 316.3 | 64.0 | 714.7 | 2.26× | 1.60 |
| Lagos | 110.5 | 88.8 | 817.4 | 7.40× | 1.40 |
| London | 50.2 | 83.1 | 738.5 | 14.71× | 1.60 |
| Mumbai | 318.6 | 297.1 | 753.8 | 2.37× | 1.50 |
| Naples | 55.3 | 56.0 | 649.7 | 11.76× | 1.70 |
| New York | 123.6 | 153.9 | 697.3 | 5.64× | 2.20 |
| Rio de Janeiro | 70.7 | 88.2 | 693.6 | 9.81× | 1.91 |
| Rome | 42.8 | 53.2 | 314.4 | 7.35× | 4.50 |
| San Francisco | 376.4 | 82.7 | 459.4 | 1.22× | 4.10 |
| Shanghai | 64.7 | 82.3 | 461.5 | 7.13× | 3.40 |
| Sydney | 52.4 | 65.9 | 511.5 | 9.75× | 2.41 |
| Tokyo | 73.7 | 78.1 | 484.3 | 6.57× | 2.41 |
| Descent | 45.9 | 46.9 | 80.0 | 1.75× | 19.10 |
