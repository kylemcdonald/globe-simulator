# Cloud lab

The lab reconstructs 32 × 32 km patches of daytime Pacific weather. It has a separate renderer from the global tour. The browser uses one 500 KiB GOES control file for a patch, plus the sun direction and a height for camera focus. The full-resolution Sentinel image is only displayed as a reference. Offline training and evaluation use original Sentinel numbers.

Open `/cloud-lab/` on the simulator server. Try `?scene=descent` for trade cumulus, `?scene=open` for a cellular deck off Guadalupe, `?scene=front` for rolls near the Aleutians and `?scene=tropical&view=volume` to orbit a plume near Samoa. The last three regions were held out. Try `?scene=breaks` and `?scene=veil` to see cases where the reconstruction increased brightness error. The library has references for all 42 scenes.

**Compare** links all panels. Select a point to zoom and drag to pan. The GOES menu changes only the left panel. **Swipe** moves a divider across the simulation and the reference. **New seed** regenerates the small features. **Detail** at zero shows the smooth learned prediction. **3D & motion** integrates through an estimated vertical density profile. Drag to orbit or adjust tilt. Play advects this fixed field from 60 seconds before to 60 seconds after the Sentinel time at 12× speed. Cloud growth and decay are outside the model.

## What went into the comparison

[sites.csv](sites.csv) records the Earth Search item, center column and row, area and split for every sample. The scenes were selected by visual screening of 185 previews for a range of cloud structures over water. A few include coastlines. The names describe appearance. They have no independent cloud-type labels. The sample does not represent the frequency of cloud regimes.

| Split | Crops | Regions | Use |
| --- | ---: | --- | --- |
| Training | 25 | Line Islands, Baja, Hawaiʻi, Kodiak, Galápagos, Tuamotu, California | Weights and feature normalization |
| Validation | 6 | Palmyra, Oregon | Checkpoint selection and renderer development |
| Test | 11 | Guadalupe, Aleutians, Samoa | Final measurements |

* **NOAA GOES-18** comes from the [GOES open archive](https://registry.opendata.aws/noaa-goes/). Each sample has 11 full-disk ABI CMIP bands, 02, 04, 05, 06, 07, 08, 09, 10, 13, 15 and 16. A second B02 image brackets the target time. The six other products supply the clear-sky mask, top height and temperature, top phase, optical depth and particle size. See the [ABI band and scan description](https://www.nesdis.noaa.gov/our-satellites/currently-flying/goes-east-west/abi-scan-mode-information-and-channel-summary) and [NOAA cloud products](https://www.star.nesdis.noaa.gov/goesr/product_cp_cloud.php). The downloader reads spatial windows by HTTP range and retains the source URL, coordinates, units and quality flags in each NPZ.
* **Sentinel-2C** uses the [Earth Search L2A archive](https://registry.opendata.aws/sentinel-2-l2a-cogs/). Contains modified Copernicus Sentinel data 2025. The [Descent item](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2C_5LPK_20250310_0_L2A) illustrates the metadata. Each crop has 3,200 × 3,200 original RGB pixels from B04, B03 and B02 at 10 m. Display channels use `sqrt(clip(DN / 10500, 0, 1))`. We average the three display channels for brightness. This is a visual comparison with a surface product. The scores have no interpretation as calibrated cloud reflectance or absolute water content.
* **Timing** uses a swath-based estimate of when GOES viewed each area, and the Sentinel item timestamp. The median absolute offset from the primary GOES observation is about 130 seconds, and the largest is 396 seconds. One missing height scan at Tuamotu led to using the other bracketing stack. The 10-minute full-disk scan start is earlier than the local observation. Neither camera has a precise per-cloud timestamp here.

## From measurements to clouds

1. `fields.py` projects GOES onto a UTM grid at 250 m spacing. There are 160 × 160 control samples with a 4 km margin on each side. This oversamples the native ABI bands. The red channel has 500 m sampling at nadir and a larger footprint off axis. A smoothed cloud height and the two viewing directions approximate differential parallax. Bidirectional Farnebäck flow between red-band scans interpolates cloud motion. Registration uses time, geometry and GOES measurements only.
2. `learn.py` trains a 37,957-parameter convolutional model directly on 24 ABI-derived and geometry features. The five targets are brightness, local contrast, the fraction of fine-scale variation expressed as a ratio of standard deviations, skewness and bright fraction. Training aggregates 10 m measurements inside 250 m cells and uses 50 m cells for fine contrast. A bounded residual adjusts the aligned visible band. Training used seed 23, 1,600 updates and evaluation every 50 updates. The selected checkpoint was step 300 with validation loss 0.11231. Using measurable statistics avoids the need to infer an unknown 3D training volume from a single photograph.
3. `pack.py` runs the predictor on each GOES patch and writes five RGBA8 control layers. They contain the learned statistics, cloud-top and optical properties, local orientation, band views, and displacement in meters per second. The image path is separate. The program strips and checks GPS metadata on exported images before serving them.
4. `app/cloud-lab/clouds.frag` combines distorted cellular shapes and multiscale noise. Local contrast, ice phase, orientation and the predicted distribution shape determine their appearance. A low-pass correction keeps random detail from changing the mean over larger areas. The overhead view shades optical columns and displaces shadows according to the Sun. The angled view uses a cached 1,536² column texture and a 112-step orthographic ray integral through those columns. The vertical profile and illumination are approximations. At 10 m spacing the overhead output has synthetic fine features. Its real positional information is limited by ABI and registration accuracy.

## Held-out results

All metrics are equally weighted averages over the 11 test scenes. Errors are smaller when the images agree. Each render used seed 1 and the full frame. Brightness and contrast are on a 0–255 display scale. The red baselines use sunlight-normalized B02 with a square-root stretch. The aligned red baseline adds parallax correction and temporal interpolation.

| Method | 1 km mean absolute error | 1 km Pearson r | 250 m mean absolute error | 250 m SSIM | 250 m contrast error | 50 m contrast error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original red | 24.93 | 0.585 | 27.01 | 0.425 | 5.42 | 2.53 |
| Aligned red | 20.93 | 0.777 | 22.82 | 0.542 | 5.58 | 2.56 |
| Smooth prediction | 13.81 | 0.774 | 16.22 | 0.560 | 5.54 | 2.58 |
| Simulation | 13.82 | 0.772 | 16.50 | 0.529 | 2.91 | 1.19 |

The model improves brightness most. Adding procedural structure approximately halves the contrast error compared with the smooth prediction at a cost of 0.29 brightness levels in 250 m mean absolute error. Texture error compares local standard deviations, measured from all 10 m samples within the specified cell size. Variances are averaged on the 250 m grid with a Gaussian of 400 m standard deviation before taking their square roots. SSIM uses an 11 × 11 Gaussian window on 250 m averages. The smooth model scores highest there. A realistic tuft can be in the wrong place.

| Method | 10 m mean absolute error | Bright area error in percentage points | Mean intersection over union |
| --- | ---: | ---: | ---: |
| Original red | 27.79 | 12.07 | 0.482 |
| Aligned red | 23.66 | 10.66 | 0.530 |
| Simulation | 17.91 | 4.14 | 0.517 |

A bright pixel exceeds 0.38 on the normalized display scale. The bright footprint is a visual proxy. Glare, land and thin layers can confound it. Area error is the absolute difference in bright percentages per scene. Overlap measures the intersection divided by the union of the two binary footprints. Two empty footprints would score one. The simulation estimates total area more closely. Alignment alone slightly outperforms the simulation at placing individual bright pixels. For the 11 test scenes, simulated overlap ranges from 0.082 for sparse clouds near Samoa to 1.000 for a uniformly bright deck. These two extremes help explain why one score cannot describe this experiment.

The browser sustained 60 animation callbacks per second over 120 frame intervals at 1,056 × 1,056 in the animated Guadalupe deck test on an RTX 5090 using Chromium and Vulkan. The 95th-percentile interval was 16.7 ms. This includes movement of the prepared columns, excludes initial loading and model training, and covers a single region. A global implementation would also need source selection across satellite footprints, tile boundaries, multiple resolutions, time continuity and night coverage.

## Reproduce

Run from the repository root with Python 3.13, ExifTool, Playwright Chromium and a WebGL 2 browser. The project’s ignored `data` path must point to storage with sufficient room. This experiment occupies about 3.1 GiB there, excluding the Python environment. The code and split manifest are tracked in Git. Model weights, image windows, labels, controls and full renders stay under `data/goes/`. The server reaches only the exported `public/` subdirectory through the ignored `app/cloud-lab/samples` link.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r scripts/satellite/requirements.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python scripts/satellite/download.py
.venv/bin/python scripts/satellite/fields.py
.venv/bin/python scripts/satellite/learn.py
.venv/bin/python scripts/satellite/pack.py
python3 serve.py --port 4178
```

Reuse an existing virtual environment and server if available. Downloads resume from complete files. For a single pair use `download.py --only descent`. Training and the complete export need all scenes. If system cuDNN conflicts with a CUDA PyTorch wheel, give the matching libraries inside that environment priority for the training command only. A CPU run also works. Hardware and dependency versions may change the exact checkpoint.

In a second shell, set `LAB_URL` to the running server’s `/cloud-lab/` URL. The browser tools accept `--browser` with a Chromium executable and `--vulkan` for hardware testing on compatible systems.

```sh
.venv/bin/python scripts/satellite/evaluate.py "$LAB_URL" --images
.venv/bin/python scripts/satellite/verify.py
.venv/bin/python scripts/satellite/smoke.py "$LAB_URL" --scale 2
```

`evaluate.py` reads the actual WebGL output, benchmarks all four methods and exports 3,200 × 3,200 lossless PNG frames. No Sentinel image is opened inside that browser session. `verify.py` remeasures the saved images against uncompressed Sentinel data. It checks all 756 GOES input windows, confirms region separation, adds 10 m metrics and generates overlap diagrams. The two red baselines for 10 m metrics use CPU interpolation checked against the browser’s 1 km averages. `smoke.py` exercises scene selection, seed reproducibility, panning, motion, mobile layouts and the static fallback.

The browser serves per-scene and aggregate results at `/cloud-lab/samples/metrics.json`. To inspect one scene, select **This scene** below the viewer. If you change model weights or shaders, regenerate controls, renders, verification diagrams and metrics together. Use a new scene key if the source crop changes so cached values still refer to the correct observation.
