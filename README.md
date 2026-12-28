# Earth Simulator

An interactive WebGL 2 Earth with thirteen ISS Expedition 72 camera studies. The first view shows the whole planet. Where a geostationary satellite saw the scene, its scan places the clouds, and the renderer grows them as volumes with billows and wisps too small for the satellite to resolve. The camera flies from view to view, by hand or as an automatic tour that loops. The last view, **Descent**, is a 26-second flight from 487 km to 8 m above the central Pacific, through the clouds that GOES-18 recorded there. One renderer draws the same Earth, air and weather in every view.

**[Open the live version](https://kylemcdonald.github.io/globe-simulator/)** in a browser with WebGL 2. GitHub Pages serves `app/` together with 244 MB of satellite scans from a release of this repository. Cloud globe and Cloud lab only run locally because their data takes about 2.4 GB, more than Pages allows.

## Run

Use Python 3.9 or newer.

```sh
python3 scripts/satellite/bundle.py
python3 serve.py --port 4178
```

The first command downloads the high-resolution satellite scans to `app/sky/` and verifies them. It needs Python 3.11. Without the scans the app still runs with the bundled infrared maps and weather analysis.

Open port 4178 on the server in a browser with WebGL 2 and graphics acceleration. Only `app/` is served. No build step, API key or package manager is needed. All other tour assets are in the repository. A static server can also serve this directory.

The server listens on all IPv4 interfaces and has no authentication. Keep it on a trusted network. The browser makes optional requests for extra geographic tiles during close free exploration. If they fail, the bundled maps remain active. The demo runs entirely from the bundled assets.

Use `?demo=0` for a paused overview or `?frame=742575` to open a particular ISS frame. The demo observes reduced motion preferences. Append `?demo=1` to explicitly start playback.

Use `?view=descent` to open the flight, or `?view=descent&t=13` to pause it 13 seconds in.

Open [Clouds from orbit](app/clouds/index.html) at `/clouds/` to compare the same 50 km square in four satellite images. Select a point to zoom all four views. Change the GOES time to compare a nearby scan with each overpass, or play the hour around the flight. The page works offline and does not change the simulator's weather.

After [preparing the satellite data](scripts/satellite/README.md), open **Cloud globe** at `/weather/` to explore a complete Earth on 10 March 2025. Choose **Dive into clouds** to go from the GOES-18 overview to procedural detail near the Line Islands. Zoom anywhere or try the North Pacific spiral under **Fly to**. The readout identifies the satellite or forecast at the center of the view. **Sentinel-2C** opens a synchronized comparison at any of nine saved locations. Try `/weather/?compare=plume&km=16` and switch between **Low**, **High** and **Both** to inspect overlapping clouds. Try `/weather/?compare=canopy&km=16&x=12&y=-12` for lower clouds under an anvil. Use **Fly to → Hawaiʻi** to explore the area east of the Big Island.

Open **Cloud lab** at `/cloud-lab/` to compare 51 GOES-18 reconstructions with overlapping Sentinel-2C images. Try **Compare versions** for the earlier renderer and the current one alongside the observation. Choose **Cloud forms** in the GOES menu to see where the model favors broad cumulus, scattered puffs, cellular banks or wispy ice. Try `/cloud-lab/?scene=wisps&view=volume` and press **Play** to see thin ice drift separately over lower clouds. The lab has texture measurements and nine additional passes near Tahiti, in the Gulf of Alaska and east of Hawaiʻi. The three Hawaiʻi comparisons use their own dates and matching GOES scans. The original global tour remains available at `/`.

Open **Adjust → Explore a city** for fourteen independent 420 km views. Direct links use the city key, such as `?city=rome`, `?city=new-york`, `?city=tokyo` or `?city=cape-town`. The complete list is in `app/places.js`. The camera centers each city with illustrative daylight. The initial maps are bundled, so the city menu also works offline. Starting the demo from a city returns to the whole Earth.

## Controls

| Input | Action |
|---|---|
| Drag | Orbit the cloud or ground under the pointer |
| Shift-drag, secondary drag or two fingers | Pan. The grabbed point stays under the pointer |
| Wheel, pinch, + or − | Zoom toward the pointer, from 40,000 km down to 8 m |
| Space, left or right arrow | Toggle playback or switch views |
| 0 or R | Return to the globe or restore the current camera |
| Click a photograph | Fly there. Drag on the way to stop and look around |
| C | Reset to the fitted viewpoint and compare with the astronaut photo |
| D | Toggle the absolute RGB difference. Darker areas match more closely |
| G | Step through the making of the clouds: the satellite picture, the volume at the scale of the satellite, and the full detail |
| S | Adjust the Sun, clouds, haze, ocean glint, exposure, tilt and roll |
| J or Adjust → Copy view JSON | Copy the current view for a bug report, even during a flight |
| Descent: drag, wheel or pinch | Leave the path and explore. Play or the flight time slider returns to it |
| H or F | Hide the interface or toggle full screen |
| Adjust → Save render | Export the simulation as a PNG without interface elements or reference imagery |

The camera is [three-grab-camera](https://github.com/kylemcdonald/three-grab-camera), bundled in `app/vendor/` with the core of Three.js. `app/grab.js` adapts it to a globe: up is the local vertical near the ground and the Earth's axis from afar, pans follow the curve of the ground, and the camera stays above the surface. The lens widens as the camera leaves a photograph.

Dragging fades the interface out. It returns when the pointer reaches an edge of the screen, when a finger taps, or when the keyboard moves to a control. With reduced motion, views change without a flight.

The settings panel shows the camera subpoint. The center of an oblique photograph can be hundreds of kilometers away. **Exposure** is an offset from the automatic exposure. **Cloud shadows** affects the ground and atmospheric light shafts. Internal cloud shading remains visible.

To report a visual problem, press **J** while it's visible, then paste the JSON with a short description of where to look. The download button beside **Copy view JSON** saves the same information as a file. If the browser blocks clipboard access, the viewer selects the text for manual copying. The report includes the simulated camera pose, field of view, image dimensions, sunlight, exposure, cloud settings, weather source and flight time where applicable.

## Rendering

Every view, from the whole globe to the water line, uses the same cloud generator, light transport and camera response. A view supplies a camera, a Sun position and a UTC time.

### Cloud control maps

Beyond the edge of a GOES or Himawari scan, [NOAA GridSat-B1](https://doi.org/10.7289/V59P2ZKR) infrared observations locate storms and cloud banks. The maps in `app/controls/` describe the air over the whole Earth, and shaders grow the kinds of cloud that such air supports.

The renderer rounds UTC to the nearest hour and loads five global maps from `app/controls/YYYYMMDDHH/`. The timestamp stays fixed while you explore. The cities use 24 April 2025, 16 UTC. The overview and Descent share 10 March 2025, 20 UTC, the hour of the main GOES-18 scan. The viewer loads maps on demand and keeps the flight's hour resident.

`scripts/analysis.py` fetches archived NOAA GFS forecasts. `scripts/controls.py` takes a lead of one to six hours from the preceding forecast cycle so that time-averaged fields are available. It uses the same formulas everywhere.

| Map | Channels |
|---|---|
| `cover.webp` | Middle cloud, low cloud, ice cloud, convective vigor |
| `low.webp` | Top and base of low cloud, sheet or heaps, closed or open cells |
| `deep.webp` | Base and depth of middle cloud, top of deep convection, cloud streets |
| `wind.webp` | Wind near the ground and near the tropopause |
| `thermal.webp` | Infrared contrast between the observed sky and the expected clear surface |

To rebuild the infrared maps, install the satellite script dependencies and run `python scripts/satellite/infrared.py` after preparing the GFS fields. Each weather hour uses the nearest three-hourly GridSat mosaic, at most one hour away. The script samples the 0.07° infrared grid onto a 4,096 × 2,048 map, subtracts brightness temperature from estimated clear-sky temperature and encodes the square root of the difference. A cold patch relative to the ground favors high cloud and vigorous updrafts. Weak contrasts depend more on GFS, since infrared alone can miss low cloud. The weight falls to zero near 70° latitude. GFS also fills missing pixels. The clouds and their visible brightness are estimates. Changing the Sun relights this snapshot.

| Cloud | Cause in the analysis | Typical places |
|---|---|---|
| Scattered cumulus | Warm surface, weak or high inversion. The base is where rising air condenses | Trade winds, land by day |
| Cloud streets | Steady wind through a heated, shallow layer | Trades, cold air leaving a continent |
| Stratocumulus, in closed or open cells | Strong inversion over cool water. Cells open where the sea heats the air | West of Namibia, Peru and California, behind cold fronts |
| Stratus and nimbostratus | Saturated layers and steady rain | Fronts, polar seas |
| Congestus and cumulonimbus | Convective rain, instability and a high crest. Anvils spread along the wind below the tropopause | Tropical convergence zones, warm continents |
| Altocumulus and altostratus | Moist middle layers, free of the ground, rippled by shear and by mountains | Ahead of fronts, in the lee of ranges |
| Cirrus, cirrostratus and cirrocumulus | Ice near the tropopause, drawn out by the wind there | Jet streams, outflow of storms |

- The GFS fields resolve about 13 km. The renderer estimates individual clouds and the gaps between them, so those features can differ from the photographs.
- Seen from afar, clouds are the average of the ones that appear up close. The same moisture and noise define both, and each level replaces the noise it cannot resolve with its expected cover and height.
- `cirrus.webp` is an atlas of sixteen simulated trails of falling ice: hooks, plumes, veils and tangles. `scripts/cirrus.py` makes it by dropping crystals through sheared, turbulent wind. The renderer scatters single trails at three sizes, turned along the wind, so no repeating stripes form.

The reference RGB images appear only in the comparison interface and filmstrip.

### Clouds from satellite scans

Ten scans by GOES-16, GOES-18, GOES-19 and Himawari-9 cover the overview, Descent and nine of the photographs. A scan has one sample per 500 m at best and no depth. `scripts/satellite/sky.py` turns each into two layers, low cloud and the ice above it, with brightness, contrast, height, opacity and the direction of the strands. It shifts each layer onto the ground that it covers and moves it with its wind to the time of the photograph. [The satellite notes](scripts/satellite/README.md#clouds-for-the-main-globe) describe the steps.

`app/observed.glsl` grows clouds from these maps.

- The procedural model of Cloud lab adds the detail that the satellite cannot resolve. Its contrast and skewness come from a network trained on pairs of GOES-18 and Sentinel-2 images.
- Brightness decides how deep a cloud is. A lookup table inverts the light that the renderer returns for a given depth, so a cloud reflects what the satellite measured.
- Measured cloud-top heights place the tops. Thick ice becomes a slab with towers in its brightest cores, and thin ice remains a veil.
- The same function answers at every scale. From orbit it gives the light of the whole scene, and near the ground it gives billows that the camera can fly through.

**Adjust → Satellite, Volume, Detail** or the G key shows the three stages. **Satellite** lays the raw picture on the globe. **Volume** has depth, light and shadow at the scale of the scan. **Detail** adds the rest.

The overview of a scan loads first, at 4 km. Finer tiles follow for the area in view. Beyond the scan the clouds blend into the infrared and forecast reconstruction. In the satellite stage this area shows infrared contrast in grayscale with modeled gaps.

The weather analysis supplies the cloud bases. Cloud under opaque ice is a guess. Ice can still look flat over intense storms, particularly near the edge of day.

### Stratocumulus lighting

The tops of shallow decks rise in groups. Limiting vertical shear in this layer keeps the smaller billows from stretching into long ridges. The height field also drives shadows and the bounds used to skip empty air.

For downward, daylight views of low liquid clouds, [a small fast-clouds network](scripts/decks/README.md) estimates the sunlight and diffuse light that reach the camera. The targets come from CUDA path traces of the globe's own cloud volumes. The network runs once per visible ray in the browser. It blends back into the existing scattering calculation at grazing angles, near sunset, under high clouds and at low resolution. This lighting model is separate from Cloud lab's satellite detail model.

### Sea and sand

The near ocean uses the [Nalu.js spectral simulation](app/vendor/nalu/) from revision `a54a388`. It evolves three wave bands and recovers displacement with two-dimensional inverse FFTs. The globe converts the choppy surface into heights, slopes and a variance for waves smaller than a pixel. The globe supplies the reflected sky, subsurface color and wind-dependent roughness in distant views.

Descent ends beside a modeled sandbar. Its contour sets the beach height, the attenuation of waves in shallow water and the location of the wash. The same water height determines both the ray intersection and how much dry sand is visible.

### Exposure

The camera meters diffuse light from a 64 × 40 image and accounts for direct sunlight separately, using the visible solar disk and the angular field of the lens. This keeps the exposure stable as the Sun crosses the spaces between meter samples. Exposure eases toward a value that keeps bright cloud just below white. Dusk stays darker than noon. All views share one film response.

### Passes

- `app/passes.js` prepares six nested maps, 24 to 24,576 km wide, around the area in view. Wind stretches patterns of moisture along its path. In open cells, descending air clears the centers and rising air forms cloudy walls. A threshold distributes the available cover across several scales. Up close, separate rising heads replace the continuous surface. Positions are hashed from cells in space, so a cloud keeps its place at every zoom. Further passes build shadows, scattering tables and waves. Floating clouds such as anvils cast detached shadows. As the camera moves or the weather changes, a spare layer lets the new detail dissolve in over about half a second.
- `app/earth.frag` traces nearby clouds as volumes, skipping clear air and resolving individual billows. At longer distances it integrates the length of the ray inside each cloud layer and shades the result at the opacity-weighted depth. This retains thin sheets between samples. Clouds smaller than a pixel become a translucent layer with the same mean cover. The three representations blend continuously.
- The atmosphere includes Rayleigh scattering, aerosols at several heights, ozone absorption and cloud shadows. The ocean resolves waves near the viewer. Farther away, the variance of the wave slopes depends on low-level wind and the fraction of surrounding water. Shallow water and suspended sediment affect the color reflected from below the surface.
- At night, the 2016 Black Marble atlas locates city lights. Their color, street-scale variation and the faint blue illumination of unlit areas are illustrative. There is no lunar ephemeris. The off-line terrain uses synthetic fine texture below the resolution of the mosaics.
- `app/earth.glsl` holds the shared geometry in a local frame, accurate from millimeters to thousands of kilometers. `app/renderer.js` runs the passes.
- `app/travel.js` plans the flights between views: a great circle that rises on long trips, with lens, orientation and Sun carried along.
- `app/camera.js`, `app/grab.js` and `app/scenes.js` hold lens projection, interaction and calibrated presets, in km on a sphere of radius 6,371 km. The land is textured with relief shading and has no displaced terrain. Lens stars and window reflections are not modeled.
- `scripts/terrain.py` assembles eight regional mosaics with water occurrence in the alpha channel. `scripts/cities.py` prepares the fourteen urban footprints. `app/tiles.js` can fetch finer cloudless imagery and water tiles in Web Mercator. A new mosaic fades in over the last one. At zoom level 14 the mask comes from the level 13 parent tile. It sends tile coordinates to EOX and Google Cloud Storage without credentials or referrer. Coverage and dates vary by region.

The renderer needs WebGL 2 with floating-point render targets.

## Descent

- `app/flight.js` holds the path and Sun, triangulated from tracked features in a reference video. The flight lands near Caroline Island in the central Pacific. The sandbar is invented.
- Its clouds are the ones that GOES-18 recorded there at 20:20 UTC on 10 March 2025. Their fine detail is procedural and does not copy the reference.
- Below 17 km the shadows of distant banks are shortened, to 44 km at 8 km altitude, to imitate haze filling them. This holds everywhere on Earth.

`python scripts/descent.py "$SIMULATOR_URL" --reference video.mp4` renders each second beside the reference in `data/descent/` and fails if the view jumps. Quick changes, as inside a cloud, must divide into smaller steps. Add `--timing` to measure frame times instead.

## Camera fitting

The original files in `references/` supplied UTC timestamps, focal lengths and sensor aspect ratios. `scripts/orbit.json` records the historical orbital elements and solar coordinates used as starting points. The renderer uses the final plate fits stored in `app/scenes.js`. Matching nominal and effective lens values exactly was less useful than matching sensor coverage, coastline and horizon placement.

| ISS072-E frame | View | Main constraints |
|---|---|---|
| 617674 | South Pacific | Horizon arc, storm coverage and inferred lighting direction |
| 1000000 | Western Cuba | Coastal feature matches and shoals |
| 862232 | Orange River | River bends, desert landmarks and sunglint |
| 862085 | Angola | Desert shoreline and horizon |
| 742575 | Bismarck Sea | Horizon, cloud cores and long shadow direction |
| 838362 | Indian Ocean | Terminator, horizon and solar azimuth |
| 769023 | Southern Indian Ocean | Wide-angle horizon curvature and cloud bands |
| 487315 | Namibia | Telephoto solar disk position and tangent height |
| 421839 | Hawaiʻi | Island outline and volcanic landmarks |
| 420661 | Cuba at dawn | Glint and coasts, fitted to the tilted horizon |
| 394498 | Falcón | Peninsula and isthmus |
| 394484 | New England | Cape Cod hook, glint boundary and rolled horizon |
| 145182 | Western Australia | Shark Bay islands, horizon and glint |

The location for [ISS072-E-617674](https://eol.jsc.nasa.gov/SearchPhotos/photo.pl?mission=ISS072&roll=E&frame=617674) follows the NASA nadir record near 31° S, 134° W. This differs from the caption placing it northwest of New Zealand. A horizon alone cannot determine heading. Some viewpoints use visual estimates. Several landmark fits favor time offsets of roughly 20–30 seconds along the trajectory. These are fitting parameters. Actual camera clock errors remain unknown.

## Reproduce the checks

The optional Python tools run from the repository root. Their cache and test images go in the ignored `data/` directory. Allow about 3.2 GB for the full weather cache, plus space for imagery and renders.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r scripts/requirements.txt
python -m playwright install chromium
python scripts/calibrate.py
python scripts/check.py "$SIMULATOR_URL"
python scripts/survey.py "$SIMULATOR_URL"
python scripts/zoom.py "$SIMULATOR_URL"
python scripts/benchmark.py "$SIMULATOR_URL"
python scripts/satellite/windows.py
```

Set `SIMULATOR_URL` to the root URL of the running server. Use `--browser` with an existing Chromium executable and `--vulkan` for a compatible hardware-accelerated Linux setup.

The [frame-rate and photo comparisons](RESULTS.md) cover all 29 scenes. The benchmark times completed WebGL frames at 1920 × 1080 with moving cameras and live exposure. It reads back one pixel to wait for the GPU and excludes display refresh, loading and image export. `data/benchmark.csv` includes throughput, median and 95th-percentile frame time, and the graphics device. Use `--only "South Pacific" Descent` to time selected views or `--size 2560 1440` for another resolution.

Calibration uses contrast-normalized RootSIFT matches, robust homography inlier selection, then a spherical camera fit along an SGP4 trajectory. Four landmark-rich frames support this check. Eight horizon fits use a robust loss against an elevated blue limb. These diagnostics do not overwrite the tuned cameras.

The browser check exercises controls, flights and the fading interface. It fails if more than 2% of a view burns out. It renders each frame at its original aspect ratio. It writes PNGs and `data/checks/comparison.csv` with the absolute difference of mean channel values and the RGB root-mean-square error after area averaging to 32 × 20 pixels. The latter emphasizes large-scale composition. All columns use 8-bit units. The images include features outside the scope of the model such as station hardware and optical effects. Use the comparison slider to inspect spatial mismatches.

The browser check also replays three Pacific views at 2355 × 1359. In the two orbital views it compares frames with and without shadows to catch rings centered on the point below the camera. At cloud level it checks for abrupt color changes where wisps cross high ice. The renders are saved as `north.png`, `dateline.png` and `ice.png` in `data/checks/`.

`python scripts/shore.py --bind 0.0.0.0` holds the camera, sunlight and exposure still while varying the wave clock through the landing. It checks that the dry beach stays put, the sea moves, the same instant can be replayed and the phase stays continuous across a 64-second epoch.

`windows.py` renders nine places from the position of Sentinel-2 and compares them with what it saw. It needs the Sentinel windows from [Cloud globe](scripts/satellite/README.md).

`python scripts/stills.py view.json` replays a copied or downloaded view and saves the simulation as a PNG in `data/checks/stills/`. The script also accepts a list of views. It renders with bundled terrain and waits for satellite data to load. Live terrain tiles, transitions while data arrives and photo comparison overlays can change what you see in the browser.

The zoom check flies from 12,000 km to 6 km over the Atlantic, Indian and Pacific oceans. It fails if new detail appears at once instead of dissolving, or if the view jumps. `--place` limits it to one of them.

The survey verifies that a grabbed point stays under the pointer, solar occlusion at three heights and continuity across 1,350 km over Italy, Cuba and Angola. It renders all thirteen wider views, all cities and 24 locations sampled uniformly over the sphere. Images and camera coordinates go to `data/survey/`. Use `--seed` and `--samples` for another set and `--tiles` to test live terrain requests at the random locations.

`python scripts/audit.py "$SIMULATOR_URL" --run baseline` renders 1,000 views at 960 × 600. Repeat with `--run revised` after a change. Each directory under `data/audit/` holds the PNGs, sheets of 50 images, and a CSV with camera parameters and image measurements. The default seed is 7218. Use `--ids 134 397 496` with a new run name to replay selected views. Targets sample equal areas on the sphere, altitudes sample five logarithmic bands from 8 m to 40,000 km, and solar time samples the full day. All views relight the overview weather hour with the bundled terrain.

For an interactive comparison, put [audit.html](scripts/audit.html) next to matching `baseline/` and `revised/` directories and serve that folder over HTTP. The page uses the contact sheets as thumbnails. Link to a frame with a fragment such as `#0397`. The page links to `globe-2160.mp4` and `review.pdf` when those files are in the same directory.

`python scripts/film.py` renders the demo film at 2160 × 2160 and 60 frames per second to `data/film/`. Each frame averages eight exposures. Use `--size 720 --samples 1` for a quick draft and `--only` for single shots. Use `--out data/film/revised` for a separate set of masters and a new MP4, preserving any earlier film.

After rendering, run `python scripts/check_wipes.py data/film/shots-2160-8` to check the encoded comparisons. It looks for flashes when a divider leaves the frame and verifies that the detail swipe shows both cloud layers. In the NASA and Sentinel comparisons it tracks features near the center to check that the ground becomes foreshortened around a stable target and the camera stops before the cut.

To regenerate the maps, run `scripts/terrain.py`, `scripts/cirrus.py` and `scripts/controls.py`. The last one reads the times in `app/scenes.js` and downloads missing weather fields. Use `--hour 2025031020` to rebuild a single UTC hour. `scripts/photos.py` makes the display copies of the photographs. The raw source files remain in `data/cache/`. Use `python scripts/cities.py "$SIMULATOR_URL"` to regenerate city maps from the same tile path as the viewer. Add `--only rome tokyo` to rebuild individual cities. The world thumbnail is a crop of the overview render.

## Cloud comparison data

The four regional views in `app/clouds/` cover the landing at 9.4° S, 151.6° W on 10 March 2025. The common square is centered at 653720 E, 8960620 N in UTM zone 5S. The times label the start of each scan or scene. The images retain differences in lighting, viewpoint and processing. They have no correction for cloud motion or parallax.

| View | Data and display |
|---|---|
| Terra MODIS and NOAA-20 VIIRS | NASA GIBS corrected reflectance, true color. The original [MODIS tile](https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2025-03-10/250m/8/88/25.jpeg) and [VIIRS tile](https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/2025-03-10/250m/8/88/25.jpeg) both span 1.125°. CSS approximates the UTM projection locally. The common display grid preserves different native resolutions. |
| GOES-18 ABI | [NOAA GOES archive](https://registry.opendata.aws/noaa-goes/), `ABI-L2-CMIPF/2025/069/`, band 2. Seven full-disk scans starting at 19:30–20:30 UTC and one at 23:30. Reflectance factor is resampled bilinearly to 500 m in UTM and displayed as the square root of the value divided by 0.80, clipped at white. |
| Sentinel-2C MSI | Contains modified Copernicus Sentinel data 2025. [Earth Search scene 05LPK](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2C_5LPK_20250310_0_L2A), Level 2A. The 5000 × 5000 window starts at column 2872, row 1442. RGB uses bands 4, 3 and 2 with a square-root stretch from 0 to 10500 digital counts. |
| Fengyun-3F MERSI-III | The [NSMC global preview published by CNSA](https://www.cnsa.gov.cn/n6758823/n6758838/c10418423/content.html) is from the 2023 release. The preview is 677 × 340 pixels. [Full-resolution access requires registration](https://data.nsmc.org.cn/dataportal/en/support/faq.html). |
| NOAA GFS | The 10 March 2025 18 UTC [surface flux forecast](https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20250310/18/atmos/gfs.t18z.sfluxgrbf002.grib2.idx) supplies total cloud cover (`TCDC:entire atmosphere`) averaged over the first two hours. The map uses the grid from `scripts/analysis.py` centered on 150° E. |

## Sources and credits

- Astronaut photographs courtesy of the [Earth Science and Remote Sensing Unit, NASA Johnson Space Center](https://eol.jsc.nasa.gov/). Frame links are available in the viewer.
- Historical ISS elements, subpoints and Sun coordinates from [Where the ISS at?](https://www.wheretheiss.at/w/developer).
- Satellite scans from [NOAA GOES](https://registry.opendata.aws/noaa-goes/), public domain, and [JMA Himawari-9](https://registry.opendata.aws/noaa-himawari/), distributed by NOAA. Cloud detail learned from modified Copernicus Sentinel data 2025.
- Weather analysis from the [NOAA Global Forecast System](https://registry.opendata.aws/noaa-gfs-bdp-pds/), public domain.
- [Black Marble 2016](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/), NASA Earth Observatory image by Joshua Stevens, using Suomi NPP VIIRS data from Miguel Román, NASA GSFC. The [grayscale map](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144897/BlackMarble_2016_3km_gray.jpg) is bundled as `app/assets/lights.jpg`.
- Global color, normal, night and specular maps adapted and repacked from [Solar System Scope](https://www.solarsystemscope.com/textures/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Sentinel-2 cloudless](https://s2maps.eu/) by EOX IT Services GmbH. Contains modified Copernicus Sentinel data 2016 and 2017. The original [s2cloudless layer](https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml) is used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Regional mosaics are cropped, reprojected for rendering and combined with separate water masks.
- Water occurrence masks adapted from [EC JRC Global Surface Water v1.4](https://global-surface-water.appspot.com/download). Jean-François Pekel et al., [High-resolution mapping of global surface water and its long-term changes](https://doi.org/10.1038/nature20584), Nature 540, 418–422 (2016).
- [Three.js](https://threejs.org/) and [three-grab-camera](https://github.com/kylemcdonald/three-grab-camera) are bundled under the [MIT License](app/vendor/LICENSES.txt).
- [Inter](https://rsms.me/inter/) is bundled under the [SIL Open Font License](app/assets/inter-license.txt).
