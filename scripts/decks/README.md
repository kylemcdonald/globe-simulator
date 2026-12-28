# Lighting a stratocumulus deck

This experiment adapts the 12 → 8 → 8 → 2 ReLU network and the CUDA path tracer
from Kyle McDonald's fast-clouds. The globe keeps its own ray marcher, ice,
atmosphere and weather retrieval. A single inference at the visible depth of
a low cloud predicts the integrated scattered sunlight and diffuse light per
unit opacity. Inputs include the view and solar angles, local cloud thickness,
illumination from the existing marcher and the heights of neighboring tops.
The result fades out in twilight, under high clouds, at grazing angles, inside
the cloud and when a pixel covers too much ground to resolve the local shape.

Run from the repository root with the stills dependencies, PyTorch and CUDA.
The first capture records the conventional lighting, before the network runs.

```sh
mkdir -p data/decks
nvcc -arch=native -O3 --use_fast_math scripts/decks/trace.cu -o data/decks/trace
python3 scripts/decks/capture.py --bind 0.0.0.0
python3 scripts/decks/trace.py --paths 1024
python3 scripts/decks/train.py
python3 scripts/decks/capture.py --bind 0.0.0.0 --network --places north date angola --out data/decks/shader
python3 scripts/decks/evaluate.py
```

Each capture extracts a 24.576 km square of the globe's liquid cloud extinction
at a 20 m footprint. Cells are 48 × 48 × 32 m. CUDA traces through the trilinear
volume with delta tracking, a two-lobe phase function, direct solar visibility
and diffuse sky and ocean boundary conditions. Each .f32 file contains direct
sun, multiple scattered sun, diffuse light and coverage in that order. This is
a reference for local cloud lighting. It has finite boundaries and omits the
rest of the globe, high ice, haze and the camera response.

The fit uses 886,690 rays from nine locations. Three other patches are reserved
for testing under the same eight camera and light setups, including two narrow
orbital views. Some patches are in the same weather systems. The comparison
uses matched occupied pixels in the liquid layer, with identical geometry for
both browser renders. Errors are mean absolute differences in green radiance
divided by incident solar irradiance, before exposure. These are measurements
of the exported shader including its blend, against the simulated reference.

| Held-out patch | Conventional | Learned |
| --- | ---: | ---: |
| Southeast Atlantic | 0.03058 | 0.01551 |
| International Date Line | 0.02505 | 0.01123 |
| North Pacific | 0.02404 | 0.01144 |
