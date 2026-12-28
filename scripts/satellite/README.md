# Satellite clouds: main globe, Cloud globe and Cloud lab

## Clouds for the main globe

The main simulator at `/` grows its clouds from geostationary scans. `sky.py` prepares them, `app/sky.js` streams them and `app/observed.glsl` turns them into volumes. Nothing from a photograph or from Sentinel-2 enters the scene. Sentinel-2 images only trained the network and serve as a reference in the checks.

1. `scans.py` downloads the scan closest in time to each ISS photograph and the next one, for motion. It uses GOES-16, GOES-18, GOES-19 and Himawari-9, all without credentials.
2. The network from Cloud lab predicts the mean, contrast and skewness of brightness below the resolution of the red band.
3. Cirrus bands, infrared temperatures and the cloud products separate ice from the low cloud below it. Himawari has no cirrus band, so there the ice comes from infrared temperatures and is coarser. Red light that the air scatters over clear sea is subtracted from the Himawari scans.
4. Each layer moves from where the satellite saw it to the ground below, which corrects the parallax of its height. Optical flow and forecast winds then carry it to the minute of the photograph.
5. The result goes to `data/sky/public/<name>/` as WebP planes at 4 km, 2 km and 500 m. The file header of `sky.py` lists them.

```sh
.venv/bin/python scripts/satellite/scans.py
.venv/bin/python scripts/satellite/sky.py
.venv/bin/python scripts/satellite/windows.py
python3 scripts/satellite/bundle.py --pack
```

`sky.py --only 617674` rebuilds one scan. The main scan of 10 March 2025 reuses the data of Cloud globe, so run `disk.py` and `passes.py` first. `bundle.py --pack` writes `data/sky/sky.zip` and records its checksum in `bundle.json`. Upload the file to a release and set the address in `bundle.json`. A checkout or the page workflow then gets the scans with `python3 scripts/satellite/bundle.py`.

### Agreement with Sentinel-2C

`windows.py` renders nine 48 km squares with the main renderer from the position and at the time of Sentinel-2C, as reflectance and without air. It writes the pairs to `data/checks/windows/`.

| Window | Correlation at 0.5 km | Mean brightness, render | Mean brightness, Sentinel-2C |
| --- | ---: | ---: | ---: |
| Descent | 0.914 | 0.244 | 0.266 |
| Storm canopy | 0.968 | 0.565 | 0.585 |
| High plume | 0.858 | 0.471 | 0.470 |
| Arc | 0.793 | 0.558 | 0.525 |
| Cloud bank | 0.882 | 0.390 | 0.380 |
| Lanes | 0.907 | 0.235 | 0.267 |
| Cloud line | 0.955 | 0.259 | 0.285 |
| Breaks | 0.790 | 0.178 | 0.210 |
| Flecks | 0.812 | 0.244 | 0.277 |

The correlation averages 0.875 and the mean brightness differs by 0.023 on average, on a scale from 0 to 1. On average, contrast at scales from 0.5 to 4 km is within 4% of Sentinel-2C. It is 9% too strong from 250 to 500 m, 24% from 120 to 250 m and 52% below 120 m. These windows guided the tuning of the renderer, so they are not an independent test. Below 500 m the shapes are procedural. They have similar statistics, but not the positions of real clouds.

## Explore a full Earth

Open `/weather/` on the simulator server. Drag to rotate. Scroll or pinch to zoom toward a cloud. **Dive into clouds** starts a flight to the Line Islands from the initial view and zooms toward the current center from other locations. **Fly to** offers storm systems, the date line, the night side, the Arctic and coordinate entry. The URL preserves the view, layer and random seed. Try `?lon=-126.18&lat=31.36&km=1800` or `?lon=-151.6&lat=-9.4&km=24`. Here `km` is the vertical extent of the orthographic view in its center plane.

**Composite** transitions from an orbital view to the learned cloud field at about 2 km per rendered pixel. The finest details blend in from 510 to 95 m per rendered pixel. With the globe focused, hold Space to suppress them, or toggle **Detail** and regenerate the seed. The resynthesis stays anchored to the sphere as the camera moves. **Visible** and **Infrared** bypass procedural clouds. Press H for a clean view and 0 to return to the Pacific.

The globe is an archived weather snapshot on 10 March 2025. The times and sources below differ. The label describes the center of the screen.

* Over the Pacific, the [GOES-18 archive](https://registry.opendata.aws/noaa-goes/) supplies the 20:20 UTC full-disk scan and the next B02 and B04 scans at 20:30 UTC for motion estimates. In daylight the overview follows sunlight-normalized B02. The night estimate uses B13, clear-sky mask and surface temperature. The visible layer is dark where GOES has no sunlight.
* The rest of Earth uses [NOAA GridSat-B1](https://www.ncei.noaa.gov/products/climate-data-records/geostationary-IR-channel-brightness-temperature) infrared at 21:00 UTC, blended with [GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) low, middle and high cloud forecasts valid at 20:00 UTC. GFS fills gaps and the poles. Beyond GOES, both observation switches show the thermal mosaic with modeled gaps. The lower spatial resolution and the time offset limit confidence across the transition.
* The overview blends over a NASA Earth basemap with simulated illumination. Visible texture below sensor resolution is an estimate everywhere. The model was trained on daytime ocean scenes. The land, night and polar estimates have no equivalent validation. The globe is a top-down rendering on a sphere. The separate regional lab supports an oblique view and short-term advection. Neither simulates global cloud evolution.

`disk.py` retrieves 19 complete ABI files for this snapshot plus the infrared mosaic. It predicts fine-scale statistics in overlapping blocks, then reduces them to a 21,696² ABI grid. The browser starts with a 2,712² overview, a thermal and cloud-properties map, and a 4,096 × 2,048 world map. The texture cache streams two higher levels of 678² tiles with four pixels of real adjacent data on all sides. It holds 16 tiles per level. The 2 km level also has 16 slots for B04, B05 and two components of B04 optical flow, plus 16 slots for two estimated heights and a strand direction. All three maps for each location arrive together. The shader projects geodetic coordinates into GOES fixed-grid scan angles, blends levels and fades to the parent level at temporarily missing edges. Three projections of the shared procedural fields keep the texture continuous at the date line and poles.

### Compare the live globe with Sentinel-2C

Select **Sentinel-2C** to fly to one of nine saved South Pacific windows. When you are zoomed in with the center inside one of them, **Compare Sentinel-2C** opens that area directly. **Fly to → Sentinel-2C comparisons** always opens the picker. A complete square spans 48 km. Try `?compare=line&km=12` for the center of a narrow cloud band, `?compare=canopy&km=48` for a storm or `?compare=descent&km=12` for trade cumulus. The live WebGL globe fills the left pane. Only the other pane loads the selected 4,800 × 4,800 RGB image. The panes stack on phones.

Drag, pinch, double-click or scroll on either image. Both images use one center and width, limited to the saved window. Select the distance to see the full square. The arrows change location, the title opens the picker, **Detail** switches to the smooth model, and the shuffle icon changes only the simulation. **Globe** or Escape returns to the same point at the same scale. The URL records the scene, width, east and north offsets in kilometers, detail setting, altitude selection and seed. Try `?compare=plume&km=16&altitude=high`. Use **Low** for the estimated clouds underneath the high ice layer and **Both** to composite the two. Either layer can include more than one cloud type.

`passes.py` retrieves windows of B04, B03 and B02 from eight Copernicus Sentinel-2C L2A granules. Each RGB sample covers 10 m in the 6,371 km sphere’s orthographic center plane. The script transforms plane coordinates to native UTM coordinates and samples each channel, then applies the fixed display stretch used in Cloud lab. It exports 34 MiB of WebP images, previews and metadata to `data/globe/public/passes`. The full-size WebPs use quality 95. Contains modified Copernicus Sentinel data 2025. Sentinel timestamps are 128 to 281 seconds later than the estimated local GOES scan. Wind and the different viewing angles can displace clouds between panes. The comparison uses the same geography without fitting the images to each other.

The globe estimates two layers in daylight close-ups over GOES coverage. The cirrus band B04 constrains upper opacity. B05, B13 and residual visible brightness help preserve lower clouds seen through thin ice. The two heights are spatially weighted estimates from the GOES cloud-top height product. The low estimate gives more weight to nearby low tops with little ice signal. The upper estimate emphasizes high tops with an ice signature. Where measurements are missing, they approach 1.42 km and 10.5 km respectively. Cloud cover is estimated separately.

The shader uses the native B02 structure tensor for the direction of ice strands. It estimates the axis of the fine visible structure after subtracting the broader brightness gradient. B04 optical flow supplies the movement of high ice. In comparison mode, low cloud uses the local mean 925 hPa GFS wind over nine forecast cells. Both estimated layers drift toward the reference time, with their fine texture and shadows attached. The globe uses the pass time, location and viewing angles from Sentinel metadata for projection. No Sentinel pixels enter the renderer. The two scans and viewing geometry cannot recover what is hidden under opaque cloud.

Nearby GOES brightness distinguishes an isolated heap from an extended deck. Smooth overlapping swells give continuous shading through cloud banks. Low clouds with a weak ice signal and smooth visible gradients can also form elongated streaks. The thermal and forecast fallback receives gentler detail. The two-layer estimate runs independently of the regional model.

### Checking fragmentation on the globe

`structure.py` compares the previous and current globe against the nine displayed Sentinel windows. These are development examples, including the original Descent training location. For each 48 km square the test renders seeds 1, 2 and 3 at 1,600 × 1,600, reduces the reference to the same size, smooths mean RGB with a Gaussian of 1.7 pixels and thresholds it at 38%, 50%, 63% and 75% of white. Eight-connected bright regions approximate visible cloud shapes. Small and large shares count the percentage of bright area in regions under 0.5 km² and over 4 km² respectively. Interior share counts bright area more than 240 m from a boundary.

The table reports mean absolute differences from Sentinel in percentage points, with equal weight per location, threshold and seed. Lower is closer. The results measure area and fragmentation independent of the exact locations of individual clouds. Bright areas can include glint, haze or land. They are only a proxy for cloud cover.

| Image statistic | Earlier globe | Current globe |
| --- | ---: | ---: |
| Bright fraction of the frame | 0.97 | 0.94 |
| Small share | 2.54 | 2.42 |
| Large share | 5.30 | 4.80 |
| Interior share | 3.22 | 2.67 |

All four mean errors decreased. The largest improvement was in the share of bright areas larger than 4 km². Error in the small share decreased in two of the three seeds.

### Overlapping clouds and shading

`overlap.py` compares the seed 1 globe with each Sentinel crop reduced to 720 × 720 pixels. The bright and very bright measures count pixels above 38% and 90% of white respectively. Fine contrast measures the standard deviation of the residual after Gaussian smoothing with a one-pixel standard deviation. Medium contrast measures the difference between one- and three-pixel smooths the same way. All values are percentages of area or full display range.

| View and measurement | Earlier | Current | Sentinel-2C |
| --- | ---: | ---: | ---: |
| High plume, central 16 km, bright area | 53.41% | 49.51% | 48.87% |
| Storm canopy, southeast 16 km, very bright area | 8.92% | 7.30% | 6.28% |
| Cloud bank, southern 16 km, bright area | 16.89% | 16.63% | 16.85% |
| Cloud bank, central 8 km, fine contrast | 0.44% | 0.44% | 0.33% |
| Cloud bank, central 8 km, medium contrast | 0.90% | 0.92% | 0.92% |
| Sparse cumulus, northeast 8 km, very bright area | 0.47% | 0.46% | 0.46% |
| Sparse cumulus, northeast 8 km, fine contrast | 0.69% | 0.69% | 0.68% |

The following close-ups use seeds 1–5. The comparison measures each render independently. These are development examples.

* In `?compare=canopy&km=16&x=12&y=-12`, the southern half exposes the lower deck. The fraction above 38% of white averaged 4.01% before and 11.94% after, versus 11.73% in Sentinel. Mean absolute error fell from 7.72 to 0.74 percentage points. Brightness is only a proxy for lower cloud in this area. In the full crop the updated simulation still undershoots total bright area and overstates the brightest highlights.
* In `?compare=bank&km=16&x=5&y=-15`, measure the strands 2–9 km east and 19–23 km south of the scene center. The structure tensor of brightness filtered between 110 and 780 m gives an axis measured clockwise from horizontal. Its average moved from 47.28° to 18.96°, compared with 17.45° in Sentinel. Mean absolute angular error fell from 29.82° to 4.28°. Individual tendrils remain synthetic.
* In `?compare=plume&km=16`, the updated bright fraction is closer, though fine contrast is still too strong. The script writes all measurements and crop coordinates to `data/globe/overlap.json`.

## Compare regional scenes

The lab reconstructs 32 × 32 km patches of daytime Pacific weather. It has a separate renderer from the global tour. The browser uses one 500 KiB GOES control file for a patch, plus the sun direction and a height for camera focus. The full-resolution Sentinel image is only displayed as a reference. Offline training and evaluation use original Sentinel numbers.

Open `/cloud-lab/` on the simulator server. Try `?scene=descent` for trade cumulus, `?scene=open` for a cellular deck off Guadalupe, `?scene=front` for rolls near the Aleutians and `?scene=tropical&view=volume` to orbit a plume near Samoa. The last three regions were held out. Try `?scene=breaks` and `?scene=veil` to see cases where the reconstruction increased brightness error. The library has references for all 51 scenes. **Compare versions** replaces the GOES panel with the earlier seed 1 simulation. A direct link is `?scene=lines&view=compare&before=1`.

**Compare** links all panels. Select a point to zoom and drag to pan. The GOES menu changes only the left panel. **Swipe** moves a divider across the simulation and the reference. **New seed** regenerates the small features. **Detail** at zero shows the smooth learned prediction. **3D & motion** integrates through two estimated vertical density profiles. Drag to orbit or adjust tilt. Play advects this fixed field from 60 seconds before to 60 seconds after the Sentinel time at 12× speed. Cloud growth and decay are outside the model.

Choose **Cloud forms** in the GOES menu to see which shapes the renderer favors. Orange marks broad cumulus, yellow marks scattered puffs, green marks cellular cloud and purple marks thin ice. Dark areas use the general cloud model and can include both cloud and clear sky. The colors show heuristic blending weights estimated from GOES. The renderer has no independent cloud-type labels. The selection stays active when you change scenes. A direct link is `?scene=streamer&view=compare&forms=1`. The URL also preserves the lab crop in kilometers with `x` increasing east and `y` increasing south.

## What went into the comparison

[sites.csv](sites.csv) records the original 42 samples selected by visual screening of 185 previews for a range of cloud structures over water. We saw some test results and examples during this work. [audit.csv](audit.csv) records nine additional passes for follow-up evaluation. Four use a common square near Tahiti, shifted 17 km north to avoid missing data at the scan boundary. Two cover a common square in the Gulf of Alaska. Three more show the waters east and northeast of Hawaiʻi. An [Earth Search query for the globe date](https://earth-search.aws.element84.com/v1/search?collections=sentinel-2-l2a&bbox=-154.84,19.02,-153.61,20.31&datetime=2025-03-10T00:00:00Z/2025-03-10T23:59:59Z) found no Sentinel-2 scene there on March 10. The lab compares March 12 (`?scene=hilo`), March 22 (`?scene=hawaii`) and April 1 (`?scene=windward`) with their own GOES observations. Their local scan times differ from Sentinel by about 136–149 seconds. We used examples from both evaluation groups to review the revised renderer. The learned weights and patch fields use only training data, with checkpoint selection on the validation split. The scene names describe appearance without independent cloud-type labels. These samples do not represent the frequency of cloud regimes.

| Split | Crops | Regions | Use |
| --- | ---: | --- | --- |
| Training | 25 | Line Islands, Baja, Hawaiʻi, Kodiak, Galápagos, Tuamotu, California | Weights and feature normalization |
| Validation | 6 | Palmyra, Oregon | Checkpoint selection and renderer development |
| Test | 11 | Guadalupe, Aleutians, Samoa | Original geographic holdout |
| New passes | 9 | Tahiti, Gulf of Alaska, east of Hawaiʻi | Follow-up on different dates and locations |

* **NOAA GOES-18** comes from the [GOES open archive](https://registry.opendata.aws/noaa-goes/). Each sample has 11 full-disk ABI CMIP bands, 02, 04, 05, 06, 07, 08, 09, 10, 13, 15 and 16. Second B02 and B04 images bracket the target time. The six other products supply the clear-sky mask, top height and temperature, top phase, optical depth and particle size. See the [ABI band and scan description](https://www.nesdis.noaa.gov/our-satellites/currently-flying/goes-east-west/abi-scan-mode-information-and-channel-summary) and [NOAA cloud products](https://www.star.nesdis.noaa.gov/goesr/product_cp_cloud.php). The downloader reads spatial windows by HTTP range and retains the source URL, coordinates, units and quality flags in each NPZ.
* **Sentinel-2C** uses the [Earth Search L2A archive](https://registry.opendata.aws/sentinel-2-l2a-cogs/). Contains modified Copernicus Sentinel data 2025. The [Descent item](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2C_5LPK_20250310_0_L2A) illustrates the metadata. Each crop has 3,200 × 3,200 original RGB pixels from B04, B03 and B02 at 10 m. Display channels use `sqrt(clip(DN / 10500, 0, 1))`. We average the three display channels for brightness. This is a visual comparison with a surface product. The scores have no interpretation as calibrated cloud reflectance or absolute water content.
* **Timing** uses a swath-based estimate of when GOES viewed each area, and the Sentinel item timestamp. The median absolute offset from the primary GOES observation is about 136 seconds, and the largest is 396 seconds. One missing height scan at Tuamotu led to using the other bracketing stack. The 10-minute full-disk scan start is earlier than the local observation. Neither camera has a precise per-cloud timestamp here.

## From measurements to clouds

1. `fields.py` projects GOES onto a UTM grid at 250 m spacing. There are 160 × 160 control samples with a 4 km margin on each side. This oversamples the native ABI bands. The red channel has 500 m sampling at nadir and a larger footprint off axis. A smoothed cloud height and the two viewing directions approximate differential parallax. Bidirectional Farnebäck flow between red-band scans interpolates cloud motion. Registration uses time, geometry and GOES measurements only.
2. `learn.py` trains a 37,957-parameter convolutional model directly on 24 ABI-derived and geometry features. The five targets are brightness, local contrast, the fraction of fine-scale variation expressed as a ratio of standard deviations, skewness and bright fraction. Training aggregates 10 m measurements inside 250 m cells and uses 50 m cells for fine contrast. A bounded residual adjusts the aligned visible band. Training used seed 23, 1,600 updates and evaluation every 50 updates. The selected checkpoint was step 300 with validation loss 0.11231. Using measurable statistics avoids the need to infer an unknown 3D training volume from a single photograph.
3. `pack.py` runs the predictor on each GOES patch and writes five RGBA8 control layers. They contain the learned statistics, cloud-top and optical properties, local orientation, band views, and displacement in meters per second. The image path is separate. The program strips and checks GPS metadata on exported images before serving them.
4. `synthesis.py` starts four periodic random fields from noise. It matches distributions of random projections of normalized 5 × 5 and 7 × 7 patches from 16 training images at five scales. A 4 MiB texture stores the fitted fields for scattered water clouds, decks, deep cloud and high wisps. Both renderers use `app/cloud-lab/detail.glsl` to mix the fields with kilometer-scale cloud bodies. The texture strength depends on the modeled contrast and opacity, so clear patches stay smooth. Large cellular gaps appear mainly in dense water clouds with strongly negative brightness skew.
5. In both renderers, `cloudForms` blends procedural shapes using brightness, contrast, skewness, bright fraction, top height, ice phase and four nearby brightness samples. The following rules are visual heuristics.
   * Cumulus has overlapping rounded tops spaced roughly 1.55 km apart. Smaller lobes follow the same body. A small bright fraction and strong positive skew favor isolated tufts. Smooth translucent areas get less fine texture.
   * The lab stretches bank cells along local brightness contours and motion. Low broken decks blend from a 430 m pattern toward a 1.75 km pattern. The globe uses smooth fields at several scales to avoid dark polygonal seams over continuous banks.
   * Thin ice uses strands that share a bend. In the lab, phase and ABI B04 weight the dominant orientation of the visible image. An aligned B02 feature or a B04 signal near ice can extend a wisp beyond the retrieved ice mask. Strongly aligned scenes allow more tightly focused strands. Across water, a little directional surface texture shows through transparent areas.
   * In the lab, warm B13 and a B05 return stronger than expected from B04 support a separate water cloud beneath thin ice. The model partitions optical depth between a wispy upper layer and independently textured lower clouds with a marine height prior. The overhead view multiplies the layer transmissions.
6. `app/cloud-lab/clouds.frag` limits drift in local mean and variance with a low-pass correction. The overhead view shades optical columns and displaces shadows according to the Sun. The angled view uses two cached 1,536² column textures and a 112-step orthographic ray integral. At 3.1 km the ray switches from one texture to the other. Optical depth blends between the two profiles near the split. Separate 2 km grids of low and ice heights keep abrupt changes in the observed top from turning into vertical walls. The regional volume uses B02 flow for visible clouds and tracks high ice between two B04 scans. Forward and backward flows must agree and the image must have enough contrast. Sixteen of the 51 scenes support a distinct ice drift estimate. Eight also have enough unobstructed low cloud to estimate separate low drift. The renderer uses local visible motion where support is absent. Try `?scene=wisps&view=volume` or `?scene=bank&view=volume` and select **Play**. The vertical profile and illumination are approximations. At 10 m spacing the overhead output has synthetic fine features. Its real positional information is limited by ABI and registration accuracy.

## Line Islands and Kodiak close-ups

`forms.py` measures these development examples with seed 1 and 10 m spacing. The reference is the displayed Sentinel WebP. Values closer to its column indicate a better match for one visual property. Neither the tests nor the references supply any pixels to the live simulation.

| View and measurement | Earlier | Current | Sentinel-2C |
| --- | ---: | ---: | ---: |
| Narrow band, 12 km, fraction of dark pixels in bright regions | 5.98% | 5.69% | 6.69% |
| Narrow band, upper third of the same view, bright fraction | 2.29% | 2.54% | 4.28% |
| Thin streamers, 12 km, directional coherence at 100 m | 0.809 | 0.806 | 0.841 |
| Thin streamers, 12 km, directional coherence at 50 m | 0.476 | 0.459 | 0.305 |
| Thin streamers, central diagonal only, coherence at 50 m | 0.760 | 0.751 | 0.741 |
| Bright cloud bank, 4 km, cell contrast | 1.78% | 1.78% | 1.75% |
| Bright cloud bank, 4 km, variation in cell contrast, percentage points | 0.517 | 0.517 | 0.613 |
| Kodiak ice streaks, 12 km, directional coherence at 50 m | 0.937 | 0.937 | 0.932 |

The narrow band test also runs seeds 1–5. The mean absolute error for dark gaps fell from 1.44 to 1.29 percentage points. In the upper third, where scattered puffs dominate, error in the fraction brighter than 38% of white fell from 2.12 to 1.86 percentage points. The simulation misses some small clouds.

* Open `/weather/?compare=line&km=12`. A 600 m Gaussian defines the local mean. Where it exceeds 55% of white, count pixels at least 15 percentage points darker than that mean. Shadows and edges also contribute to this proxy for holes.
* Open `/cloud-lab/?scene=streamer&view=compare&km=12&x=4&y=7&before=1`. Coherence measures how strongly brightness gradients share an axis after Gaussian smoothing. It ranges from zero for isotropic gradients to one for parallel strands. The central strip runs from lower left to upper right and extends 1.91 km on either side. The whole image at 50 m is overly directional in the simulation. In the reference, sea texture contributes many fine edges outside the plume.
* Open `/cloud-lab/?scene=tower&view=compare&km=4&before=1`. Cell contrast is the standard deviation of the difference between 80 m and 250 m Gaussian smooths, as a percentage of full display range. To measure how evenly the texture is distributed, repeat the contrast measurement within each of sixteen 1 km squares. The standard deviation of those results is the variation in percentage points. A uniform pattern can match overall contrast while missing this variation.
* Open `/cloud-lab/?scene=ice&view=compare&km=12&before=1` to check the same directional coherence on the long, nearly parallel streaks off Kodiak.

## Regional Cloud lab results

The first two tables give equally weighted averages over the original 11 test scenes. Errors are smaller when the images agree. Each render used seed 1 and the full frame. Brightness and contrast are on a 0–255 display scale. The red baselines use sunlight-normalized B02 with a square-root stretch. The aligned red baseline adds parallax correction and temporal interpolation.

| Method | 1 km mean absolute error | 1 km Pearson r | 250 m mean absolute error | 250 m SSIM | 250 m contrast error | 50 m contrast error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original red | 24.93 | 0.585 | 27.01 | 0.425 | 5.42 | 2.53 |
| Aligned red | 20.93 | 0.777 | 22.82 | 0.542 | 5.58 | 2.56 |
| Smooth prediction | 13.81 | 0.774 | 16.22 | 0.560 | 5.54 | 2.59 |
| Earlier simulation | 14.43 | 0.742 | 17.51 | 0.476 | 3.00 | 1.18 |
| Updated simulation | 14.44 | 0.743 | 17.54 | 0.473 | 2.95 | 1.17 |

The model improves brightness most. Adding procedural structure approximately halves the contrast error compared with the smooth prediction at a cost of 1.32 brightness levels in 250 m mean absolute error. Texture error compares local standard deviations, measured from all 10 m samples within the specified cell size. Variances are averaged on the 250 m grid with a Gaussian of 400 m standard deviation before taking their square roots. SSIM uses an 11 × 11 Gaussian window on 250 m averages. The smooth model scores highest there. A realistic tuft can be in the wrong place.

| Method | 10 m mean absolute error | Bright area error in percentage points | Mean intersection over union |
| --- | ---: | ---: | ---: |
| Original red | 27.79 | 12.07 | 0.482 |
| Aligned red | 23.66 | 10.66 | 0.530 |
| Earlier simulation | 18.97 | 3.31 | 0.508 |
| Updated simulation | 19.01 | 3.54 | 0.504 |

A bright pixel exceeds 0.38 on the normalized display scale. The bright footprint is a visual proxy. Glare, land and thin layers can confound it. Area error is the absolute difference in bright percentages per scene. Overlap measures the intersection divided by the union of the two binary footprints. Two empty footprints would score one. The simulation estimates total area more closely. Alignment alone slightly outperforms the simulation at placing individual bright pixels.

### How much closer are the textures?

`appearance.py` compares the output of both renderers with uncompressed Sentinel RGB. Scores are mean absolute distances between corresponding quantiles. The patch score averages 64 independent random projections of 4,096 sampled, mean-centered 9 × 9 patches at each of six pixel widths (10, 20, 40, 80, 160 and 320 m). The edge score compares distributions of absolute horizontal brightness differences at the same scales. Tone compares brightness distributions. Lower values indicate more similar statistics. None measures exact feature locations or whether humans can distinguish two images.

| Scenes | Patch distance, old → new | Edge distance, old → new | Tone distance, old → new |
| --- | ---: | ---: | ---: |
| 11 original test scenes | 1.688 → 1.632 | 1.006 → 0.964 | 7.097 → 7.114 |
| 9 follow-up passes | 0.726 → 0.722 | 0.492 → 0.491 | 12.767 → 12.812 |

Average patch and edge distances decreased in both groups. Tone distance increased slightly. Patch distance fell in 27 of 51 scenes. The original 11 scenes show the clearest texture improvement. The nine follow-up passes changed little on average.

On the 11 original test scenes, average 10 m brightness error rose by 0.04 levels and bright area error rose by 0.22 percentage points. Both groups informed visual tuning, so the results describe these examples and cannot establish worldwide performance.

On an RTX 5090 using Chromium and Vulkan the globe zoom test measured 60.0 animation callbacks per second over 120 intervals at 1,200 × 800 with a 95th-percentile interval of 16.8 ms. The animated Guadalupe deck test ran at 60.0 callbacks per second at 1,056 × 1,056. These are local measurements with data loaded. They exclude network startup and offline inference.

## Reproduce

Run from the repository root with Python 3.13, ExifTool, Playwright Chromium and a WebGL 2 browser with gzip DecompressionStream support. Allow at least 12 GiB on the ignored `data` path plus the Python environment. Processing the full disk also needs substantial memory for the native rasters. Only the code and manifests are tracked in Git. The server reaches the exports in `data/goes/public` and `data/globe/public` through the ignored links `app/cloud-lab/samples` and `app/weather/maps`.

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
.venv/bin/python scripts/satellite/passes.py
python3 serve.py --port 4178
```

Reuse an existing virtual environment and server if available. Downloads resume from complete files. The full globe step uses the source URLs from the Descent pass, the trained predictor and the GFS fields in `data/gfs`. It downloads that forecast with `scripts/analysis.py` if it is missing. Skip `disk.py` and `passes.py` for the regional viewer alone. Use `disk.py --pyramid-only` to rebuild the two tile levels from a completed `native.npy` and the source scans. For an existing globe with the original scans and `native.npy`, use `disk.py --layers-only` to add or refresh both companion maps. Rerun `passes.py` to add geometry and wind to the index. For a preexisting regional library, use `download.py --mode goes` to fetch missing cirrus scans, followed by `pack.py --controls-only` to compute the top and drift estimates. For a single pair use `download.py --only descent`. Training and the complete export need all scenes. If system cuDNN conflicts with a CUDA PyTorch wheel, give the matching libraries inside that environment priority for GPU commands. A CPU run also works. Hardware and dependency versions may change the exact checkpoint.

In a second shell, set `LAB_URL` and `GLOBE_URL` to the running server’s `/cloud-lab/` and `/weather/` URLs. The browser tools accept `--browser` with a Chromium executable and `--vulkan` for hardware testing on compatible systems.

```sh
.venv/bin/python scripts/satellite/evaluate.py "$LAB_URL" --images
.venv/bin/python scripts/satellite/verify.py
.venv/bin/python scripts/satellite/previous.py "$LAB_URL"
.venv/bin/python scripts/satellite/appearance.py --baseline data/goes/public/previous
.venv/bin/python scripts/satellite/smoke.py "$LAB_URL" --scale 2
.venv/bin/python scripts/satellite/globe_check.py "$GLOBE_URL"
.venv/bin/python scripts/satellite/structure.py "$GLOBE_URL"
.venv/bin/python scripts/satellite/forms.py "$GLOBE_URL"
.venv/bin/python scripts/satellite/overlap.py "$GLOBE_URL"
```

`evaluate.py` reads the actual WebGL output, benchmarks all four methods and exports 3,200 × 3,200 lossless PNG frames. No Sentinel image is opened inside that browser session. `verify.py` remeasures the saved images against uncompressed Sentinel data. It checks all 969 GOES input windows, confirms region separation, adds 10 m metrics and generates overlap diagrams. The two red baselines for 10 m metrics use CPU interpolation checked against the browser’s 1 km averages. `smoke.py` exercises scene selection, seed reproducibility, panning, motion, independent layer velocities, mobile layouts and the static fallback.

`previous.py` reads the renderer from Git revision `7d09d32` and renders seed 1 with the same input maps. Existing frames from that renderer can be supplied with `--saved DIRECTORY`. The globe test checks zoom anchoring, streamed levels, switching the detail and seed, observation layers, URL persistence, date line, polar regions, infrared fallback and mobile controls. It also opens all nine windows, pans both panes, tests the low and high layer switches and checks that changing the seed leaves the observation alone. The globe tests `structure.py`, `forms.py` and `overlap.py` compare with revision `16e1e0c`. The lab still uses `7d09d32` for its previous overhead frames. The new motion and height estimates change the angled view only.

The browser serves per-scene and aggregate results at `/cloud-lab/samples/metrics.json` and `/cloud-lab/samples/appearance.json`. To inspect one scene, select **This scene** below the viewer. If you change model weights or shaders, regenerate controls, renders, verification diagrams and metrics together. Use a new scene key if the source crop changes so cached values still refer to the correct observation.
