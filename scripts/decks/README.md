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

The 8–32 km views contain 1,179,648 evaluated rays, with a 52.4% reduction
in mean absolute error. The two orbital cameras at 1,200 and 1,450 km each
cover the same patch with 40 × 40 pixels per location. These 9,600 rays
show a smaller 17.3% reduction. This test measures lighting within the
simulated cloud field. It cannot verify agreement with real satellite pixels.

## Visual comparisons

After the evaluation above, run the following from a checkout with commit
`6ed7eff` available in the local history.

```sh
python3 scripts/decks/compare.py --bind 0.0.0.0
```

This writes the comparison page and images to `data/decks/review/`. The
historical shaders run through a temporary browser route. The checkout stays
on the current version. The three color pairs at 16 km use the same Sun and
camera as the grayscale pairs. The wider orbital views use two Pacific
regression cameras and the camera from the earlier South Atlantic sequence.

The grayscale views show the green channel of the liquid layer with a shared
square-root display curve. First compare the original lighting and its trace.
Then compare the revised geometry with conventional lighting and with learned
lighting. Those two views share the same 8,192-path reference. Use
`--reuse` to rebuild the page with existing 512 px traces and radiance captures.
The table uses the separate eight-view evaluation data.

The page also shows a film link when `globe-2160.mp4` is present and a
shoreline comparison when `shore.mp4` is present. To make the latter from the
two sets of 10-bit masters, set `BEFORE` and `AFTER` to the corresponding
`shots-2160-8` directories. Both excerpts cover 9.7–13.7 seconds of Descent.
The original films used shot 19 for Descent. For the shorter cut, use
`13-descent.mkv` for the corresponding input.

```sh
ffmpeg -ss 9.7 -t 4 -i "$BEFORE/19-descent.mkv" \
  -ss 9.7 -t 4 -i "$AFTER/19-descent.mkv" \
  -filter_complex '[0:v]crop=2160:1008:0:544,scale=1080:504:flags=lanczos[a];[1:v]crop=2160:1008:0:544,scale=1080:504:flags=lanczos[b];[a][b]hstack=inputs=2,format=yuv420p[result]' \
  -map '[result]' -an -map_metadata -1 -c:v libx264 -preset fast -crf 15 \
  -colorspace bt709 -color_trc bt709 -color_primaries bt709 -movflags +faststart \
  data/decks/review/shore.mp4
```
