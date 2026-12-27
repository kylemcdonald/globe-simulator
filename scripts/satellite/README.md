# Cloud globe and Cloud lab

## Explore a full Earth

Open `/weather/` on the simulator server. Drag to rotate. Scroll or pinch to zoom toward a cloud. **Dive into clouds** starts a flight to the Line Islands from the initial view and zooms toward the current center from other locations. At the end of the guided dive, **Compare Sentinel** opens the earlier and current regional renderers alongside the observed 32 km scene. **Fly to** offers storm systems, the date line, the night side, the Arctic and coordinate entry. The URL preserves the view, layer and random seed. Try `?lon=-126.18&lat=31.36&km=1800` or `?lon=-151.6&lat=-9.4&km=24`. Here `km` is the vertical extent of the orthographic view in its center plane.

**Composite** transitions from an orbital view to the learned cloud field at about 2 km per rendered pixel. The finest details blend in from 510 to 95 m per rendered pixel. With the globe focused, hold Space to suppress them, or toggle **Detail** and regenerate the seed. The resynthesis stays anchored to the sphere as the camera moves. **Visible** and **Infrared** bypass procedural clouds. Press H for a clean view and 0 to return to the Pacific.

The globe is an archived weather snapshot on 10 March 2025. The times and sources below differ. The label describes the center of the screen.

* Over the Pacific, the [GOES-18 archive](https://registry.opendata.aws/noaa-goes/) supplies the 20:20 UTC full-disk scan and the next B02 scan for motion features. In daylight the overview follows sunlight-normalized B02. The night estimate uses B13, clear-sky mask and surface temperature. The visible layer is dark where GOES has no sunlight.
* The rest of Earth uses [NOAA GridSat-B1](https://www.ncei.noaa.gov/products/climate-data-records/geostationary-IR-channel-brightness-temperature) infrared at 21:00 UTC, blended with [GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) low, middle and high cloud forecasts valid at 20:00 UTC. GFS fills gaps and the poles. Beyond GOES, both observation switches show the thermal mosaic with modeled gaps. The lower spatial resolution and the time offset limit confidence across the transition.
* The overview blends over a NASA Earth basemap with simulated illumination. Visible texture below sensor resolution is an estimate everywhere. The model was trained on daytime ocean scenes. The land, night and polar estimates have no equivalent validation. The globe is a top-down rendering on a sphere. The separate regional lab supports an oblique view and short-term advection. Neither simulates global cloud evolution.

`disk.py` retrieves the 18 complete ABI files corresponding to the Descent pass plus the infrared mosaic. It predicts fine-scale statistics in overlapping blocks, then reduces them to a 21,696² ABI grid. The browser starts with a 2,712² overview, a thermal and cloud-properties map, and a 4,096 × 2,048 world map. A 32-slot texture cache streams two higher levels of 678² tiles with four pixels of real adjacent data on all sides. The shader projects geodetic coordinates into GOES fixed-grid scan angles, blends levels and fades to the parent level at temporarily missing edges. Three projections of the shared procedural fields keep the texture continuous at the date line and poles.

## Compare regional scenes

The lab reconstructs 32 × 32 km patches of daytime Pacific weather. It has a separate renderer from the global tour. The browser uses one 500 KiB GOES control file for a patch, plus the sun direction and a height for camera focus. The full-resolution Sentinel image is only displayed as a reference. Offline training and evaluation use original Sentinel numbers.

Open `/cloud-lab/` on the simulator server. Try `?scene=descent` for trade cumulus, `?scene=open` for a cellular deck off Guadalupe, `?scene=front` for rolls near the Aleutians and `?scene=tropical&view=volume` to orbit a plume near Samoa. The last three regions were held out. Try `?scene=breaks` and `?scene=veil` to see cases where the reconstruction increased brightness error. The library has references for all 48 scenes. **Compare versions** replaces the GOES panel with the earlier seed 1 simulation. A direct link is `?scene=lines&view=compare&before=1`.

**Compare** links all panels. Select a point to zoom and drag to pan. The GOES menu changes only the left panel. **Swipe** moves a divider across the simulation and the reference. **New seed** regenerates the small features. **Detail** at zero shows the smooth learned prediction. **3D & motion** integrates through an estimated vertical density profile. Drag to orbit or adjust tilt. Play advects this fixed field from 60 seconds before to 60 seconds after the Sentinel time at 12× speed. Cloud growth and decay are outside the model.

## What went into the comparison

[sites.csv](sites.csv) records the original 42 samples selected by visual screening of 185 previews for a range of cloud structures over water. We saw some test results and examples during this work. [audit.csv](audit.csv) records six additional passes from two other regions evaluated after the renderer settings were fixed. Four use a common square near Tahiti, shifted 17 km north to avoid missing data at the scan boundary. Two cover a common square in the Gulf of Alaska. No data from these regions entered training or tuning. The scene names describe appearance without independent cloud-type labels. These samples do not represent the frequency of cloud regimes.

| Split | Crops | Regions | Use |
| --- | ---: | --- | --- |
| Training | 25 | Line Islands, Baja, Hawaiʻi, Kodiak, Galápagos, Tuamotu, California | Weights and feature normalization |
| Validation | 6 | Palmyra, Oregon | Checkpoint selection and renderer development |
| Test | 11 | Guadalupe, Aleutians, Samoa | Original geographic holdout |
| New passes | 6 | Tahiti, Gulf of Alaska | Independent follow-up |

* **NOAA GOES-18** comes from the [GOES open archive](https://registry.opendata.aws/noaa-goes/). Each sample has 11 full-disk ABI CMIP bands, 02, 04, 05, 06, 07, 08, 09, 10, 13, 15 and 16. A second B02 image brackets the target time. The six other products supply the clear-sky mask, top height and temperature, top phase, optical depth and particle size. See the [ABI band and scan description](https://www.nesdis.noaa.gov/our-satellites/currently-flying/goes-east-west/abi-scan-mode-information-and-channel-summary) and [NOAA cloud products](https://www.star.nesdis.noaa.gov/goesr/product_cp_cloud.php). The downloader reads spatial windows by HTTP range and retains the source URL, coordinates, units and quality flags in each NPZ.
* **Sentinel-2C** uses the [Earth Search L2A archive](https://registry.opendata.aws/sentinel-2-l2a-cogs/). Contains modified Copernicus Sentinel data 2025. The [Descent item](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2C_5LPK_20250310_0_L2A) illustrates the metadata. Each crop has 3,200 × 3,200 original RGB pixels from B04, B03 and B02 at 10 m. Display channels use `sqrt(clip(DN / 10500, 0, 1))`. We average the three display channels for brightness. This is a visual comparison with a surface product. The scores have no interpretation as calibrated cloud reflectance or absolute water content.
* **Timing** uses a swath-based estimate of when GOES viewed each area, and the Sentinel item timestamp. The median absolute offset from the primary GOES observation is about 132 seconds, and the largest is 396 seconds. One missing height scan at Tuamotu led to using the other bracketing stack. The 10-minute full-disk scan start is earlier than the local observation. Neither camera has a precise per-cloud timestamp here.

## From measurements to clouds

1. `fields.py` projects GOES onto a UTM grid at 250 m spacing. There are 160 × 160 control samples with a 4 km margin on each side. This oversamples the native ABI bands. The red channel has 500 m sampling at nadir and a larger footprint off axis. A smoothed cloud height and the two viewing directions approximate differential parallax. Bidirectional Farnebäck flow between red-band scans interpolates cloud motion. Registration uses time, geometry and GOES measurements only.
2. `learn.py` trains a 37,957-parameter convolutional model directly on 24 ABI-derived and geometry features. The five targets are brightness, local contrast, the fraction of fine-scale variation expressed as a ratio of standard deviations, skewness and bright fraction. Training aggregates 10 m measurements inside 250 m cells and uses 50 m cells for fine contrast. A bounded residual adjusts the aligned visible band. Training used seed 23, 1,600 updates and evaluation every 50 updates. The selected checkpoint was step 300 with validation loss 0.11231. Using measurable statistics avoids the need to infer an unknown 3D training volume from a single photograph.
3. `pack.py` runs the predictor on each GOES patch and writes five RGBA8 control layers. They contain the learned statistics, cloud-top and optical properties, local orientation, band views, and displacement in meters per second. The image path is separate. The program strips and checks GPS metadata on exported images before serving them.
4. `synthesis.py` starts four periodic random fields from noise. It matches distributions of random projections of normalized 5 × 5 and 7 × 7 patches from 16 training images at five scales. A 4 MiB texture stores the fitted fields for scattered water clouds, decks, deep cloud and high wisps. Both renderers use `app/cloud-lab/detail.glsl` to mix the fields with rounded cumulus cores, narrow gaps in cellular decks and a separate response for sparse clouds over dark water.
5. `app/cloud-lab/clouds.frag` uses local contrast, ice phase, orientation and predicted distribution shape. A low-pass correction limits drift in local mean and variance. The overhead view shades optical columns and displaces shadows according to the Sun. The angled view uses a cached 1,536² column texture and a 112-step orthographic ray integral through those columns. The vertical profile and illumination are approximations. At 10 m spacing the overhead output has synthetic fine features. Its real positional information is limited by ABI and registration accuracy.

## Held-out results

The first two tables give equally weighted averages over the original 11 test scenes. Errors are smaller when the images agree. Each render used seed 1 and the full frame. Brightness and contrast are on a 0–255 display scale. The red baselines use sunlight-normalized B02 with a square-root stretch. The aligned red baseline adds parallax correction and temporal interpolation.

| Method | 1 km mean absolute error | 1 km Pearson r | 250 m mean absolute error | 250 m SSIM | 250 m contrast error | 50 m contrast error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original red | 24.93 | 0.585 | 27.01 | 0.425 | 5.42 | 2.53 |
| Aligned red | 20.93 | 0.777 | 22.82 | 0.542 | 5.58 | 2.56 |
| Smooth prediction | 13.81 | 0.774 | 16.22 | 0.560 | 5.54 | 2.58 |
| Earlier simulation | 13.82 | 0.772 | 16.50 | 0.529 | 2.91 | 1.19 |
| Updated simulation | 13.79 | 0.773 | 16.55 | 0.520 | 2.79 | 1.06 |

The model improves brightness most. Adding procedural structure approximately halves the contrast error compared with the smooth prediction at a cost of 0.33 brightness levels in 250 m mean absolute error. Texture error compares local standard deviations, measured from all 10 m samples within the specified cell size. Variances are averaged on the 250 m grid with a Gaussian of 400 m standard deviation before taking their square roots. SSIM uses an 11 × 11 Gaussian window on 250 m averages. The smooth model scores highest there. A realistic tuft can be in the wrong place.

| Method | 10 m mean absolute error | Bright area error in percentage points | Mean intersection over union |
| --- | ---: | ---: | ---: |
| Original red | 27.79 | 12.07 | 0.482 |
| Aligned red | 23.66 | 10.66 | 0.530 |
| Earlier simulation | 17.91 | 4.14 | 0.517 |
| Updated simulation | 17.98 | 4.04 | 0.517 |

A bright pixel exceeds 0.38 on the normalized display scale. The bright footprint is a visual proxy. Glare, land and thin layers can confound it. Area error is the absolute difference in bright percentages per scene. Overlap measures the intersection divided by the union of the two binary footprints. Two empty footprints would score one. The simulation estimates total area more closely. Alignment alone slightly outperforms the simulation at placing individual bright pixels. For the 11 test scenes, simulated overlap ranges from 0.095 for sparse clouds near Samoa to 1.000 for a uniformly bright deck. These two extremes help explain why one score cannot describe this experiment.

### How much closer are the textures?

`appearance.py` compares the output of both renderers with uncompressed Sentinel RGB. Scores are mean absolute distances between corresponding quantiles. The patch score averages 64 independent random projections of 4,096 sampled, mean-centered 9 × 9 patches at each of six pixel widths (10, 20, 40, 80, 160 and 320 m). The edge score compares distributions of absolute horizontal brightness differences at the same scales. Tone compares brightness distributions. Lower values indicate more similar statistics. None measures exact feature locations or whether humans can distinguish two images.

| Scenes | Patch distance, old → new | Edge distance, old → new | Tone distance, old → new |
| --- | ---: | ---: | ---: |
| 11 original test scenes | 2.340 → 2.166 | 1.395 → 1.194 | 7.810 → 7.584 |
| 6 new passes | 1.266 → 0.985 | 0.945 → 0.506 | 15.852 → 15.904 |

On the six new passes, the patch distance fell in five cases and the edge distance fell in six. At 1 km the updated simulation has a mean absolute error of 20.43, compared with 26.21 for raw red. At 10 m the updated error is 22.21. Bright area error is 1.51 percentage points and overlap is 0.524. The two Alaskan scenes still have large errors in brightness. The new samples are six dates at two locations, too few to extrapolate these gains worldwide.

On an RTX 5090 using Chromium and Vulkan the globe zoom test sustained 60 animation callbacks per second over 120 intervals at 1,200 × 800 with a 95th-percentile interval of 16.8 ms. The animated Guadalupe deck test ran at 60 callbacks per second at 1,056 × 1,056. These are local measurements with data loaded. They exclude network startup and offline inference.

## Reproduce

Run from the repository root with Python 3.13, ExifTool, Playwright Chromium and a WebGL 2 browser with gzip DecompressionStream support. Allow at least 10 GiB on the ignored `data` path plus the Python environment. Processing the full disk also needs substantial memory for the native rasters. Only the code and manifests are tracked in Git. The server reaches the exports in `data/goes/public` and `data/globe/public` through the ignored links `app/cloud-lab/samples` and `app/weather/maps`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r scripts/satellite/requirements.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python scripts/satellite/download.py
.venv/bin/python scripts/satellite/fields.py
.venv/bin/python scripts/satellite/learn.py
.venv/bin/python scripts/satellite/pack.py
.venv/bin/python scripts/satellite/synthesis.py
.venv/bin/python scripts/satellite/disk.py
python3 serve.py --port 4178
```

Reuse an existing virtual environment and server if available. Downloads resume from complete files. The full globe step uses the source URLs from the Descent pass, the trained predictor and the GFS fields in `data/gfs`. It downloads that forecast with `scripts/analysis.py` if it is missing. Skip `disk.py` for the regional viewer alone. Use `disk.py --pyramid-only` to rebuild the two tile levels from a completed `native.npy`. For a single pair use `download.py --only descent`. Training and the complete export need all scenes. If system cuDNN conflicts with a CUDA PyTorch wheel, give the matching libraries inside that environment priority for GPU commands. A CPU run also works. Hardware and dependency versions may change the exact checkpoint.

In a second shell, set `LAB_URL` and `GLOBE_URL` to the running server’s `/cloud-lab/` and `/weather/` URLs. The browser tools accept `--browser` with a Chromium executable and `--vulkan` for hardware testing on compatible systems.

```sh
.venv/bin/python scripts/satellite/evaluate.py "$LAB_URL" --images
.venv/bin/python scripts/satellite/verify.py
.venv/bin/python scripts/satellite/previous.py "$LAB_URL"
.venv/bin/python scripts/satellite/appearance.py --baseline data/goes/public/previous
.venv/bin/python scripts/satellite/smoke.py "$LAB_URL" --scale 2
.venv/bin/python scripts/satellite/globe_check.py "$GLOBE_URL"
```

`evaluate.py` reads the actual WebGL output, benchmarks all four methods and exports 3,200 × 3,200 lossless PNG frames. No Sentinel image is opened inside that browser session. `verify.py` remeasures the saved images against uncompressed Sentinel data. It checks all 864 GOES input windows, confirms region separation, adds 10 m metrics and generates overlap diagrams. The two red baselines for 10 m metrics use CPU interpolation checked against the browser’s 1 km averages. `smoke.py` exercises scene selection, seed reproducibility, panning, motion, mobile layouts and the static fallback.

`previous.py` reads the renderer from Git revision `b45b60b` and renders seed 1 with the same input maps. The two version comparison steps are optional and require that revision in local history. Existing frames from that renderer can be supplied with `--saved DIRECTORY`. The globe test checks zoom anchoring, streamed levels, switching the detail and seed, observation layers, URL persistence, date line, polar regions, infrared fallback and mobile controls.

The browser serves per-scene and aggregate results at `/cloud-lab/samples/metrics.json` and `/cloud-lab/samples/appearance.json`. To inspect one scene, select **This scene** below the viewer. If you change model weights or shaders, regenerate controls, renders, verification diagrams and metrics together. Use a new scene key if the source crop changes so cached values still refer to the correct observation.
